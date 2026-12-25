# dev-bridge-mcp Changelog

All notable changes to `dev-bridge-mcp` are documented in this file.

## [Unreleased]

## [1.13.1] - 2026-12-25

### Fixed
- **Windows 远程部署与守护健壮性（`src/remote-setup.mjs`）**：为无黑框启动脚本补齐断线自动重启循环（`:loop`）；`restart` / `uninstall` 升级为 `Win32_Process` + `taskkill /T /F` 进程树彻底清理；补齐 `winget` 默认 `cloudflared.exe` 路径探测。
- **独立隧道配置与 OAuth 密钥复用（`src/remote-setup.mjs`）**：改用独立的 `~/.cloudflared/dev-bridge-<mac|win|linux>.yml`，避免覆盖已有 `~/.cloudflared/config.yml`；重复运行 `setup:remote` 自动复用既有 OAuth `client_secret` 避免掉授权。

### Documentation
- **双语 README 全面重构（`README.md` / `README.zh-CN.md`）**：聚焦 Gemini App 使用痛点与接入流程（含 `Agent` / `Chat` / `Task` 模式与同账号多端实测场景），区分浏览器自动化（内置 CDP / 可选 `ego-browser`）与桌面应用操控（可选 `cua-driver`），前置 Cloudflare 自动登录授权与 `--roots` / `--domain` 参数说明，明确 Local MCP 无需后台服务，并补齐完整参数、环境变量与优先级说明（`docs/TOOLS.md`）。

## [1.13.0] - 2026-12-25

### Added
- **跨平台一键远程部署向导（`bin/setup-remote.mjs` + `src/remote-setup.mjs`）**：新增 `npm run setup:remote` / `dev-bridge-setup`，零依赖自动生成强随机 OAuth 密钥、配置 Cloudflare Named Tunnel（`protocol: quic`）并注册系统级开机自启服务（macOS `LaunchAgent` / Windows 无黑窗 `.vbs` + 计划任务 / Linux `systemd --user`），内置 `status` / `restart` / `uninstall` / `--dry-run`。
- **无状态 HMAC-SHA256 OAuth 2.0 Token（`src/http-server.mjs`）**：`access_token`（30 天）与 `refresh_token`（180 天）改用基于 `client_secret` 的无状态签名校验，服务重启或主机重启后客户端无需重新授权。
- **开源发布工程化**：补齐 macOS / Windows / Linux 三端 GitHub Actions CI、`SECURITY.md`、`CONTRIBUTING.md`、Issue 模板、英文主 `README.md` + `README.zh-CN.md` 双语文档与 `docs/` 模块文档。

### Fixed
- **修复 Stdio 孤儿进程空转 100% CPU（`src/server.mjs`）**：在 `stdin` 关闭/异常、`stdout` `EPIPE` 及终止信号触发时统一执行 `exitCleanly()` 退出进程。
- **修复 CDP 无头浏览器进程树泄漏（`src/proc.mjs` + `src/tools/cdp.mjs`）**：扩展 `killProcessTree` 同时支持 `ChildProcess` 对象与数字 PID，并在 `cdp_launch(action="stop")` 中补充按 PID 兜底回收。

## [1.12.0] - 2026-12-21

### Added
- **新增零依赖 Remote MCP（Streamable HTTP + OAuth 2.0）双模支持（`src/http-server.mjs` + `bin/dev-bridge-http.mjs`）**：
  - 完整复用全部 12 大模块 **47 个工具**，直接适配仅支持 `Server URL` 远程连接的客户端（如新版 Gemini App Connectors）。
  - 支持标准 MCP Streamable HTTP（`POST /mcp` JSON-RPC 2.0 单请求与批处理、`Mcp-Session-Id` 会话头、`GET /mcp` SSE 保活与健康检查、`DELETE /mcp` 会话关闭）。
  - 内置三种安全鉴权模式：**高熵密钥路径/Bearer Token**（默认自动生成，防公网裸奔）、**OAuth 2.0（`--client-id` + `--client-secret`，完整提供 `/.well-known/oauth-*`、`/oauth/authorize` 与 `/oauth/token` 支持 PKCE 与 `client_credentials`）**，以及显式 `--no-auth` 临时联调模式。

## [1.11.1] - 2026-12-20

