import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteFile, detectWorkspaceHint, loadLocalState, saveLocalState, toPosixPath } from './paths.mjs';
import { isForbiddenDir, isForbiddenFile, scanDirectoryForSecrets } from './scanner.mjs';
import { restoreJsonObject, restoreString, templatizeJsonObject, templatizeString } from './templatizer.mjs';

const MANAGED_SUBDIRS = [
  'brain',
  'config',
  'skills',
  'rules',
  'cli',
  'manifests',
];

function rmIfExists(p) {
  if (fs.existsSync(p)) {
    fs.rmSync(p, { recursive: true, force: true });
  }
}

function copyTreeFiltered(srcDir, dstDir, vars, stats) {
  if (!fs.existsSync(srcDir)) return;
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      if (isForbiddenDir(entry.name)) {
        stats.skipped.push({ path: srcPath, reason: `forbidden dir (${entry.name})` });
        continue;
      }
      copyTreeFiltered(srcPath, dstPath, vars, stats);
    } else if (entry.isFile()) {
      const st = fs.statSync(srcPath);
      const chk = isForbiddenFile(entry.name, st.size);
      if (chk.blocked) {
        stats.skipped.push({ path: srcPath, reason: chk.reason });
        continue;
      }
      const buf = fs.readFileSync(srcPath);
      if (!buf.includes(0) && /\.(md|json|yaml|yml|txt|mjs|js|ts|sh|ps1|toml|ini)$/i.test(entry.name)) {
        const text = templatizeString(buf.toString('utf8'), vars);
        atomicWriteFile(dstPath, text);
      } else {
        fs.mkdirSync(path.dirname(dstPath), { recursive: true });
        fs.copyFileSync(srcPath, dstPath);
      }
      stats.syncedFiles.push(dstPath);
    }
  }
}

function buildPluginsManifest(pluginsDir) {
  if (!fs.existsSync(pluginsDir)) return [];
  const items = [];
  for (const entry of fs.readdirSync(pluginsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const pkgPath = path.join(pluginsDir, entry.name, 'package.json');
    let version = '';
    let description = '';
    if (fs.existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        version = pkg.version || '';
        description = pkg.description || '';
      } catch {
        // ignore
      }
    }
    items.push({ name: entry.name, version, description });
  }
  return items.sort((a, b) => a.name.localeCompare(b.name));
}

