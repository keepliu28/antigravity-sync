import path from 'node:path';
import { toPosixPath } from './paths.mjs';

const SECRET_KEY_HINT = /(key|token|secret|password|passwd|authorization|cookie|credential|api_key|apikey)/i;

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildReplacementPairs(vars) {
  const pairs = [];
  if (vars.WORKSPACE) {
    const raw = String(vars.WORKSPACE).replace(/[\\/]+$/, '');
    if (raw) {
      pairs.push({ raw, posix: toPosixPath(raw), token: '{{WORKSPACE}}' });
    }
  }
  if (vars.HOME) {
    const raw = String(vars.HOME).replace(/[\\/]+$/, '');
    if (raw) {
      pairs.push({ raw, posix: toPosixPath(raw), token: '{{HOME}}' });
    }
  }
  // Longest prefix first so {{WORKSPACE}} inside {{HOME}} matches before {{HOME}}
  pairs.sort((a, b) => b.posix.length - a.posix.length);
  return pairs;
}

export function templatizeString(str, vars = {}) {
  if (typeof str !== 'string' || !str) return str;
  const pairs = buildReplacementPairs(vars);
  let out = str;
  for (const { raw, posix, token } of pairs) {
    // Match both native raw path and POSIX-normalized path
    const variants = Array.from(new Set([raw, posix, raw.replace(/\//g, '\\')]));
    for (const v of variants) {
      if (!v) continue;
      const rx = new RegExp(escapeRegExp(v), 'g');
      if (rx.test(out)) {
        out = out.replace(rx, token);
      }
    }
  }
  // Normalize backslashes after template token so stored template is always POSIX-clean
  out = out.replace(/(\{\{(?:HOME|WORKSPACE)\}\})([^\s"'`]*)/g, (_, tok, rest) => {
    return tok + rest.replace(/\\/g, '/');
  });
  return out;
}

export function restoreString(str, vars = {}, targetPlatform = process.platform) {
  if (typeof str !== 'string' || !str) return str;
  const isWin = targetPlatform === 'win32';
  const homeVal = vars.HOME ? String(vars.HOME).replace(/[\\/]+$/, '') : '';
  const wsVal = vars.WORKSPACE ? String(vars.WORKSPACE).replace(/[\\/]+$/, '') : '';

  let out = str;
  const replaceToken = (tok, val) => {
    if (!val) return;
    const rx = new RegExp(escapeRegExp(tok) + '([^\\s"\'`]*)', 'g');
    out = out.replace(rx, (_, suffix) => {
      const joined = val + suffix;
      return isWin ? path.win32.normalize(joined.replace(/\//g, '\\')) : joined.replace(/\\/g, '/');
    });
  };

  replaceToken('{{WORKSPACE}}', wsVal);
  replaceToken('{{HOME}}', homeVal);
  return out;
}

/**
 * AST-level JSON templatizer:
 * - Converts HOME/WORKSPACE paths to {{HOME}}/{{WORKSPACE}}
 * - Extracts secret-like fields inside mcpServers.*.env / headers into {{SECRET:MCP_<SERVER>_<KEY>}}
 */
export function templatizeJsonObject(obj, vars = {}, context = {}) {
  const extractedSecrets = [];

  function walk(node, keyPath) {
    if (typeof node === 'string') {
      return templatizeString(node, vars);
    }
    if (Array.isArray(node)) {
      return node.map((item, idx) => walk(item, [...keyPath, String(idx)]));
    }
    if (node && typeof node === 'object') {
      const out = {};
      for (const [k, v] of Object.entries(node)) {
        const nextPath = [...keyPath, k];
        const isInMcpEnvOrHeaders =
          keyPath.length >= 3 &&
          keyPath[0] === 'mcpServers' &&
          (keyPath[2] === 'env' || keyPath[2] === 'headers');

        if (typeof v === 'string' && isInMcpEnvOrHeaders && SECRET_KEY_HINT.test(k) && v.trim() !== '') {
          if (v.startsWith('{{SECRET:')) {
            out[k] = v;
          } else {
            const serverSlug = keyPath[1].toUpperCase().replace(/[^A-Z0-9]+/g, '_');
            const keySlug = k.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
            const slot = `MCP_${serverSlug}_${keySlug}`;
            extractedSecrets.push({ slot, server: keyPath[1], key: k });
            out[k] = `{{SECRET:${slot}}}`;
          }
        } else {
          out[k] = walk(v, nextPath);
        }
      }
      return out;
    }
    return node;
  }

  return {
    data: walk(obj, []),
    extractedSecrets,
  };
}

export function restoreJsonObject(obj, vars = {}, secrets = {}, targetPlatform = process.platform) {
  const missingSecrets = [];

  function walk(node, keyPath) {
    if (typeof node === 'string') {
      const secretMatch = node.match(/^\{\{SECRET:([A-Z0-9_]+)\}\}$/);
      if (secretMatch) {
        const slot = secretMatch[1];
        if (secrets[slot] !== undefined && secrets[slot] !== '') {
          return String(secrets[slot]);
        }
        if (process.env[slot]) {
          return String(process.env[slot]);
        }
        missingSecrets.push({ slot, path: keyPath.join('.') });
        return node; // Keep placeholder cleanly rather than corrupting JSON
      }
      return restoreString(node, vars, targetPlatform);
    }
    if (Array.isArray(node)) {
      return node.map((item, idx) => walk(item, [...keyPath, String(idx)]));
    }
    if (node && typeof node === 'object') {
      const out = {};
      for (const [k, v] of Object.entries(node)) {
        out[k] = walk(v, [...keyPath, k]);
      }
      return out;
    }
    return node;
  }

  return {
    data: walk(obj, []),
    missingSecrets,
  };
}
