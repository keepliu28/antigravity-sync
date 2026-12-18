import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveRuntimePaths } from '../src/paths.mjs';
import { templatizeJsonObject, restoreJsonObject, templatizeString, restoreString } from '../src/templatizer.mjs';
import { scanTextForSecrets, scanDirectoryForSecrets } from '../src/scanner.mjs';
import {
  collectSnapshot,
  restoreSnapshot,
  rollbackLastRestore,
  exportPublicBlueprint,
  clonePublicBlueprint,
} from '../src/sync.mjs';
import { runWithBoundedRetry, buildLaunchdPlist } from '../src/scheduler.mjs';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('templatizer: longest-prefix replacement & macOS -> Windows round-trip', () => {
  const varsSrc = { HOME: '/Users/alice', WORKSPACE: '/Volumes/work/antigravity' };
  const input = {
    mcpServers: {
      demo: {
        command: '/Users/alice/.local/bin/node',
        args: ['/Volumes/work/antigravity/tools/server.mjs', '/Users/alice/.gemini/data.json'],
        env: {
          API_KEY: ['sk', 'super-secret-value-1234567890'].join('-'),
          LOG_LEVEL: 'info',
        },
      },
    },
  };

  const { data: tpl, extractedSecrets } = templatizeJsonObject(input, varsSrc);
  assert.equal(tpl.mcpServers.demo.command, '{{HOME}}/.local/bin/node');
  assert.equal(tpl.mcpServers.demo.args[0], '{{WORKSPACE}}/tools/server.mjs');
  assert.equal(tpl.mcpServers.demo.args[1], '{{HOME}}/.gemini/data.json');
  assert.equal(tpl.mcpServers.demo.env.API_KEY, '{{SECRET:MCP_DEMO_API_KEY}}');
  assert.equal(tpl.mcpServers.demo.env.LOG_LEVEL, 'info');
  assert.equal(extractedSecrets.length, 1);

  // Restore onto a Windows machine without providing secret
  const varsWin = { HOME: 'C:\\Users\\Bob', WORKSPACE: 'D:\\work\\agy' };
  const { data: restoredWin, missingSecrets } = restoreJsonObject(tpl, varsWin, {}, 'win32');
  assert.equal(restoredWin.mcpServers.demo.command, 'C:\\Users\\Bob\\.local\\bin\\node');
  assert.equal(restoredWin.mcpServers.demo.args[0], 'D:\\work\\agy\\tools\\server.mjs');
  assert.equal(restoredWin.mcpServers.demo.env.API_KEY, '{{SECRET:MCP_DEMO_API_KEY}}');
  assert.equal(missingSecrets.length, 1);
  assert.equal(missingSecrets[0].slot, 'MCP_DEMO_API_KEY');

  // Verify JSON serialization produces valid JSON on Windows
  const serialized = JSON.stringify(restoredWin, null, 2);
  assert.deepEqual(JSON.parse(serialized), restoredWin);
});

test('templatizer: markdown path template & restore', () => {
  const raw = 'Run `node /Volumes/work/antigravity/scripts/a.mjs` and check /Users/alice/.gemini/GEMINI.md';
  const tpl = templatizeString(raw, { HOME: '/Users/alice', WORKSPACE: '/Volumes/work/antigravity' });
  assert.equal(tpl, 'Run `node {{WORKSPACE}}/scripts/a.mjs` and check {{HOME}}/.gemini/GEMINI.md');
  const mac = restoreString(tpl, { HOME: '/Users/charlie', WORKSPACE: '/Users/charlie/work' }, 'darwin');
  assert.equal(mac, 'Run `node /Users/charlie/work/scripts/a.mjs` and check /Users/charlie/.gemini/GEMINI.md');
});

test('scanner: catches API keys, GitHub tokens, high-entropy fields, and ignores placeholders', () => {
  const dirty = [
    `google_key="${'AIza' + 'SyD-1234567890abcdefghijklmnopqrstuvw'}"`,
    `token="${'ghp_' + 'abcdefghijklmnopqrstuvwxyz0123456789'}"`,
    'safe="{{SECRET:MCP_GITHUB_TOKEN}}"',
    'custom_secret="Zx9#mK2$pQ7!vL4@wR8%nT1^yB6&jF3"',
  ].join('\n');

  const findings = scanTextForSecrets(dirty, 'test.json');
  assert.ok(findings.length >= 3, `expected >= 3 findings, got ${findings.length}`);
  assert.ok(findings.every((f) => !f.snippet.includes('{{SECRET:')));
});