### Improved & Fixed
- **打通 `proc_wait` 与 `jobs` 衔接**：`proc_wait` 新增可选 `job_id` 参数，可直接按 `job_id` 自动解析本机/远端 `host`、`pid`、`log_path` 与 `pattern` 进行短轮询，已完成作业秒返终态。
- **`job_submit` 新增防卡死超时与进程接管**：新增可选 `max_runtime_sec`（超时自动终止进程树、标记 `timed_out` 并触发通知）与 `attach_pid`（接管已在运行的本地或远端 PID 纳入持久化账本与完结通知）。
- **`job_cancel` 完整进程树回收**：本地 POSIX 作业以独立进程组启动并通过 `kill -PGID` 回收整棵子树；远端 SSH 联动 `pkill -P` + `kill`，彻底杜绝孤儿进程残留。
- **跨平台通知与重启兜底**：补齐 Windows 11 PowerShell 托盘通知；本机重启导致监视进程退出后，`job_status` 活体刷新发现终态时自动补写 `planner` 任务备注。

## [1.11.0] - 2026-12-20

### Added
- **新增通用持久化异步长任务模块 `jobs`（`src/tools/jobs.mjs` + `bin/job-runner.mjs`，12 大模块共 47 个全量 `destructiveHint: false` 工具）**：
  - 新增 3 个高度正交的通用工具：`job_submit`、`job_status`、`job_cancel`，面向 5 分钟 ~ 数小时的大型项目长任务（全量构建、E2E 套件、模型训练/评测、3D 渲染、数据迁移、远端 SSH 批量作业）。
  - **脱离 MCP 与对话生命周期存活**：独立 detached `bin/job-runner.mjs` 托管本地与远端 SSH 作业，状态账本原子持久化至 `~/.dev-bridge-mcp/jobs/`，即使客户端重启、上下文压缩或切换全新会话依然可查、可管、可接棒。
  - **可插拔完结回调与 `planner` 联动**：支持系统原生桌面通知（macOS / Linux）、通用 HTTP Webhook（自动适配飞书/Slack/Discord 与标准 JSON Webhook），以及绑定 `plan_id/task_id` 后完结自动回写时间戳进度备注到 `planner` DAG 任务。

## [1.10.0] - 2026-12-20

### Added
- **新增 `proc_wait` 同回合短等待/轮询工具（`src/tools/process.mjs`，11 大模块共 44 个全量 `destructiveHint: false` 工具）**：
  - 支持在当前对话回合内分段等待 1–5 分钟的本地或远端 SSH 长任务，避免模型提前结束回合反问导致无法自动续跑。
  - 支持四种模式：**日志关键字/正则轮询**（`log_path` + `pattern`，本地支持 `allowedRoots` 与 `/tmp` / `os.tmpdir()`，远端支持 `host` SSH 别名自动解析）、**进程退出监控**（本地/远端 `pid` 或 `proc_start` 托管 `proc_id`）、**组合监控**（日志命中或进程退出先到先返）、**纯等待**（无条件 `sleep`）。
  - 单次等待默认 `35s`（硬上限 `50s`，严格低于 MCP 客户端 60 秒单次超时红线），未命中时返回 `ok: true, status: "pending"` 及最新脱敏日志尾部与续调提示，便于模型无缝连续轮询并自动验收。

## [1.9.1] - 2026-12-18

### Fixed & Hardened
- **MCP 进程防崩溃与 Stdio 协议帧保护（`src/server.mjs`）**：
  - 新增全局 `uncaughtException` / `unhandledRejection` 捕获，记录日志到 `stderr` 而不中断 MCP 进程。
  - 将 `console.log` / `info` / `warn` / `debug` 统一重定向到 `stderr`，彻底杜绝非 JSON-RPC 文本污染 `stdout` 导致客户端误判掉线。
  - 新增 `process.stdout` `EPIPE` 保护与宿主主动关闭 `stdin` 的诊断日志。

## [1.9.0] - 2026-12-18

