---
name: antigravity-sync
visibility: public
description: 一键云同步与跨机迁移 Google Antigravity 个人大脑（GEMINI.md、自定义 Skills、MCP 配置与插件清单）到你自己的 GitHub 私有仓库；支持路径自动模板化、密钥硬拦截、一键回滚，以及脱敏公开蓝图分享。当用户说「同步我的大脑」「备份反重力配置」「恢复我的配置」「换电脑迁移」「导出公开工作流」时使用。
---

# Antigravity Sync — 个人大脑一键云同步

让你在 macOS、Windows 或重装系统后，1 分钟内把「懂你的反重力」完整搬到新机器，**零服务器、零月费、绝不上传 OAuth Token 与 API Key**。

## 常用指令路由

| 用户大白话 | 执行命令 |
| :--- | :--- |
| 「首次配置大脑云同步 / 帮我建私有大脑仓」 | `antigravity-sync init` |
| 「同步我的大脑 / 备份反重力配置到云端」 | `antigravity-sync push` |
| 「先预览下会同步什么，别真推」 | `antigravity-sync push --dry-run` |
| 「把云端大脑恢复到这台新电脑」 | `antigravity-sync pull` |
| 「恢复后不太对，帮我回滚」 | `antigravity-sync rollback` |
| 「把我的公开 Skill 打包分享给别人」 | `antigravity-sync export-public --skills <skill1,skill2>` |
| 「每周自动同步一次 / 取消每周自动同步」 | `antigravity-sync schedule` / `antigravity-sync schedule --off` |
| 「检查同步环境 / 升级同步工具」 | `antigravity-sync doctor` / `antigravity-sync upgrade` |

## 安全红线
- `push` 永远只推送到用户的 **GitHub Private Repo**（工具会自动校验仓库是否为 Private，Public 仓会被强制拦截）。
- OAuth 登录态、API Key、聊天历史数据库（`*.db`）与大于 2MB 的二进制文件会被三道门禁强制拦截，绝不上云。
- 每次 `pull` 覆盖本机文件前都会自动留一份时间戳快照，随时可 `antigravity-sync rollback` 无损撤回。
