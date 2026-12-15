# 本机 Agent 订阅接入（第一、二阶段）验收记录

日期：2026-12-14  
参考来源：`makecindy/cindy@f6ca9a46`（Apache-2.0，见根目录 [THIRD-PARTY-NOTICES.md](../../../THIRD-PARTY-NOTICES.md)）

## 第一阶段实现范围

1. **跨平台 CLI 路径发现**（`server/cli-discovery.mjs`、`desktop/main.mjs`）：补全 macOS `nvm`/`fnm`/`volta`/`npm-global`/`pnpm`/`mise`/`bun`/`cargo`/Homebrew 与 Windows `%APPDATA%\npm`、`%LOCALAPPDATA%\Programs\claude`、`scoop` 等 GUI 盲区路径。
2. **Codex 本机订阅复用与无损断开**（`server/codex-auth-link.mjs`、`server/codex-auth-invalidation.mjs`、`server/agent-auth.mjs`）：
   - 复用本机订阅（`system-shared`）：在 `<AI_AGENT_STATE_DIR>/codex-home/auth.json` 建立原子软链（POSIX `symlink + rename`；Windows PowerShell 原子移动与 ACL 修复），本地解码 JWT 提取邮箱与套餐（如 `Plus` / `Pro`），运行期保持系统 `$CODEX_HOME` 以兼容原生会话与 Skills 发现。
   - 无损断开：写入 `auth-invalidated-system.json` 五元组指纹并 fail-closed，不删除 `~/.codex/auth.json`；提供「一键接入本机订阅」快速恢复。
   - 应用内独立登录（`instance-isolated`）：支持浏览器与设备码（`codex login --device-auth`）登录、取消与超时清理，凭据落在 `<AI_AGENT_STATE_DIR>/codex-home`（`cli_auth_credentials_store = "file"`）。
3. **Claude Code 订阅探测与应用内登录**（`server/claude-auth.mjs`、`server/claude-runtime.mjs`）：
   - 清理 ANSI 控制符并解析 `claude auth status --json`（必要时回退 `--text`），区分 `claude.ai` 订阅（展示邮箱与套餐，如 `Max 20×`）、API Key 认证与旧版极简输出。
   - 支持应用内 `claude auth login --claudeai`（Windows 走可见控制台 PowerShell 监督器）、取消和无损断开（不执行 `claude auth logout`）。
4. **桌面协议、打包与前端界面**：
   - `desktop/protocol.mjs` 与 `forge.config.cjs` 显式放行认证路由、新增服务端模块及 `THIRD-PARTY-NOTICES.md`。
   - 设置弹窗新增 `NativeAgentsCard`，工作台助手弹出层与经典 AI 面板同步展示订阅账号、来源标记及一键接入/登录/取消操作。

## 第二阶段实现范围

1. **多目录账号扫描与切换**（`server/agent-profiles.mjs`、`server/agent-auth.mjs`、`server/codex-runtime.mjs`、`server/claude-runtime.mjs`、`server/agents.mjs`）：
   - 自动扫描 `~/.codex` / `~/.codex-*` 与 `~/.claude` / `~/.claude-*`（排除应用内部 `stateDir`、`-cindy-`/`-papertrail-` 托管目录与根/主目录，单次上限 12 个探测），支持手动指定绝对路径。
   - 服务端签发 10 分钟 TTL 一次性 `receipt`，通过 `/api/ai/agents/profiles/attach` 切换前重新探测目录真实路径与账号身份（TOCTOU 防护）。
   - 切换外部目录后，Codex 路由 `CODEX_HOME` 并自动回收旧长连接，Claude Code 路由 `CLAUDE_CONFIG_DIR`（含状态探测、会话列表/读取与对话运行）；若外部目录后续被移除则 fail-closed，不静默回退到其他账号。
   - 设置页 `NativeAgentsCard` 为 Codex / Claude Code 增加「多目录账号」面板，展示已发现目录、当前使用状态、一键切换与手动目录输入。
2. **本机 AI 工具配置扫描与安全导入**（`server/local-config-import.mjs`、`server/ai.mjs`、`desktop/local-ai.mjs`、`desktop/main.mjs`）：
   - 零 C++ 原生依赖扫描 5 个本机工具来源：`OpenCode`（`.json`/`.jsonc` 注释与尾逗号清理 + `auth.json`）、`CC-Switch`（Node 24 内置 `node:sqlite` 只读查询 `cc-switch.db` + `config.json` 回退）、`Alma`（`node:sqlite` 只读查询 `chat_threads.db`）、`Codex CLI`（自包含安全 TOML 子集解析 + `auth.json` + `model_catalog_json`）与 `Claude Code`（`settings.json`）。
   - 严格区分协议兼容性：OpenAI 兼容 HTTPS 接口标记「可直接导入」；Anthropic Messages / Gemini / 动态占位符凭据明确标注原因并阻止错误导入。
   - 原始 API Key 仅暂存于服务端 10 分钟 TTL 草稿，永远不返回前端；通过 `/api/ai/config/import/apply` 确认导入前执行 SHA-256 TOCTOU 复核，随后在 Electron 桌面端经 `safeStorage` 加密写入 `ai-settings.json`（浏览器开发模式写入 `.env.local`）并即时生效。
   - 设置页 `AISettingsForm` 新增「从本机工具导入」面板，展示 5 来源扫描概况、兼容项模型选择与一键确认导入。
