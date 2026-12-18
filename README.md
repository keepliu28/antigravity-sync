# ⚡ antigravity-sync

> **One-click cloud sync & cross-machine migration for Google Antigravity** — carry your `GEMINI.md`, custom Skills, MCP configs, and Plugins across macOS, Windows, and Linux via **your own private GitHub repo**.
>
> **Google Antigravity 个人大脑一键云同步与跨机迁移工具** —— 零服务器、零月费、零密钥泄露，换电脑 1 分钟让新环境同样懂你。

![antigravity-sync hero](./assets/hero-banner.svg)

---

## Why antigravity-sync? / 为什么需要它？

Google Antigravity stores your accumulated rules (`~/.gemini/GEMINI.md`), custom Skills, MCP server wiring, and plugin preferences **locally**. When you switch laptops, reinstall macOS/Windows, or move between machines, the fresh Antigravity instance forgets everything about your workflow.

`antigravity-sync` solves this cleanly with **zero backend servers**:
- 🔒 **Private by Default**: Syncs only to **your own GitHub Private Repository** (`my-antigravity-brain`). Refuses to push personal configs to any Public repo.
- 🛡️ **3-Layer Secret Gate**: Hard-blocks OAuth tokens (`oauth_creds.json`), chat databases (`*.db`), `.env`, private keys, regex-matched API keys (`AIza...`, `ghp_...`, `sk-...`), and high-entropy secrets before any `git commit`.
- 🔁 **Cross-Platform Path Templatizer**: Automatically turns `/Users/alice/...` and `/Volumes/work/...` into `{{HOME}}` and `{{WORKSPACE}}` on push, and restores them cleanly on macOS, Linux, or Windows (valid escaped JSON paths).
- ⏪ **Atomic Restore + Instant Rollback**: Every `pull` snapshots your existing local files before writing. Run `antigravity-sync rollback` anytime to undo.
- 🌍 **Sanitized Public Blueprints**: One command to export opt-in public Skills + sanitized MCP skeleton so others can clone your workflow without leaking your private rules.

![Architecture](./assets/architecture.svg)

---

## ⚡ 1-Minute Quick Start / 一键安装

### macOS / Linux
```bash
curl -fsSL https://raw.githubusercontent.com/keepliu28/antigravity-sync/main/install.sh | bash
```

### Windows (PowerShell)
```powershell
irm https://raw.githubusercontent.com/keepliu28/antigravity-sync/main/install.ps1 | iex
```

> Prerequisites: **Node.js >= 18**, **Git**, and **GitHub CLI (`gh`)** logged in (`gh auth login`).

---

## 🎯 5 Ready-to-Use Examples / 5 条最常用示范

```bash
# 1. First-time setup: auto-creates your PRIVATE repo & pushes your Antigravity brain
antigravity-sync init

# 2. Daily backup after updating GEMINI.md or adding new Skills
antigravity-sync push

# 3. Restore on a new Mac / Windows machine (1-minute full migration)
antigravity-sync pull --repo <your-github-username>/my-antigravity-brain

# 4. Undo the last restore safely
antigravity-sync rollback

# 5. Export a sanitized Public Blueprint to share selected Skills with friends
antigravity-sync export-public --out ./my-agy-blueprint --skills deep-think
```

**Or just talk to Antigravity directly** (the installer automatically adds the built-in `antigravity-sync` Skill):
- *"同步我的大脑到云端"* / *"Sync my Antigravity brain"*
- *"把云端大脑恢复到这台新电脑"* / *"Restore my Antigravity config"*
- *"先预览会同步什么，别真推"* / *"Dry-run antigravity-sync push"*

---

## 🔍 What Gets Synced (and What NEVER Leaves Your Machine)

| Layer | Assets | Behavior |
| :--- | :--- | :--- |
| **L1 · Brain & Skills** | `~/.gemini/GEMINI.md`, `config/rules/`, `config/skills/`, `manifests/` (Plugins & `.agents/skills` lock/index) | Synced to your **Private Repo** (`node_modules`, `.git`, `__pycache__`, and `>2MB` binaries auto-excluded) |
| **L2 · Templatized Configs** | `config/mcp_config.json`, `config/config.json`, `hooks.json`, `antigravity-cli/settings.json` | Paths rewritten to `{{HOME}}` / `{{WORKSPACE}}`; MCP `env`/`headers` secrets extracted to `{{SECRET:MCP_*}}` |
| **L3 · Strictly Blocked** | `oauth_creds.json`, `*oauth*token*`, `google_accounts.json`, `*.db`, `*.sqlite*`, `.env*`, `*.pem`/`*.key`, chat history | **Never copied, never committed.** On a new machine, `pull` reminds you to sign in fresh via Antigravity App / `agy auth login`. |

---

## 🩺 Maintenance & Self-Upgrade / 体检与一键升级

```bash
antigravity-sync schedule  # Enable weekly online-only auto-sync (stops after max 5 retries)
antigravity-sync doctor    # Check Node, Git, gh auth, paths & workspace variables
antigravity-sync status    # Show bound private repo, last push/pull & backup path
antigravity-sync guide     # Reprint the 5 quick examples anytime
antigravity-sync upgrade   # Pull latest release from GitHub & run smoke test
```

## License

MIT © [keepliu28](https://github.com/keepliu28)
