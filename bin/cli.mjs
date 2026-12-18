#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  detectWorkspaceHint,
  loadLocalState,
  resolveRuntimePaths,
  saveLocalState,
} from '../src/paths.mjs';
import {
  clonePublicBlueprint,
  collectSnapshot,
  exportPublicBlueprint,
  restoreSnapshot,
  rollbackLastRestore,
} from '../src/sync.mjs';
import {
  checkGhAuth,
  checkGitInstalled,
  cloneOrPullRemote,
  commitAndPush,
  ensurePrivateRemoteRepo,
  runCmd,
} from '../src/github.mjs';
import {
  DEFAULT_MAX_RETRIES,
  installWeeklySchedule,
  runWithBoundedRetry,
  uninstallWeeklySchedule,
} from '../src/scheduler.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = path.resolve(__dirname, '..');
const PKG = JSON.parse(fs.readFileSync(path.join(PKG_ROOT, 'package.json'), 'utf8'));
const UPSTREAM_REPO = 'keepliu28/antigravity-sync';

function parseArgs(argv) {
  const args = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i++;
      }
    } else {
      args.push(a);
    }
  }
  return { cmd: args[0] || 'help', rest: args.slice(1), flags };
}

function printGuide() {
  console.log(`
✨ antigravity-sync v${PKG.version} — 5 条最常用示范（复制即用 / 对反重力直接说）

  1) 首次绑定并一键备份你的大脑到 GitHub 私有仓（自动建私有仓、零密钥泄露）：
     antigravity-sync init

  2) 平时改了 GEMINI.md 或新装了 Skill 后，一键同步上云：
     antigravity-sync push
     （在反重力对话里直接说：「同步我的大脑到云端」）

  3) 换新电脑（Mac / Windows）后，1 分钟一键恢复全部大脑与习惯：
     antigravity-sync pull --repo <你的GitHub用户名>/my-antigravity-brain

  4) 恢复后不满意？随时一键无损回滚到恢复前的状态：
     antigravity-sync rollback

  5) 一键导出「脱敏公开蓝图」分享给朋友（只导公开 Skill，自动剥离私人信息）：
     antigravity-sync export-public --out ./my-agy-blueprint --skills deep-think

  📌 随时查看自检、每周自动同步与版本更新：
     antigravity-sync schedule  # 开启每周联网自动同步（失败最多试错 5 次自动停止）
     antigravity-sync doctor    # 环境自检与一键修复指引
     antigravity-sync upgrade   # 从 GitHub 一键升级到最新版
`);
}

function installEmbeddedSkill(paths) {
  const src = path.join(PKG_ROOT, 'skills', 'antigravity-sync', 'SKILL.md');
  if (!fs.existsSync(src)) return false;
  const dstDir = path.join(paths.skillsDir, 'antigravity-sync');
  fs.mkdirSync(dstDir, { recursive: true });
  fs.copyFileSync(src, path.join(dstDir, 'SKILL.md'));
  return true;
}

function isNewerVersion(latest, current) {
  const a = String(latest || '0.0.0').split('.').map((n) => parseInt(n, 10) || 0);
  const b = String(current || '0.0.0').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((a[i] || 0) > (b[i] || 0)) return true;
    if ((a[i] || 0) < (b[i] || 0)) return false;
  }
  return false;
}

function maybeNotifyNewVersion(paths) {
  try {
    const now = Date.now();
    let cache = {};
    if (fs.existsSync(paths.updateCacheFile)) {
      cache = JSON.parse(fs.readFileSync(paths.updateCacheFile, 'utf8'));
    }
    if (cache.checkedAt && now - cache.checkedAt < 24 * 60 * 60 * 1000) {
      if (cache.latestVersion && isNewerVersion(cache.latestVersion, PKG.version)) {
        console.log(`💡 发现新版本 antigravity-sync v${cache.latestVersion}（当前 v${PKG.version}），运行 antigravity-sync upgrade 一键更新。`);
      }
      return;
    }
    // Lightweight silent check via gh if available (no blocking network crash)
    const res = runCmd('gh', ['api', `repos/${UPSTREAM_REPO}/contents/package.json`, '--jq', '.content']);
    let latestVersion = PKG.version;
    if (res.ok && res.stdout) {
      const decoded = Buffer.from(res.stdout.replace(/\s+/g, ''), 'base64').toString('utf8');
      latestVersion = JSON.parse(decoded).version || PKG.version;
    }
    fs.mkdirSync(path.dirname(paths.updateCacheFile), { recursive: true });
    fs.writeFileSync(paths.updateCacheFile, JSON.stringify({ checkedAt: now, latestVersion }), 'utf8');
    if (isNewerVersion(latestVersion, PKG.version)) {
      console.log(`💡 发现新版本 antigravity-sync v${latestVersion}（当前 v${PKG.version}），运行 antigravity-sync upgrade 一键更新。`);
    }
  } catch {
    // Silent best-effort
  }
}