3. **桌面安全协议与安装包白名单**（`desktop/protocol.mjs`、`forge.config.cjs`）：
   - 放行 4 条新 POST 路由：`/api/ai/agents/profiles/scan`、`/api/ai/agents/profiles/attach`、`/api/ai/config/import/scan`、`/api/ai/config/import/apply`。
   - 打包清单纳入 `/server/agent-profiles.mjs` 与 `/server/local-config-import.mjs`（生产服务相对依赖共计 24 个 `.mjs` 模块）。

## 验证结果

- `npm run check`：通过（0 错误）
- `npm run test:server`：391/391 通过（含第二阶段新增 `server/agent-profiles.test.mjs` 4 项、`server/local-config-import.test.mjs` 4 项，覆盖真实 `node:sqlite`、`jsonc`/TOML 解析、零密钥泄露、TOCTOU 拒绝、fail-closed 及 HTTP 端到端聊天生效）
- `npm run test:desktop`：27/27 通过（含 24 个生产服务模块依赖遍历与新增 4 条桌面协议 POST 路由校验）
- `npm run test`：881/881 通过（58 个测试文件，含 `tests/unit/agent-subscriptions.test.ts`）
- `npx playwright test tests/e2e/agent-subscriptions.spec.ts`：3/3 通过（覆盖 1440×900、1280×800、1024×768 布局无溢出、多目录账号扫描切换、本机配置导入与断连一键接入保草稿）
- 本机只读真实探测（隔离临时 `stateDir`，未修改真实凭据与配置文件）：
  - 多目录扫描识别 `/Users/amos/.codex`（`Pro` · `subscription` · `isDefault: true`）；本机未建立 `~/.codex-*` 或 `~/.claude-*` 多目录及 CC-Switch/Alma 配置，OpenCode v2 仅存 `opencode.db` 而无静态 `auth.json` API Key，均按预期返回空列表且零报错。
- `npm run desktop:package` + `npx playwright test --config playwright.desktop.config.ts tests/desktop/continuous-workspace.spec.ts`：5/5 通过（验证 `app.asar` 包含全部新模块与 `THIRD-PARTY-NOTICES.md`，且跨重启恢复正常）

## 截图证据

- [settings-ready-1440.png](settings-ready-1440.png)（1440×900 设置页已自动识别本机订阅）
- [settings-disconnected-1440.png](settings-disconnected-1440.png)（1440×900 无损断开后展示本机订阅与一键接入）
- [settings-device-code-1440.png](settings-device-code-1440.png)（1440×900 设备码登录进行中与取消）
- [settings-1024.png](settings-1024.png)（1024px 下独立登录后状态与零溢出）
- [workbench-picker-1280.png](workbench-picker-1280.png)（1280×800 工作台助手弹出层展示账号与套餐）
- [settings-profiles-1440.png](settings-profiles-1440.png)（1440×900 多目录账号扫描与切换面板）
- [settings-import-1440.png](settings-import-1440.png)（1440×900 从本机 AI 工具扫描与导入模型配置面板）
- [settings-phase2-1024.png](settings-phase2-1024.png)（1024px 下多目录切换确认与本地配置导入面板零溢出）

## 已知边界与未覆盖项

- Windows PowerShell 原子移动与可见控制台监督器已完成逻辑单测，尚未在真实 Windows 主机上实测。
- 真实浏览器 OAuth 跳转登录（`claude auth login --claudeai` / `codex login`）使用受控进程替身与浏览器路由模拟验证，未改动本机现有账号状态。
- `CC-Switch` 与 `Alma` 的真实 SQLite 读取使用 Node 24 内置 `node:sqlite` 构造同结构数据库验证；本机未实际安装 CC-Switch / Alma，未在真实第三方应用数据库上测试。
- 当前 Papertrail 模型直连仅支持 OpenAI 兼容 HTTPS 接口，因此从 `Claude Code`（Anthropic Messages）或 `Gemini` 扫描出的配置仅展示状态与不兼容说明，不会强行导入。
- Antigravity / Gemini CLI 独立助手接入及更复杂的云端配置导入未纳入本阶段。