function buildAgentsSkillsManifest(agentsSkillsDir) {
  if (!fs.existsSync(agentsSkillsDir)) return [];
  const items = [];
  for (const entry of fs.readdirSync(agentsSkillsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const skillMd = path.join(agentsSkillsDir, entry.name, 'SKILL.md');
    items.push({ name: entry.name, hasSkillMd: fs.existsSync(skillMd) });
  }
  return items.sort((a, b) => a.name.localeCompare(b.name));
}

export function collectSnapshot(paths, options = {}) {
  const state = loadLocalState(paths);
  const workspaceDir = options.workspaceDir !== undefined
    ? options.workspaceDir
    : (state.workspaceDir || detectWorkspaceHint(paths));

  const vars = {
    HOME: paths.homeDir,
    WORKSPACE: workspaceDir,
  };

  const targetDir = options.targetDir || paths.repoDir;
  fs.mkdirSync(targetDir, { recursive: true });

  // Clean managed directories so deleted local skills/rules don't linger
  for (const sub of MANAGED_SUBDIRS) {
    rmIfExists(path.join(targetDir, sub));
  }

  const stats = {
    vars,
    syncedFiles: [],
    skipped: [],
    extractedSecrets: [],
  };

  // 1. L1 Brain: GEMINI.md & config/GEMINI.md
  if (fs.existsSync(paths.geminiMd)) {
    const raw = fs.readFileSync(paths.geminiMd, 'utf8');
    const dst = path.join(targetDir, 'brain', 'GEMINI.md');
    atomicWriteFile(dst, templatizeString(raw, vars));
    stats.syncedFiles.push(dst);
  }
  if (fs.existsSync(paths.configGeminiMd)) {
    const raw = fs.readFileSync(paths.configGeminiMd, 'utf8');
    const dst = path.join(targetDir, 'brain', 'config-GEMINI.md');
    atomicWriteFile(dst, templatizeString(raw, vars));
    stats.syncedFiles.push(dst);
  }

  // 2. L1 Rules
  if (fs.existsSync(paths.rulesDir)) {
    copyTreeFiltered(paths.rulesDir, path.join(targetDir, 'rules'), vars, stats);
  }

  // 3. L1 Custom Skills (~/.gemini/config/skills)
  if (fs.existsSync(paths.skillsDir)) {
    copyTreeFiltered(paths.skillsDir, path.join(targetDir, 'skills'), vars, stats);
  }

  // 4. L2 Templatized JSON configs
  const jsonTargets = [
    { src: paths.configJson, dst: path.join(targetDir, 'config', 'config.json') },
    { src: paths.mcpConfigJson, dst: path.join(targetDir, 'config', 'mcp_config.json') },
    { src: paths.hooksJson, dst: path.join(targetDir, 'config', 'hooks.json') },
    { src: paths.workflowsJson, dst: path.join(targetDir, 'config', 'workflows.json') },
    { src: paths.cliSettingsJson, dst: path.join(targetDir, 'cli', 'settings.json') },
    { src: paths.cliKeybindingsJson, dst: path.join(targetDir, 'cli', 'keybindings.json') },
  ];

  for (const item of jsonTargets) {
    if (!fs.existsSync(item.src)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(item.src, 'utf8'));
      const { data, extractedSecrets } = templatizeJsonObject(parsed, vars);
      stats.extractedSecrets.push(...extractedSecrets);
      atomicWriteFile(item.dst, JSON.stringify(data, null, 2) + '\n');
      stats.syncedFiles.push(item.dst);
    } catch (err) {
      stats.skipped.push({ path: item.src, reason: `invalid JSON: ${err.message}` });
    }
  }

  // 5. Manifests (plugins + ~/.agents/skills lock/index)
  const plugins = buildPluginsManifest(paths.pluginsDir);
  if (plugins.length > 0) {
    const dst = path.join(targetDir, 'manifests', 'plugins-manifest.json');
    atomicWriteFile(dst, JSON.stringify({ plugins }, null, 2) + '\n');
    stats.syncedFiles.push(dst);
  }

  if (fs.existsSync(paths.agentsSkillLock)) {
    const dst = path.join(targetDir, 'manifests', 'agents-skill-lock.json');
    atomicWriteFile(dst, fs.readFileSync(paths.agentsSkillLock, 'utf8'));
    stats.syncedFiles.push(dst);
  }

  const agentsSkills = buildAgentsSkillsManifest(paths.agentsSkillsDir);
  if (agentsSkills.length > 0) {
    const dst = path.join(targetDir, 'manifests', 'agents-skills-manifest.json');
    atomicWriteFile(dst, JSON.stringify({ count: agentsSkills.length, skills: agentsSkills }, null, 2) + '\n');
    stats.syncedFiles.push(dst);
  }

  // 6. Snapshot metadata
  const meta = {
    schemaVersion: 1,
    tool: 'antigravity-sync',
    syncedAt: new Date().toISOString(),
    sourcePlatform: process.platform,
    hasWorkspaceTemplate: Boolean(workspaceDir),
    fileCount: stats.syncedFiles.length,
    extractedSecretSlots: stats.extractedSecrets.map((s) => s.slot),
  };
  atomicWriteFile(path.join(targetDir, 'manifests', 'sync-meta.json'), JSON.stringify(meta, null, 2) + '\n');

  // 7. Mandatory L3 Secret Gate scan before any commit/push
  const secretFindings = scanDirectoryForSecrets(targetDir, { strictPublic: Boolean(options.strictPublic) });

  if (workspaceDir && !options.skipSaveState) {
    saveLocalState(paths, { workspaceDir });
  }

  return {
    ...stats,
    targetDir,
    meta,
    secretFindings,
    ok: secretFindings.length === 0,
  };
}

function backupFileIfExists(srcPath, backupDir, homeDir) {
  if (!fs.existsSync(srcPath)) return;
  const rel = path.relative(homeDir, srcPath);
  const dst = path.join(backupDir, rel);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(srcPath, dst);
}

function copyTreeRestore(srcDir, dstDir, vars, targetPlatform, backupDir, homeDir, restoredFiles) {
  if (!fs.existsSync(srcDir)) return;
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyTreeRestore(srcPath, dstPath, vars, targetPlatform, backupDir, homeDir, restoredFiles);
    } else if (entry.isFile()) {
      backupFileIfExists(dstPath, backupDir, homeDir);
      const buf = fs.readFileSync(srcPath);
      if (!buf.includes(0) && /\.(md|json|yaml|yml|txt|mjs|js|ts|sh|ps1|toml|ini)$/i.test(entry.name)) {
        const restored = restoreString(buf.toString('utf8'), vars, targetPlatform);
        atomicWriteFile(dstPath, restored);
      } else {
        fs.mkdirSync(path.dirname(dstPath), { recursive: true });
        fs.copyFileSync(srcPath, dstPath);
      }
      restoredFiles.push(dstPath);
    }
  }
}