function cmdDoctor(paths) {
  console.log(`\n🩺 antigravity-sync v${PKG.version} 环境体检\n`);
  const nodeOk = Number(process.versions.node.split('.')[0]) >= 18;
  const git = checkGitInstalled();
  const gh = checkGhAuth();
  const hasGeminiMd = fs.existsSync(paths.geminiMd);
  const hasConfigDir = fs.existsSync(paths.configDir);
  const wsHint = detectWorkspaceHint(paths);
  const state = loadLocalState(paths);

  console.log(`  [${nodeOk ? 'OK' : 'FAIL'}] Node.js: v${process.versions.node} (需要 >= 18)`);
  console.log(`  [${git.ok ? 'OK' : 'FAIL'}] Git: ${git.ok ? git.version : '未安装'}`);
  console.log(`  [${gh.installed && gh.loggedIn ? 'OK' : 'WARN'}] GitHub CLI (gh): ${gh.installed ? (gh.loggedIn ? `已登录 (${gh.user})` : '已安装但未登录 -> 运行 gh auth login') : '未安装 -> brew install gh / winget install GitHub.cli'}`);
  console.log(`  [${hasGeminiMd ? 'OK' : 'INFO'}] 全局大脑 GEMINI.md: ${hasGeminiMd ? paths.geminiMd : '未找到（新机可执行 pull 恢复）'}`);
  console.log(`  [${hasConfigDir ? 'OK' : 'INFO'}] 配置目录: ${paths.configDir}`);
  console.log(`  [INFO] 探测工作区变量 {{WORKSPACE}}: ${wsHint || '（未设置，按需用 --workspace 指定）'}`);
  console.log(`  [INFO] 已绑定私有仓: ${state.repoFullName || '（未绑定，运行 antigravity-sync init 一键创建）'}`);
  console.log('');

  if (!nodeOk || !git.ok) {
    process.exitCode = 1;
  }
}

function printFindings(findings) {
  console.error('\n🛑 安全门禁拦截：发现疑似密钥/敏感凭证，已强制终止同步！');
  for (const f of findings.slice(0, 15)) {
    console.error(`  - ${f.file}:${f.line} [${f.rule}] -> ${f.snippet}`);
  }
  if (findings.length > 15) {
    console.error(`  ... 另有 ${findings.length - 15} 条，请先清理后再重试。`);
  }
  console.error('💡 若确认某项为误报（例如示例占位符），可将其精确值加入暂存仓根目录的 .antigravity-sync-allowlist。');
}

function cmdInit(paths, flags) {
  const repoName = typeof flags.repo === 'string' ? flags.repo : 'my-antigravity-brain';
  const workspaceDir = typeof flags.workspace === 'string' ? flags.workspace : detectWorkspaceHint(paths);

  console.log('🚀 正在初始化 antigravity-sync...');
  const skillInstalled = installEmbeddedSkill(paths);
  if (skillInstalled) {
    console.log('✅ 已安装内置 Antigravity Skill（以后在对话框直接说「同步我的大脑」即可触发）');
  }

  const remote = ensurePrivateRemoteRepo(paths.repoDir, repoName);
  if (!remote.ok) {
    console.error(`❌ ${remote.error}`);
    process.exitCode = 1;
    return;
  }
  console.log(`🔒 已锁定 GitHub 私有仓库：${remote.repoUrl}`);

  saveLocalState(paths, {
    repoFullName: remote.fullName,
    repoUrl: remote.repoUrl,
    workspaceDir,
  });

  cmdPush(paths, { ...flags, workspace: workspaceDir });
}

