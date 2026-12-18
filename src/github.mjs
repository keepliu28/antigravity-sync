import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export function runCmd(cmd, args, options = {}) {
  try {
    const stdout = execFileSync(cmd, args, {
      cwd: options.cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...(options.env || {}) },
    });
    return { ok: true, stdout: stdout.trim(), stderr: '' };
  } catch (err) {
    return {
      ok: false,
      stdout: (err.stdout || '').toString().trim(),
      stderr: (err.stderr || err.message || '').toString().trim(),
      code: err.status ?? 1,
    };
  }
}

export function checkGitInstalled() {
  const res = runCmd('git', ['--version']);
  return { ok: res.ok, version: res.stdout };
}

export function checkGhAuth() {
  const ver = runCmd('gh', ['--version']);
  if (!ver.ok) return { installed: false, loggedIn: false, user: '' };
  const status = runCmd('gh', ['auth', 'status']);
  if (!status.ok) return { installed: true, loggedIn: false, user: '' };
  const userRes = runCmd('gh', ['api', 'user', '--jq', '.login']);
  return { installed: true, loggedIn: true, user: userRes.ok ? userRes.stdout : '' };
}

export function ensureGitRepo(repoDir) {
  fs.mkdirSync(repoDir, { recursive: true });
  if (!fs.existsSync(path.join(repoDir, '.git'))) {
    const init = runCmd('git', ['init', '-b', 'main'], { cwd: repoDir });
    if (!init.ok) {
      runCmd('git', ['init'], { cwd: repoDir });
      runCmd('git', ['checkout', '-b', 'main'], { cwd: repoDir });
    }
  }
  const gitignorePath = path.join(repoDir, '.gitignore');
  if (!fs.existsSync(gitignorePath)) {
    fs.writeFileSync(gitignorePath, '.DS_Store\n*.tmp.*\n.antigravity-sync.local.json\n', 'utf8');
  }
}

export function ensurePrivateRemoteRepo(repoDir, repoName = 'my-antigravity-brain') {
  const gh = checkGhAuth();
  if (!gh.installed) {
    return { ok: false, error: '未检测到 GitHub CLI (`gh`)。请先安装并登录：brew install gh && gh auth login（Windows: winget install GitHub.cli && gh auth login）' };
  }
  if (!gh.loggedIn) {
    return { ok: false, error: 'GitHub CLI (`gh`) 尚未登录。请先运行：gh auth login' };
  }

  const fullName = repoName.includes('/') ? repoName : `${gh.user}/${repoName}`;
  const view = runCmd('gh', ['repo', 'view', fullName, '--json', 'url,isPrivate']);
  let repoUrl = '';

  if (view.ok) {
    try {
      const parsed = JSON.parse(view.stdout);
      if (!parsed.isPrivate) {
        return {
          ok: false,
          error: `安全拦截：目标仓库 ${fullName} 是公开仓库（Public）！为保护你的个人大脑，拒绝推送到公开仓库。请改用私有仓库名。`,
        };
      }
      repoUrl = parsed.url;
    } catch {
      repoUrl = `https://github.com/${fullName}`;
    }
  } else {
    const create = runCmd('gh', [
      'repo', 'create', fullName,
      '--private',
      '--description', 'Personal Google Antigravity brain & config backup (managed by antigravity-sync)',
    ]);
    if (!create.ok) {
      return { ok: false, error: `创建私有仓库 ${fullName} 失败：${create.stderr}` };
    }
    repoUrl = `https://github.com/${fullName}`;
  }

  ensureGitRepo(repoDir);
  const remoteUrl = `${repoUrl.replace(/\.git$/, '')}.git`;
  const existing = runCmd('git', ['remote', 'get-url', 'origin'], { cwd: repoDir });
  if (existing.ok) {
    runCmd('git', ['remote', 'set-url', 'origin', remoteUrl], { cwd: repoDir });
  } else {
    runCmd('git', ['remote', 'add', 'origin', remoteUrl], { cwd: repoDir });
  }

  return { ok: true, fullName, repoUrl, remoteUrl, user: gh.user };
}

export function commitAndPush(repoDir, message) {
  runCmd('git', ['add', '-A'], { cwd: repoDir });
  const diff = runCmd('git', ['status', '--porcelain'], { cwd: repoDir });
  if (!diff.stdout) {
    return { ok: true, changed: false, message: '云端已是最新，本次无新改动。' };
  }

  // Ensure git user is configured in fresh environments
  const name = runCmd('git', ['config', 'user.name'], { cwd: repoDir });
  if (!name.ok || !name.stdout) {
    runCmd('git', ['config', 'user.name', 'antigravity-sync'], { cwd: repoDir });
    runCmd('git', ['config', 'user.email', 'antigravity-sync@users.noreply.github.com'], { cwd: repoDir });
  }

  const commit = runCmd('git', ['commit', '-m', message], { cwd: repoDir });
  if (!commit.ok) {
    return { ok: false, error: `git commit 失败：${commit.stderr}` };
  }

  const push = runCmd('git', ['push', '-u', 'origin', 'main'], { cwd: repoDir });
  if (!push.ok) {
    return { ok: false, error: `git push 失败：${push.stderr}` };
  }

  return { ok: true, changed: true, message: '已安全提交并推送到你的 GitHub 私有仓库。' };
}

export function cloneOrPullRemote(repoDir, repoFullName) {
  const gh = checkGhAuth();
  let targetUrl = repoFullName;
  if (!/^https?:\/\/|^git@/.test(repoFullName)) {
    const full = repoFullName.includes('/') ? repoFullName : (gh.user ? `${gh.user}/${repoFullName}` : repoFullName);
    targetUrl = `https://github.com/${full}.git`;
  }

  if (fs.existsSync(path.join(repoDir, '.git'))) {
    const pull = runCmd('git', ['pull', '--rebase', 'origin', 'main'], { cwd: repoDir });
    if (!pull.ok) {
      return { ok: false, error: `git pull 失败：${pull.stderr}` };
    }
    return { ok: true, action: 'pulled', targetUrl };
  }

  fs.mkdirSync(path.dirname(repoDir), { recursive: true });
  const clone = runCmd('git', ['clone', targetUrl, repoDir]);
  if (!clone.ok) {
    return { ok: false, error: `克隆私有仓库失败：${clone.stderr}` };
  }
  return { ok: true, action: 'cloned', targetUrl };
}
