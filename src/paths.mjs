import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

export function resolveRuntimePaths(overrides = {}) {
  const homeDir = path.resolve(overrides.homeDir || process.env.AGY_SYNC_HOME || os.homedir());
  const geminiDir = path.join(homeDir, '.gemini');
  const configDir = path.join(geminiDir, 'config');
  const cliDir = path.join(geminiDir, 'antigravity-cli');
  const legacyDir = path.join(geminiDir, 'antigravity');
  const agentsDir = path.join(homeDir, '.agents');

  const localStateFile = path.join(geminiDir, '.antigravity-sync.local.json');
  const repoDir = path.resolve(overrides.repoDir || path.join(geminiDir, '.antigravity-sync-repo'));
  const backupRoot = path.join(geminiDir, '.antigravity-sync-backups');
  const updateCacheFile = path.join(geminiDir, '.antigravity-sync-update.json');

  return {
    homeDir,
    geminiDir,
    configDir,
    cliDir,
    legacyDir,
    agentsDir,
    localStateFile,
    repoDir,
    backupRoot,
    updateCacheFile,
    geminiMd: path.join(geminiDir, 'GEMINI.md'),
    configGeminiMd: path.join(configDir, 'GEMINI.md'),
    rulesDir: path.join(configDir, 'rules'),
    skillsDir: path.join(configDir, 'skills'),
    agentsSkillsDir: path.join(agentsDir, 'skills'),
    agentsSkillLock: path.join(agentsDir, '.skill-lock.json'),
    pluginsDir: path.join(configDir, 'plugins'),
    configJson: path.join(configDir, 'config.json'),
    mcpConfigJson: path.join(configDir, 'mcp_config.json'),
    hooksJson: path.join(configDir, 'hooks.json'),
    workflowsJson: path.join(configDir, 'workflows.json'),
    cliSettingsJson: path.join(cliDir, 'settings.json'),
    cliKeybindingsJson: path.join(cliDir, 'keybindings.json'),
  };
}

export function loadLocalState(paths) {
  try {
    if (fs.existsSync(paths.localStateFile)) {
      return JSON.parse(fs.readFileSync(paths.localStateFile, 'utf8'));
    }
  } catch {
    // Ignore corrupt state and rebuild cleanly
  }
  return {};
}

export function saveLocalState(paths, patch) {
  const prev = loadLocalState(paths);
  const next = { ...prev, ...patch, updatedAt: new Date().toISOString() };
  fs.mkdirSync(path.dirname(paths.localStateFile), { recursive: true });
  const tmp = `${paths.localStateFile}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, paths.localStateFile);
  return next;
}

/**
 * Detect common workspace root prefixes from GEMINI.md or mcp_config.json
 * (e.g. /Volumes/work/antigravity) so they can be templatized as {{WORKSPACE}}.
 */
export function detectWorkspaceHint(paths) {
  const state = loadLocalState(paths);
  if (state.workspaceDir) return state.workspaceDir;

  const candidates = new Map();
  const files = [paths.geminiMd, paths.mcpConfigJson, paths.configJson];
  const pattern = /(\/Volumes\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+|[A-Za-z]:\\(?:work|projects|dev)\\[A-Za-z0-9._-]+)/g;

  for (const fp of files) {
    if (!fs.existsSync(fp)) continue;
    try {
      const txt = fs.readFileSync(fp, 'utf8');
      for (const m of txt.matchAll(pattern)) {
        const hit = m[1];
        candidates.set(hit, (candidates.get(hit) || 0) + 1);
      }
    } catch {
      // ignore
    }
  }

  let best = '';
  let bestCount = 0;
  for (const [dir, count] of candidates.entries()) {
    if (count > bestCount) {
      best = dir;
      bestCount = count;
    }
  }
  return best;
}

export function toPosixPath(p) {
  return String(p || '').replace(/\\/g, '/');
}

export function atomicWriteFile(filePath, content, mode) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, content, mode ? { mode } : undefined);
  fs.renameSync(tmp, filePath);
}