function cmdPush(paths, flags) {
  const state = loadLocalState(paths);
  const dryRun = Boolean(flags['dry-run']);
  const workspaceDir = typeof flags.workspace === 'string'
    ? flags.workspace
    : (state.workspaceDir || detectWorkspaceHint(paths));

  if (!dryRun && !fs.existsSync(path.join(paths.repoDir, '.git'))) {
    const repoName = typeof flags.repo === 'string' ? flags.repo : (state.repoFullName || 'my-antigravity-brain');
    const remote = ensurePrivateRemoteRepo(paths.repoDir, repoName);
    if (!remote.ok) {
      console.error(`❌ ${remote.error}`);
      process.exitCode = 1;
      return;
    }
    saveLocalState(paths, { repoFullName: remote.fullName, repoUrl: remote.repoUrl, workspaceDir });
  }

  const targetDir = dryRun ? fs.mkdtempSync(path.join(os.tmpdir(), 'agy-sync-dry-')) : paths.repoDir;
  const res = collectSnapshot(paths, { targetDir, workspaceDir, skipSaveState: dryRun });

  console.log(`\n📦 采集完成：${res.syncedFiles.length} 个文件（跳过 ${res.skipped.length} 个黑名单/大文件，自动抽槽 ${res.extractedSecrets.length} 个 MCP 凭据）`);
  if (workspaceDir) {
    console.log(`🔁 路径模板化：HOME -> {{HOME}}，WORKSPACE (${workspaceDir}) -> {{WORKSPACE}}`);
  }

  if (!res.ok) {
    printFindings(res.secretFindings);
    if (dryRun) fs.rmSync(targetDir, { recursive: true, force: true });
    process.exitCode = 1;
    return;
  }

  console.log('🛡️  防泄密硬门禁通过（0 密钥泄露）。');

  if (dryRun) {
    console.log('🧪 Dry-run 预览模式：未执行 git commit/push。');
    fs.rmSync(targetDir, { recursive: true, force: true });
    return;
  }

  const msg = typeof flags.message === 'string'
    ? flags.message
    : `sync: Antigravity brain snapshot (${process.platform}, ${res.syncedFiles.length} files)`;
  const gitRes = commitAndPush(paths.repoDir, msg);
  if (!gitRes.ok) {
    console.error(`❌ ${gitRes.error}`);
    process.exitCode = 1;
    return;
  }

  saveLocalState(paths, { lastPushAt: new Date().toISOString() });
  console.log(`✅ ${gitRes.message}`);
  if (state.repoUrl) {
    console.log(`🔗 私有大脑仓：${state.repoUrl}`);
  }
}

function cmdPull(paths, flags) {
  const state = loadLocalState(paths);
  const dryRun = Boolean(flags['dry-run']);
  const repoArg = typeof flags.repo === 'string' ? flags.repo : (state.repoFullName || 'my-antigravity-brain');
  const workspaceDir = typeof flags.workspace === 'string' ? flags.workspace : (state.workspaceDir || paths.homeDir);

  if (!flags['local-only']) {
    const syncRes = cloneOrPullRemote(paths.repoDir, repoArg);
    if (!syncRes.ok) {
      console.error(`❌ ${syncRes.error}`);
      process.exitCode = 1;
      return;
    }
    console.log(`☁️  已从云端私有仓拉取最新大脑（${syncRes.action}）。`);
    saveLocalState(paths, { repoFullName: repoArg });
  }

  const res = restoreSnapshot(paths, {
    sourceDir: paths.repoDir,
    workspaceDir,
    dryRun,
  });

  console.log(`\n✅ ${dryRun ? '[Dry-run 预览] 将恢复' : '已原子恢复'} ${res.restoredCount} 个配置文件。`);
  if (res.backupDir) {
    console.log(`💾 覆盖前自动备份已存至：${res.backupDir}（随时可用 antigravity-sync rollback 撤回）`);
  }
  if (res.missingSecrets.length > 0) {
    console.log('\n🔑 以下 MCP 凭据槽位未在环境变量中提供（已安全保留占位符，不会破坏配置）：');
    for (const ms of res.missingSecrets) {
      console.log(`  - ${ms.slot} (${ms.path})`);
    }
  }
  if (res.needsLogin) {
    console.log('\n👤 检测到当前新环境尚未登录 Antigravity 账号，请打开 Antigravity App 或运行 `agy auth login` 完成登录（OAuth 凭证绝不同步）。');
  }
}