test('end-to-end sandbox: collectSnapshot -> restoreSnapshot -> rollbackLastRestore', () => {
  const oldHome = makeTempDir('agy-old-home-');
  const newHome = makeTempDir('agy-new-home-');
  const repoDir = makeTempDir('agy-repo-');

  try {
    const oldPaths = resolveRuntimePaths({ homeDir: oldHome, repoDir });
    fs.mkdirSync(path.join(oldPaths.skillsDir, 'my-skill'), { recursive: true });
    fs.mkdirSync(path.join(oldPaths.skillsDir, 'my-skill', 'node_modules', 'pkg'), { recursive: true });
    fs.writeFileSync(oldPaths.geminiMd, `# My Brain\nWorkspace: ${oldHome}/ws\n`, 'utf8');
    fs.writeFileSync(path.join(oldPaths.skillsDir, 'my-skill', 'SKILL.md'), '---\nname: my-skill\nvisibility: public\n---\nHello\n', 'utf8');
    fs.writeFileSync(path.join(oldPaths.skillsDir, 'my-skill', 'node_modules', 'pkg', 'index.js'), 'module.exports = 1;', 'utf8');
    // L3 forbidden files that must NEVER be synced
    fs.writeFileSync(path.join(oldPaths.geminiDir, 'oauth_creds.json'), '{"access_token":"secret"}', 'utf8');
    fs.writeFileSync(path.join(oldPaths.skillsDir, 'my-skill', '.env'), 'SECRET=123', 'utf8');
    fs.writeFileSync(oldPaths.mcpConfigJson, JSON.stringify({
      mcpServers: {
        localTool: {
          command: `${oldHome}/bin/tool`,
          env: { AUTH_TOKEN: 'ghp_' + 'abcdefghijklmnopqrstuvwxyz0123456789' },
        },
      },
    }, null, 2));

    // 1. Collect snapshot from old machine
    const snap = collectSnapshot(oldPaths, { workspaceDir: `${oldHome}/ws` });
    assert.equal(snap.ok, true, `unexpected secret findings: ${JSON.stringify(snap.secretFindings)}`);
    assert.equal(snap.extractedSecrets.length, 1);
    assert.equal(fs.existsSync(path.join(repoDir, 'skills', 'my-skill', 'node_modules')), false);
    assert.equal(fs.existsSync(path.join(repoDir, 'skills', 'my-skill', '.env')), false);
    assert.equal(fs.existsSync(path.join(repoDir, 'oauth_creds.json')), false);

    // 2. Prepare existing file on new machine to test backup + rollback
    const newPaths = resolveRuntimePaths({ homeDir: newHome, repoDir });
    fs.mkdirSync(newPaths.geminiDir, { recursive: true });
    fs.writeFileSync(newPaths.geminiMd, '# Original New Machine Brain\n', 'utf8');

    const restored = restoreSnapshot(newPaths, { workspaceDir: `${newHome}/new-ws` });
    assert.equal(restored.ok, true);
    assert.equal(restored.needsLogin, true);
    assert.equal(restored.missingSecrets.length, 1);
    const restoredGemini = fs.readFileSync(newPaths.geminiMd, 'utf8');
    assert.ok(restoredGemini.includes(`${newHome}/new-ws`));
    assert.ok(fs.existsSync(path.join(newPaths.skillsDir, 'my-skill', 'SKILL.md')));

    // 3. Rollback on new machine restores original GEMINI.md
    const rb = rollbackLastRestore(newPaths);
    assert.equal(rb.ok, true);
    assert.equal(fs.readFileSync(newPaths.geminiMd, 'utf8'), '# Original New Machine Brain\n');

    // 4. Export public blueprint & non-destructive clone
    const bpDir = makeTempDir('agy-blueprint-');
    const exp = exportPublicBlueprint(oldPaths, bpDir, { author: 'tester' });
    assert.equal(exp.ok, true);
    assert.deepEqual(exp.exportedSkills, ['my-skill']);
    assert.equal(scanDirectoryForSecrets(bpDir, { strictPublic: true }).length, 0);

    const thirdHome = makeTempDir('agy-third-home-');
    const thirdPaths = resolveRuntimePaths({ homeDir: thirdHome });
    const cloned = clonePublicBlueprint(thirdPaths, bpDir);
    assert.deepEqual(cloned.installedSkills, ['my-skill']);
    // Second clone without --force skips existing skill
    const clonedAgain = clonePublicBlueprint(thirdPaths, bpDir);
    assert.deepEqual(clonedAgain.skippedSkills, ['my-skill']);

    fs.rmSync(bpDir, { recursive: true, force: true });
    fs.rmSync(thirdHome, { recursive: true, force: true });
  } finally {
    fs.rmSync(oldHome, { recursive: true, force: true });
    fs.rmSync(newHome, { recursive: true, force: true });
    fs.rmSync(repoDir, { recursive: true, force: true });
  }
});

test('scheduler: skips when offline, stops strictly at 5 retries on failure, and succeeds early', async () => {
  // 1. Offline -> 0 attempts
  let calls = 0;
  const offlineRes = await runWithBoundedRetry(
    async () => { calls++; return { ok: true }; },
    { maxRetries: 5, delayMs: 0, checkOnline: async () => false }
  );
  assert.equal(offlineRes.skippedOffline, true);
  assert.equal(offlineRes.attempts, 0);
  assert.equal(calls, 0);

  // 2. Always fails -> strictly stops at 5 attempts (never loops infinitely)
  let failCalls = 0;
  const failRes = await runWithBoundedRetry(
    async () => { failCalls++; return { ok: false, error: 'network timeout' }; },
    { maxRetries: 5, delayMs: 0, checkOnline: async () => true }
  );
  assert.equal(failRes.ok, false);
  assert.equal(failRes.attempts, 5);
  assert.equal(failCalls, 5);

  // 3. Succeeds on 3rd attempt -> stops immediately at 3
  let okCalls = 0;
  const okRes = await runWithBoundedRetry(
    async (attempt) => { okCalls++; return attempt === 3 ? { ok: true } : { ok: false, error: 'transient' }; },
    { maxRetries: 5, delayMs: 0, checkOnline: async () => true }
  );
  assert.equal(okRes.ok, true);
  assert.equal(okRes.attempts, 3);
  assert.equal(okCalls, 3);

  // 4. Launchd plist contains auto-push and --max-retries 5
  const plist = buildLaunchdPlist({ nodePath: '/usr/bin/node', cliPath: '/app/cli.mjs', logPath: '/tmp/a.log' });
  assert.ok(plist.includes('<string>auto-push</string>'));
  assert.ok(plist.includes('<string>5</string>'));
});
