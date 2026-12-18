import fs from 'node:fs';
import path from 'node:path';
import dns from 'node:dns/promises';
import { execFileSync } from 'node:child_process';

export const DEFAULT_MAX_RETRIES = 5;
export const LAUNCHD_LABEL = 'com.antigravity-sync.weekly';

/**
 * Lightweight network reachability check (DNS resolve github.com).
 */
export async function isNetworkOnline(host = 'github.com') {
  try {
    await dns.lookup(host);
    return true;
  } catch {
    return false;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Run a sync function only when online, with bounded retry (default max 5 attempts).
 * Never retries infinitely.
 */
export async function runWithBoundedRetry(fn, options = {}) {
  const maxRetries = Math.max(1, Number(options.maxRetries || DEFAULT_MAX_RETRIES));
  const checkOnline = options.checkOnline || isNetworkOnline;
  const delayMs = options.delayMs !== undefined ? options.delayMs : 3000;
  const log = options.log || (() => {});

  const online = await checkOnline();
  if (!online) {
    log('offline: skipping scheduled sync');
    return {
      ok: false,
      skippedOffline: true,
      attempts: 0,
      maxRetries,
      error: '当前网络不通，本次定时同步已跳过（等待下一次调度）。',
    };
  }

  let lastError = '';
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const res = await fn(attempt);
      if (res && res.ok !== false) {
        log(`attempt ${attempt}/${maxRetries}: success`);
        return { ok: true, skippedOffline: false, attempts: attempt, maxRetries, result: res };
      }
      lastError = (res && res.error) ? res.error : 'sync returned failure';
    } catch (err) {
      lastError = err && err.message ? err.message : String(err);
    }

    log(`attempt ${attempt}/${maxRetries} failed: ${lastError}`);
    if (attempt < maxRetries && delayMs > 0) {
      // Linear/bounded backoff capped at 30s
      await sleep(Math.min(delayMs * attempt, 30000));
    }
  }

  return {
    ok: false,
    skippedOffline: false,
    attempts: maxRetries,
    maxRetries,
    error: `连续试错 ${maxRetries} 次均失败，已自动终止（不再继续重试）。最后错误：${lastError}`,
  };
}

export function buildLaunchdPlist({ nodePath, cliPath, logPath, weekday = 0, hour = 3, minute = 0, maxRetries = DEFAULT_MAX_RETRIES }) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LAUNCHD_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${nodePath}</string>
    <string>${cliPath}</string>
    <string>auto-push</string>
    <string>--max-retries</string>
    <string>${maxRetries}</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
  </dict>
  <key>StartCalendarInterval</key>
  <dict>
    <key>Weekday</key>
    <integer>${weekday}</integer>
    <key>Hour</key>
    <integer>${hour}</integer>
    <key>Minute</key>
    <integer>${minute}</integer>
  </dict>
  <key>StandardOutPath</key>
  <string>${logPath}</string>
  <key>StandardErrorPath</key>
  <string>${logPath}</string>
  <key>RunAtLoad</key>
  <false/>
</dict>
</plist>
`;
}

export function installWeeklySchedule({ homeDir, nodePath, cliPath, weekday = 0, hour = 3, minute = 0, maxRetries = DEFAULT_MAX_RETRIES, platform = process.platform }) {
  const logPath = path.join(homeDir, '.gemini', '.antigravity-sync-cron.log');

  if (platform === 'darwin') {
    const agentsDir = path.join(homeDir, 'Library', 'LaunchAgents');
    fs.mkdirSync(agentsDir, { recursive: true });
    const plistPath = path.join(agentsDir, `${LAUNCHD_LABEL}.plist`);
    const xml = buildLaunchdPlist({ nodePath, cliPath, logPath, weekday, hour, minute, maxRetries });
    fs.writeFileSync(plistPath, xml, 'utf8');

    try {
      execFileSync('launchctl', ['unload', plistPath], { stdio: 'ignore' });
    } catch {
      // ignore if not previously loaded
    }
    execFileSync('launchctl', ['load', plistPath], { stdio: 'pipe' });
    return {
      ok: true,
      platform: 'darwin',
      plistPath,
      logPath,
      schedule: `每周日 ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}（电脑休眠错过将在唤醒后补跑一次，联网才执行，失败最多试错 ${maxRetries} 次）`,
    };
  }

  if (platform === 'win32') {
    const cmd = `schtasks /Create /SC WEEKLY /D SUN /ST ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')} /TN "AntigravitySyncWeekly" /TR "\\"${nodePath}\\" \\"${cliPath}\\" auto-push --max-retries ${maxRetries}" /F`;
    return {
      ok: true,
      platform: 'win32',
      command: cmd,
      logPath,
      schedule: `Windows 请在 PowerShell 执行上述 schtasks 命令以启用每周定时同步（失败最多试错 ${maxRetries} 次）。`,
    };
  }

  const cronLine = `${minute} ${hour} * * ${weekday} ${nodePath} ${cliPath} auto-push --max-retries ${maxRetries} >> ${logPath} 2>&1`;
  return {
    ok: true,
    platform,
    cronLine,
    logPath,
    schedule: `Linux 请将以下定时任务加入 crontab -e：\n${cronLine}`,
  };
}

export function uninstallWeeklySchedule({ homeDir, platform = process.platform }) {
  if (platform === 'darwin') {
    const plistPath = path.join(homeDir, 'Library', 'LaunchAgents', `${LAUNCHD_LABEL}.plist`);
    if (fs.existsSync(plistPath)) {
      try {
        execFileSync('launchctl', ['unload', plistPath], { stdio: 'ignore' });
      } catch {
        // ignore
      }
      fs.unlinkSync(plistPath);
    }
    return { ok: true, removed: plistPath };
  }
  return { ok: true, note: '请在系统计划任务/crontab 中移除 AntigravitySyncWeekly。' };
}