function cmdStatus(paths) {
  const state = loadLocalState(paths);
  console.log(`\n📊 antigravity-sync v${PKG.version} 状态`);
  console.log(`  私有仓库：${state.repoFullName || '未初始化（运行 antigravity-sync init）'}`);
  console.log(`  工作区变量：${state.workspaceDir || detectWorkspaceHint(paths) || '未设置'}`);
  console.log(`  上次推送：${state.lastPushAt || '从未'}`);
  console.log(`  上次恢复：${state.lastPullAt || '从未'}`);
  console.log(`  最近备份：${state.lastBackupDir || '无'}`);
  console.log('');
}

function cmdRollback(paths) {
  const res = rollbackLastRestore(paths);
  if (!res.ok) {
    console.error(`❌ ${res.error}`);
    process.exitCode = 1;
    return;
  }
  console.log(`✅ 已成功回滚 ${res.restoredCount} 个文件（来源：${res.backupDir}）。`);
}

function cmdExportPublic(paths, flags) {
  const outDir = path.resolve(typeof flags.out === 'string' ? flags.out : './antigravity-public-blueprint');
  const skills = typeof flags.skills === 'string'
    ? flags.skills.split(',').map((s) => s.trim()).filter(Boolean)
    : [];
  const gh = checkGhAuth();
  const author = typeof flags.author === 'string' ? flags.author : (gh.user || 'community-user');

  const res = exportPublicBlueprint(paths, outDir, { skills, author });
  if (!res.ok) {
    printFindings(res.findings);
    process.exitCode = 1;
    return;
  }
  console.log(`\n🌍 已导出脱敏公开蓝图到：${res.outDir}`);
  console.log(`   包含公开 Skills (${res.exportedSkills.length})：${res.exportedSkills.join(', ') || '（无，可用 --skills name1,name2 指定）'}`);
  console.log('   🛡️  严格公开安全扫描通过（0 个人隐私与密钥泄露）。');
}

