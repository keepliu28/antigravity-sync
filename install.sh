#!/usr/bin/env bash
set -euo pipefail

REPO_URL="https://github.com/keepliu28/antigravity-sync.git"
INSTALL_DIR="${AGY_SYNC_INSTALL_DIR:-${HOME}/.antigravity-sync}"
SKILL_DST="${HOME}/.gemini/config/skills/antigravity-sync"

echo ""
echo "⚡ Installing antigravity-sync (macOS / Linux)..."
echo ""

if ! command -v node >/dev/null 2>&1; then
  echo "❌ Node.js (>= 18) is required. Install it from https://nodejs.org or via: brew install node"
  exit 1
fi

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [ "${NODE_MAJOR}" -lt 18 ]; then
  echo "❌ Node.js >= 18 is required (found v$(node -v)). Please upgrade Node.js."
  exit 1
fi

if ! command -v git >/dev/null 2>&1; then
  echo "❌ git is required. Please install git first."
  exit 1
fi

if [ -d "${INSTALL_DIR}/.git" ]; then
  echo "🔄 Updating existing installation at ${INSTALL_DIR}..."
  git -C "${INSTALL_DIR}" pull --rebase origin main
else
  echo "📦 Cloning ${REPO_URL} -> ${INSTALL_DIR}..."
  rm -rf "${INSTALL_DIR}"
  git clone --depth 1 "${REPO_URL}" "${INSTALL_DIR}"
fi

chmod +x "${INSTALL_DIR}/bin/cli.mjs"

# Link CLI into user PATH if possible
BIN_DIR="${HOME}/.local/bin"
mkdir -p "${BIN_DIR}"
ln -sf "${INSTALL_DIR}/bin/cli.mjs" "${BIN_DIR}/antigravity-sync"
ln -sf "${INSTALL_DIR}/bin/cli.mjs" "${BIN_DIR}/agy-sync"

# Install embedded Antigravity Skill so users can trigger via natural language
mkdir -p "${SKILL_DST}"
cp "${INSTALL_DIR}/skills/antigravity-sync/SKILL.md" "${SKILL_DST}/SKILL.md"

echo "✅ Installed CLI to ${BIN_DIR}/antigravity-sync (and agy-sync)"
echo "✅ Installed Antigravity Skill to ${SKILL_DST}/SKILL.md"

if [[ ":${PATH}:" != *":${BIN_DIR}:"* ]]; then
  echo ""
  echo "💡 Add this line to your ~/.zshrc or ~/.bashrc if 'antigravity-sync' is not found:"
  echo "   export PATH=\"\$HOME/.local/bin:\$PATH\""
fi

echo ""
node "${INSTALL_DIR}/bin/cli.mjs" doctor || true
node "${INSTALL_DIR}/bin/cli.mjs" guide
