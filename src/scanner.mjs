import fs from 'node:fs';
import path from 'node:path';

/**
 * Hardcoded L3 blacklist: files/directories that must NEVER enter a sync repo.
 */
export const FORBIDDEN_DIR_NAMES = new Set([
  '.git',
  'node_modules',
  '__pycache__',
  '.venv',
  'venv',
  '.pytest_cache',
  '.mypy_cache',
  'cache',
  'logs',
  'tmp',
  'crashes',
  'daemon',
  'conversations',
  'brain',
  'presence',
  'annotations',
  'voice_chats',
  'persistent_terminals',
  'sidecar_data',
  'plugin_data',
]);

export const FORBIDDEN_FILE_PATTERNS = [
  /^oauth_creds\.json$/i,
  /^google_accounts\.json$/i,
  /oauth.*token/i,
  /^antigravity-oauth-token/i,
  /^jetski-standalone-oauth-token/i,
  /^credentials\.json$/i,
  /^\.env($|\.)/i,
  /\.(pem|key|p12|pfx|jks|keystore)$/i,
  /^id_(rsa|ed25519|ecdsa|dsa)(\.pub)?$/i,
  /\.(db|db-shm|db-wal|sqlite|sqlite3|vscdb)$/i,
  /\.DS_Store$/i,
  /\.(mp4|mov|mkv|avi|wav|mp3|m4a|zip|tar|gz|dmg|pkg|exe|onnx|pt|pth|safetensors|gguf|bin)$/i,
  /^\.antigravity-sync\.local\.json$/i,
];

export const MAX_SYNC_FILE_BYTES = 2 * 1024 * 1024; // 2 MB hard ceiling

export const SECRET_PATTERNS = [
  { name: 'Google API Key', regex: /AIza[0-9A-Za-z\-_]{35}/g },
  { name: 'GitHub Token', regex: /\bgh[pousr]_[A-Za-z0-9_]{36,}\b/g },
  { name: 'GitHub Fine-Grained PAT', regex: /\bgithub_pat_[A-Za-z0-9_]{22,}\b/g },
  { name: 'OpenAI / Secret Key', regex: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9\-_]{20,}\b/g },
  { name: 'Anthropic API Key', regex: /\bsk-ant-[A-Za-z0-9\-_]{20,}\b/g },
  { name: 'AWS Access Key', regex: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: 'Slack Token', regex: /\bxox[baprs]-[A-Za-z0-9\-]{10,}\b/g },
  { name: 'Bearer Token', regex: /Bearer\s+[A-Za-z0-9._\-]{24,}/g },
  { name: 'Private Key Block', regex: /-----BEGIN [A-Z0-9 ]+PRIVATE KEY-----/g },
];

export function isForbiddenDir(dirName) {
  return FORBIDDEN_DIR_NAMES.has(dirName);
}

export function isForbiddenFile(fileName, fileSize = 0) {
  if (fileSize > MAX_SYNC_FILE_BYTES) {
    return { blocked: true, reason: `exceeds ${Math.round(MAX_SYNC_FILE_BYTES / 1024 / 1024)}MB limit` };
  }
  for (const rx of FORBIDDEN_FILE_PATTERNS) {
    if (rx.test(fileName)) {
      return { blocked: true, reason: `matches L3 blacklist (${rx.source})` };
    }
  }
  return { blocked: false, reason: '' };
}

export function shannonEntropy(str) {
  if (!str || str.length === 0) return 0;
  const freq = new Map();
  for (const ch of str) {
    freq.set(ch, (freq.get(ch) || 0) + 1);
  }
  let entropy = 0;
  for (const count of freq.values()) {
    const p = count / str.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

function maskSnippet(s) {
  if (s.length <= 10) return '***';
  return `${s.slice(0, 4)}...${s.slice(-4)}`;
}

function isLikelyBenignToken(val) {
  if (!val) return true;
  if (val.includes('{{SECRET:') || val.includes('{{HOME}}') || val.includes('{{WORKSPACE}}')) return true;
  if (/^https?:\/\//i.test(val)) return true;
  if (/^[a-f0-9]{32,64}$/i.test(val)) return true; // sha256/md5 hashes in lockfiles
  if (/^(?:[A-Za-z0-9._-]+\/){2,}/.test(val)) return true; // file paths
  if (val.includes(' ') && !/^Bearer\s+/i.test(val)) return true;
  return false;
}

export function scanTextForSecrets(text, relPath, options = {}) {
  const findings = [];
  const allowlist = options.allowlist || new Set();
  const isStrictPublic = Boolean(options.strictPublic);
  const lines = text.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNo = i + 1;

    // 1. Regex rules
    for (const rule of SECRET_PATTERNS) {
      rule.regex.lastIndex = 0;
      let match;
      while ((match = rule.regex.exec(line)) !== null) {
        const hit = match[0];
        if (allowlist.has(hit) || hit.includes('{{SECRET:')) continue;
        findings.push({
          file: relPath,
          line: lineNo,
          rule: rule.name,
          snippet: maskSnippet(hit),
        });
      }
    }

    // 2. High-entropy value check on JSON/YAML/ENV-like assignments
    const kvMatch = line.match(/["']?([A-Za-z0-9_.-]*(?:key|token|secret|password|passwd|auth|credential)[A-Za-z0-9_.-]*)["']?\s*[:=]\s*["']([^"'\s]{20,})["']/i);
    if (kvMatch) {
      const val = kvMatch[2];
      if (!allowlist.has(val) && !isLikelyBenignToken(val)) {
        const ent = shannonEntropy(val);
        const threshold = isStrictPublic ? 3.8 : 4.2;
        if (ent >= threshold) {
          findings.push({
            file: relPath,
            line: lineNo,
            rule: `High-Entropy Secret Field (${kvMatch[1]}, H=${ent.toFixed(2)})`,
            snippet: maskSnippet(val),
          });
        }
      }
    }
  }

  return findings;
}

export function loadAllowlist(dirPath) {
  const set = new Set();
  const fp = path.join(dirPath, '.antigravity-sync-allowlist');
  if (!fs.existsSync(fp)) return set;
  for (const line of fs.readFileSync(fp, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed && !trimmed.startsWith('#')) set.add(trimmed);
  }
  return set;
}

export function scanDirectoryForSecrets(rootDir, options = {}) {
  const findings = [];
  const allowlist = options.allowlist || loadAllowlist(rootDir);

  function walk(cur) {
    if (!fs.existsSync(cur)) return;
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, entry.name);
      const rel = path.relative(rootDir, full).replace(/\\/g, '/');
      if (entry.isDirectory()) {
        if (entry.name === '.git' || isForbiddenDir(entry.name)) continue;
        walk(full);
      } else if (entry.isFile()) {
        const stat = fs.statSync(full);
        const check = isForbiddenFile(entry.name, stat.size);
        if (check.blocked) {
          findings.push({
            file: rel,
            line: 0,
            rule: `Forbidden L3 File (${check.reason})`,
            snippet: entry.name,
          });
          continue;
        }
        // Only scan text-like files
        const buf = fs.readFileSync(full);
        if (buf.includes(0)) continue; // binary file
        const text = buf.toString('utf8');
        findings.push(...scanTextForSecrets(text, rel, { ...options, allowlist }));
      }
    }
  }

  walk(rootDir);
  return findings;
}