function cmdClone(paths, rest, flags) {
  const repo = rest[0];
  if (!repo) {
    console.error('❌ 请提供公开蓝图仓库，例如：antigravity-sync clone owner/repo');
    process.exitCode = 1;
    return;
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-blueprint-'));
  try {
    const url = /^https?:\/\/|^git@/.test(repo) ? repo : `https://github.com/${repo}.git`;
    const cloned = runCmd('git', ['clone', '--depth', '1', url, tmpDir]);
    if (!cloned.ok) {
      console.error(`❌ 克隆公开蓝图失败：${cloned.stderr}`);
      process.exitCode = 1;
      return;
    }
    const res = clonePublicBlueprint(paths, tmpDir, { force: Boolean(flags.force) });
    console.log(`✅ 已非破坏性导入 ${res.installedSkills.length} 个 Skills：${res.installedSkills.join(', ') || '无'}`);
    if (res.skippedSkills.length > 0) {
      console.log(`⏭️  已保留本地已有同名 Skills（未覆盖）：${res.skippedSkills.join(', ')}（加 --force 可覆盖）`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function cmdUpgrade() {
  console.log(`⬆️  正在从 GitHub (${UPSTREAM_REPO}) 检查并升级 antigravity-sync...`);
  if (fs.existsSync(path.join(PKG_ROOT, '.git'))) {
    const pull = runCmd('git', ['pull', '--rebase', 'origin', 'main'], { cwd: PKG_ROOT });
    if (!pull.ok) {
      console.error(`❌ git pull 失败：${pull.stderr}`);
      process.exitCode = 1;
      return;
    }
    console.log('✅ 代码已更新到最新 main 分支，正在执行冒烟测试...');
    const smoke = runCmd(process.execPath, [path.join(PKG_ROOT, 'bin', 'cli.mjs'), 'doctor']);
    console.log(smoke.stdout);
    if (!smoke.ok) process.exitCode = 1;
    return;
  }
  console.log(`💡 当前目录非 git 克隆安装，请重新运行一键安装命令更新：\n   curl -fsSL https://raw.githubusercontent.com/${UPSTREAM_REPO}/main/install.sh | bash`);
}

async function cmdAutoPush(paths, flags) {
  const maxRetries = Math.max(1, Number(flags['max-retries'] || DEFAULT_MAX_RETRIES));
  const ts = () => new Date().toISOString();
  const res = await runWithBoundedRetry(
    async (attempt) => {
      process.exitCode = 0;
      console.log(`[${ts()}] 🔄 auto-push 第 ${attempt}/${maxRetries} 次尝试...`);
      cmdPush(paths, flags);
      if (process.exitCode && process.exitCode !== 0) {
        return { ok: false, error: `push exited with code ${process.exitCode}` };
      }
      return { ok: true };
    },
    {
      maxRetries,
      log: (msg) => console.log(`[${ts()}] ${msg}`),
    }
  );

  if (res.skippedOffline) {
    console.log(`[${ts()}] 📡 ${res.error}`);
    process.exitCode = 0;
    return;
  }
  if (!res.ok) {
    console.error(`[${ts()}] 🛑 ${res.error}`);
    process.exitCode = 1;
    return;
  }
  console.log(`[${ts()}] ✅ 每周自动同步完成（共尝试 ${res.attempts}/${res.maxRetries} 次）。`);
}

function cmdSchedule(paths, flags) {
  if (flags.off || flags.disable || flags.remove) {
    const res = uninstallWeeklySchedule({ homeDir: paths.homeDir });
    console.log(`✅ 已关闭每周自动同步${res.removed ? `（已移除 ${res.removed}）` : ''}。`);
    return;
  }
  const maxRetries = Math.max(1, Number(flags['max-retries'] || DEFAULT_MAX_RETRIES));
  const hour = flags.hour !== undefined ? Number(flags.hour) : 3;
  const minute = flags.minute !== undefined ? Number(flags.minute) : 0;
  const weekday = flags.weekday !== undefined ? Number(flags.weekday) : 0;
  const cliPath = path.join(PKG_ROOT, 'bin', 'cli.mjs');

  const res = installWeeklySchedule({
    homeDir: paths.homeDir,
    nodePath: process.execPath,
    cliPath,
    weekday,
    hour,
    minute,
    maxRetries,
  });

  console.log(`\n⏰ 已配置每周自动同步！`);
  console.log(`   策略：${res.schedule}`);
  if (res.plistPath) console.log(`   配置：${res.plistPath}`);
  if (res.command) console.log(`   命令：${res.command}`);
  console.log(`   日志：${res.logPath}`);
  console.log(`   如需关闭：antigravity-sync schedule --off\n`);
}

async function main() {
  const { cmd, rest, flags } = parseArgs(process.argv.slice(2));
  const paths = resolveRuntimePaths();

  if (cmd !== 'doctor' && cmd !== 'upgrade' && cmd !== 'help' && cmd !== '--help' && cmd !== '-h' && cmd !== 'auto-push') {
    maybeNotifyNewVersion(paths);
  }

  switch (cmd) {
    case 'init':
      cmdInit(paths, flags);
      break;
    case 'push':
      cmdPush(paths, flags);
      break;
    case 'auto-push':
      await cmdAutoPush(paths, flags);
      break;
    case 'schedule':
      cmdSchedule(paths, flags);
      break;
    case 'pull':
      cmdPull(paths, flags);
      break;
    case 'status':
      cmdStatus(paths);
      break;
    case 'rollback':
      cmdRollback(paths);
      break;
    case 'export-public':
      cmdExportPublic(paths, flags);
      break;
    case 'clone':
      cmdClone(paths, rest, flags);
      break;
    case 'doctor':
      cmdDoctor(paths);
      break;
    case 'guide':
      printGuide();
      break;
    case 'upgrade':
      cmdUpgrade();
      break;
    case '--version':
    case '-v':
      console.log(PKG.version);
      break;
    default:
      printGuide();
      break;
  }
}

main();