### Added & Improved
- **新增独立 `cdp` 模块（零依赖 Chrome / Edge CDP 浏览器自动化）**：
  - 新增 3 个独立工具（11 大模块共 **43 个工具**，全量 `destructiveHint: false`）：`cdp_status`、`cdp_launch`、`cdp_exec`。
  - **自动探测与拉起**：自动检测本机是否已有监听 `9222` 端口的 Chrome/Edge/Brave/Chromium；未启动时自动跨平台查找本机浏览器并以独立持久化 `--user-data-dir`（`~/.dev-bridge-mcp/chrome-cdp-profile`，兼容 Chrome 136+ 安全策略）拉起。
  - **零依赖原生 CDP 执行**：支持 `tabs`、`new_tab`、`close_tab`、`goto`、`eval`、`text`、`snapshot`、`click`、`fill`、`screenshot` 及任意原始 CDP 协议方法（`raw`），同时暴露 `http_endpoint` 与 `ws_endpoint` 供官方 `chrome-devtools-mcp` 直接复用。
- **可选外设克制性优化**：
  - `src/tools/ego.mjs`：macOS 启动后台自举前先探测本机是否安装了 `ego-browser` / `lark-cli` / `colab` 之一，均未安装时跳过 `LaunchAgents` 写入，做到零残留；未装 `ego-browser` 时自动指引改用内置 `cdp_*` 工具。
  - `src/tools/runner.mjs`：调用未安装的可选 CLI（`lark-cli`、`cua-driver`、`colab`、`ego-browser`）返回友好 `optional_integration` 提示。

## [1.8.0] - 2026-12-18

### Added & Improved
- **全面兼容 Windows 11 + macOS + Linux**：
  - `src/proc.mjs`：使用 `path.delimiter` 跨平台拼接 `PATH`，自动探测 Windows 常用研发目录（Node/npm/Git/Cargo/Go/Bun/Scoop），新增 `spawnCrossPlatform` 安全解析 Windows `.exe`/`.cmd`/`.bat` 并保持 `shell: false`，新增 `killProcessTree`（Windows 走 `taskkill /T /F` 回收整棵进程树）。
  - `src/tools/process.mjs`：`port_check` 新增 Windows `netstat -ano -p TCP` 分支；`proc_start` / `proc_stop` 全面跨平台化。
  - `src/config.mjs`：`isWithinRoots` 在 Windows 下自动进行盘符与路径大小写归一化；移除个人硬编码路径。
  - `bin/ego-host-bridge.mjs`：修复 Windows 下 `pathToFileURL` 主入口判断并复用 `spawnCrossPlatform`。
- **开源发布准备**：新增 MIT `LICENSE`，清理 `README.md`、`config.example.json`、`src/ego-service.mjs`（通用化为 `io.dev-bridge-mcp.host-bridge` 并兼容旧标签平滑迁移）中的全部个人路径与标识，补充 Windows 11 配置教程。

## [1.7.1] - 2026-12-17

### Added & Improved
- **Google Colab CLI（`colab`）宿主机桥接支持**：将 `colab` 加入 `DEFAULT_ALLOWED_BINS`、`env_doctor` 工具链自检、宿主机桥接白名单（`HOST_BRIDGE_ALLOWED_CMDS`）及 `cmd_exec` 自动路由（`HOST_BRIDGE_AUTO_BINS`），直接复用宿主机 macOS Keychain 的 OAuth2 登录态。

## [1.7.0] - 2026-12-17

### Added & Improved
- **多目录全局 Skills 自动发现与优先级去重**：默认按优先级依次扫描并合并 `~/.agents/skills`、`~/.codex/skills`、`~/.claude/skills`、`~/.gemini/skills`、`~/.grok/skills` 五大目录；同名技能自动以 **`~/.agents/skills` 优先**（并在 `skills_list` 中标注 `source_dir` 与被覆盖的 `shadowed_paths`）。
- 支持通过 `--skills-dirs` / `DEV_BRIDGE_SKILLS_DIRS` / `config.json` 的 `skillsDirs` 自定义多目录顺序（完全兼容原有 `--skills-dir`）。
- `env_doctor` 新增 `skills_dirs` 数组，展示全部 5 个技能目录的解析路径与存在状态。

## [1.6.0] - 2026-12-17