export function restoreSnapshot(paths, options = {}) {
  const sourceDir = options.sourceDir || paths.repoDir;
  const targetPlatform = options.targetPlatform || process.platform;
  const state = loadLocalState(paths);
  const workspaceDir = options.workspaceDir || state.workspaceDir || paths.homeDir;
  const secrets = options.secrets || {};
  const dryRun = Boolean(options.dryRun);

  const vars = {
    HOME: paths.homeDir,
    WORKSPACE: workspaceDir,
  };

  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const backupDir = path.join(paths.backupRoot, ts);
  const restoredFiles = [];
  const missingSecrets = [];

  if (!dryRun) {
    fs.mkdirSync(backupDir, { recursive: true });
  }

  // 1. Restore GEMINI.md
  const srcGemini = path.join(sourceDir, 'brain', 'GEMINI.md');
  if (fs.existsSync(srcGemini)) {
    const content = restoreString(fs.readFileSync(srcGemini, 'utf8'), vars, targetPlatform);
    if (!dryRun) {
      backupFileIfExists(paths.geminiMd, backupDir, paths.homeDir);
      atomicWriteFile(paths.geminiMd, content);
    }
    restoredFiles.push(paths.geminiMd);
  }

  const srcConfigGemini = path.join(sourceDir, 'brain', 'config-GEMINI.md');
  if (fs.existsSync(srcConfigGemini)) {
    const content = restoreString(fs.readFileSync(srcConfigGemini, 'utf8'), vars, targetPlatform);
    if (!dryRun) {
      backupFileIfExists(paths.configGeminiMd, backupDir, paths.homeDir);
      atomicWriteFile(paths.configGeminiMd, content);
    }
    restoredFiles.push(paths.configGeminiMd);
  }

  // 2. Restore rules & skills
  const srcRules = path.join(sourceDir, 'rules');
  if (fs.existsSync(srcRules) && !dryRun) {
    copyTreeRestore(srcRules, paths.rulesDir, vars, targetPlatform, backupDir, paths.homeDir, restoredFiles);
  }

  const srcSkills = path.join(sourceDir, 'skills');
  if (fs.existsSync(srcSkills) && !dryRun) {
    copyTreeRestore(srcSkills, paths.skillsDir, vars, targetPlatform, backupDir, paths.homeDir, restoredFiles);
  }

  // 3. Restore JSON configs via AST restorer
  const jsonTargets = [
    { src: path.join(sourceDir, 'config', 'config.json'), dst: paths.configJson },
    { src: path.join(sourceDir, 'config', 'mcp_config.json'), dst: paths.mcpConfigJson },
    { src: path.join(sourceDir, 'config', 'hooks.json'), dst: paths.hooksJson },
    { src: path.join(sourceDir, 'config', 'workflows.json'), dst: paths.workflowsJson },
    { src: path.join(sourceDir, 'cli', 'settings.json'), dst: paths.cliSettingsJson },
    { src: path.join(sourceDir, 'cli', 'keybindings.json'), dst: paths.cliKeybindingsJson },
  ];

  for (const item of jsonTargets) {
    if (!fs.existsSync(item.src)) continue;
    const parsed = JSON.parse(fs.readFileSync(item.src, 'utf8'));
    const { data, missingSecrets: ms } = restoreJsonObject(parsed, vars, secrets, targetPlatform);
    missingSecrets.push(...ms);
    if (!dryRun) {
      backupFileIfExists(item.dst, backupDir, paths.homeDir);
      atomicWriteFile(item.dst, JSON.stringify(data, null, 2) + '\n');
    }
    restoredFiles.push(item.dst);
  }

  // 4. Check if OAuth login is present on this machine (L3 guidance)
  const needsLogin = !fs.existsSync(path.join(paths.geminiDir, 'oauth_creds.json')) &&
    !fs.existsSync(path.join(paths.legacyDir, 'antigravity-oauth-token'));

  if (!dryRun) {
    saveLocalState(paths, { lastBackupDir: backupDir, lastPullAt: new Date().toISOString(), workspaceDir });
  }

  return {
    ok: true,
    dryRun,
    backupDir: dryRun ? null : backupDir,
    restoredCount: restoredFiles.length,
    restoredFiles,
    missingSecrets,
    needsLogin,
  };
}