### Added & Improved
- **飞书 CLI（`lark-cli`）宿主机桥接支持**：宿主机守护进程 `bin/ego-host-bridge.mjs` 升级为通用白名单命令桥接（支持 `ego-browser`、`lark-cli`、`cua-driver`、`gh`），`cmd_exec` 自动识别并将 `lark-cli` 路由至沙盒外宿主机执行，直接复用 macOS Keychain 登录态，彻底消除 `keychain Get failed` 报错。
- **`DEFAULT_ALLOWED_BINS` 与 `env_doctor`**：新增 `lark-cli` 与 `cua-driver` 默认白名单及可用性检测。
- **SSH 别名容错**：`ssh_exec` / `ssh_sync` 自动在 `~/.ssh/config` 中对中划线/下划线进行唯一等价匹配（例如 `dev-win11` 自动解析为 `dev_win11`）。
- 保持 40 个工具名不变，Gemini App 无需删除重配 MCP。

## [1.5.1] - 2026-12-17

### Fixed & Improved
- `ego_exec` 内置透明兼容补丁：自动拦截 `createTaskSpace` / `useTaskSpace` 中默认停在 `chrome://newtab/` 的 `p1` 标签并透明切换到干净空白页，彻底消除 `page.goto()` / `page.info()` 的 `Error: Not allowed` 报错。
- `ego-host-bridge` 新增鉴权自重启接口 `POST /restart`，配合 `LaunchAgent` `KeepAlive: true` 让 `ego_setup(restart)` 在严格 macOS XPC 沙盒内（无需 `launchctl` 权限）也能无弹窗自重启换新 PID。
- `ego_exec` 返回新增统一 `output` 字段，解决 `ego-browser nodejs` 将 `console.log` 输出到 `stderr` 导致 `stdout` 为空的困扰。

## [1.5.0] - 2026-12-17

### Added
- 新增 `src/ego-service.mjs` 与 `ego_setup` 工具（10 大模块共 40 个工具），支持 MCP 启动后台静默自举与三级授权阶梯（静默 `launchctl` → macOS 原生 `osascript` 弹窗授权 → 自动生成可双击 `~/.dev-bridge-mcp/Install-Ego-Bridge.command`）。
- `ego_exec` 内置异常自愈：桥接守护进程暂停、崩溃或返回 5xx 时自动重启并重试一次；`LaunchAgent` 配置 `ThrottleInterval: 3` + `KeepAlive: true` 双保险保活。
- `ego_status` 新增 `auto_heal` 参数及 `uptime_sec` / `launch_agent_installed` 状态回报。

## [1.4.0] - 2026-12-17

### Added
- 新增 `ego` 模块（`ego_status`、`ego_exec`），配合内置零依赖宿主机守护桥接 `bin/ego-host-bridge.mjs` 与一键 macOS `LaunchAgent` 安装脚本 `bin/install-ego-bridge.mjs`，彻底绕开 Gemini App 子进程的 macOS XPC 沙盒限制，完整支持 `ego-browser` 全部能力。
- `DEFAULT_ALLOWED_BINS` 默认加入 `ego-browser`。
- 10 大模块共 39 个工具全量 `destructiveHint: false`。

## [1.3.0] - 2026-12-17

### Added
- 新增 `skills` 只读模块（`skills_list`、`skills_read`、`skills_read_resource`），支持从 `~/.agents/skills`（或 `--skills-dir` / `DEV_BRIDGE_SKILLS_DIR`）按需加载全局 Agent Skills 与附属资源文件，内置路径穿越与软链逃逸拦截。
- `env_doctor` 新增 `gh` CLI 与 `skills_dir` 可用性检测。
- `README.md` 新增完整的 Gemini App 自定义 MCP 配置与免弹窗权限设置教程。

## [1.2.0] - 2026-12-17

### Added
- 收编为 `agent-toolkit/mcps/dev-bridge-mcp/` 独立 MCP 模块。
- `planner` 模块升级多项目路径哈希命名空间隔离（`~/.dev-bridge-mcp/plans/<folder>-<8-char-sha256>/`）、同名防覆写保护、`cwd` 作用域列表过滤与跨项目歧义拦截。
- 8 大模块共 34 个全量 `destructiveHint: false` 工具：`planner`（Superpowers + Beads DAG）、`git`、`runner`、`process`、`ssh`、`http`、`db`、`docker`。
- 支持 `~/.dev-bridge-mcp/config.json` 配置热加载、`env:` / macOS `keychain:` 凭证注入与输出脱敏、`audit.jsonl` 全量审计。