export function rollbackLastRestore(paths) {
  const state = loadLocalState(paths);
  let backupDir = state.lastBackupDir;
  if (!backupDir || !fs.existsSync(backupDir)) {
    if (!fs.existsSync(paths.backupRoot)) {
      return { ok: false, error: '没有找到可回滚的历史备份目录（尚未执行过 pull）。' };
    }
    const entries = fs.readdirSync(paths.backupRoot).sort().reverse();
    if (entries.length === 0) {
      return { ok: false, error: '备份目录为空，没有可回滚的快照。' };
    }
    backupDir = path.join(paths.backupRoot, entries[0]);
  }

  const restored = [];
  function walk(cur) {
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        const rel = path.relative(backupDir, full);
        const dst = path.join(paths.homeDir, rel);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(full, dst);
        restored.push(dst);
      }
    }
  }
  walk(backupDir);
  return { ok: true, backupDir, restoredCount: restored.length, restored };
}

/**
 * Export a sanitized Public Blueprint (opt-in skills only, stripped personal GEMINI.md).
 */
export function exportPublicBlueprint(paths, outDir, options = {}) {
  const skillNames = options.skills || [];
  const author = options.author || 'community-user';
  fs.mkdirSync(outDir, { recursive: true });

  const exportedSkills = [];
  if (fs.existsSync(paths.skillsDir)) {
    for (const entry of fs.readdirSync(paths.skillsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const skillMd = path.join(paths.skillsDir, entry.name, 'SKILL.md');
      const isExplicit = skillNames.includes(entry.name);
      let hasPublicFlag = false;
      if (fs.existsSync(skillMd)) {
        const head = fs.readFileSync(skillMd, 'utf8').slice(0, 600);
        hasPublicFlag = /visibility:\s*public/i.test(head);
      }
      if (!isExplicit && !hasPublicFlag) continue;

      const stats = { syncedFiles: [], skipped: [] };
      const vars = { HOME: paths.homeDir, WORKSPACE: detectWorkspaceHint(paths) };
      copyTreeFiltered(
        path.join(paths.skillsDir, entry.name),
        path.join(outDir, 'skills', entry.name),
        vars,
        stats
      );
      exportedSkills.push(entry.name);
    }
  }

  // Generate sanitized MCP skeleton (commands only, zero secrets/local paths)
  let mcpSkeleton = {};
  if (fs.existsSync(paths.mcpConfigJson)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(paths.mcpConfigJson, 'utf8'));
      const vars = { HOME: paths.homeDir, WORKSPACE: detectWorkspaceHint(paths) };
      const { data } = templatizeJsonObject(parsed, vars);
      mcpSkeleton = data;
    } catch {
      mcpSkeleton = {};
    }
  }
  atomicWriteFile(path.join(outDir, 'mcp-blueprint.json'), JSON.stringify(mcpSkeleton, null, 2) + '\n');

  const blueprint = {
    schemaVersion: 1,
    author,
    exportedAt: new Date().toISOString(),
    skills: exportedSkills,
    mcpServers: Object.keys(mcpSkeleton.mcpServers || {}),
  };
  atomicWriteFile(path.join(outDir, 'agy-blueprint.json'), JSON.stringify(blueprint, null, 2) + '\n');

  const readme = [
    `# Antigravity Public Blueprint by ${author}`,
    '',
    'Generated by [antigravity-sync](https://github.com/keepliu28/antigravity-sync).',
    '',
    '## Included Skills',
    exportedSkills.length > 0 ? exportedSkills.map((s) => `- \`${s}\``).join('\n') : '- *(None marked `visibility: public` yet — pass `--skills name1,name2`)*',
    '',
    '## One-Command Import (Non-Destructive)',
    '```bash',
    `antigravity-sync clone <owner>/<repo>`,
    '```',
    '',
  ].join('\n');
  atomicWriteFile(path.join(outDir, 'README.md'), readme);

  const findings = scanDirectoryForSecrets(outDir, { strictPublic: true });
  return {
    ok: findings.length === 0,
    outDir,
    exportedSkills,
    findings,
  };
}

export function clonePublicBlueprint(paths, sourceDir, options = {}) {
  const force = Boolean(options.force);
  const installedSkills = [];
  const skippedSkills = [];

  const srcSkills = path.join(sourceDir, 'skills');
  if (fs.existsSync(srcSkills)) {
    fs.mkdirSync(paths.skillsDir, { recursive: true });
    for (const entry of fs.readdirSync(srcSkills, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const dst = path.join(paths.skillsDir, entry.name);
      if (fs.existsSync(dst) && !force) {
        skippedSkills.push(entry.name);
        continue;
      }
      fs.cpSync(path.join(srcSkills, entry.name), dst, { recursive: true, force: true });
      installedSkills.push(entry.name);
    }
  }

  return {
    ok: true,
    installedSkills,
    skippedSkills,
  };
}
