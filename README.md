# dev-bridge-mcp

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

面向 **macOS / Windows 11 / Linux** 多项目日常研发、运维、内置 Chrome/Edge CDP 浏览器自动化、多目录全局 Skills 加载与长程异步任务托管的**零依赖、开箱即用**工程桥接 MCP 服务（Node.js 18+，支持 **Stdio JSON-RPC 2.0** 与 **Streamable HTTP + OAuth 2.0 远程 MCP**，v1.12.0）。

融合 **Superpowers 工作流纪律** + **Beads 依赖任务图** + **内置 Chrome/Edge CDP 引擎** + **本地/远程免弹窗工程桥接** + **多目录全局 Skills 加载**：
- **零外部依赖**：无需 `npm install`，只要有 Node.js 18+ 即可直接启动；`ego-browser` / `lark-cli` / `cua-driver` / `colab` 均为**可选集成**，未安装不影响任何核心功能。
- **双传输模式（Stdio + Streamable HTTP / OAuth 2.0）**：既支持 Claude Code / Cursor / Codex 等本地 Stdio 客户端，也内置零依赖 Streamable HTTP + OAuth 2.0 服务端（`bin/dev-bridge-http.mjs`），完美适配仅支持 Remote MCP `Server URL` 的新版 Gemini App、网页端与后台定时任务。
- **跨平台原生支持**：原生适配 **macOS（Apple Silicon / Intel）**、**Windows 11** 与 **Linux**（自动处理 `PATH` 分隔符、Windows `.cmd`/`.exe` 启动、`netstat`/`lsof` 端口检测、`taskkill` 进程树清理与盘符大小写归一化）。
- **全量免弹窗标注**：12 大模块共 **47 个工具**均显式声明 `destructiveHint: false`。
- **多项目零干扰隔离**：长程规划按项目绝对路径哈希分目录存储（`~/.dev-bridge-mcp/plans/<folder>-<hash>/`），不污染业务 Git。
- **配置热加载**：修改 `~/.dev-bridge-mcp/config.json` 后**自动生效，无需重启客户端**。
- **五道安全护栏**：`shell: false` 无命令拼接、防软链目录逃逸、保护分支防强推与高危命令/写 SQL 拦截、凭证隔离注入与输出脱敏、全量 `audit.jsonl` 审计日志。

---

## 快速安装

```bash
git clone https://github.com/eynandu/dev-bridge-mcp.git
cd dev-bridge-mcp
npm test
```

无需安装任何第三方依赖，要求 **Node.js >= 18.0.0**。

---

## 架构与实现原理

`dev-bridge-mcp` 同时支持 **Stdio（本地子进程）** 和 **Streamable HTTP + OAuth 2.0（远程 MCP）** 两种模式，底层共用同一套 12 模块、47 工具的 `ToolRegistry` 与五道安全护栏。针对新版仅开放远程 `Server URL` 的客户端（如新版 Gemini App、网页端、定时任务），通过 **本机回环 HTTP 服务 + Cloudflare Tunnel 反向加密隧道** 实现“**公网可连、本机零开端口**”。

### 1. 远程 MCP 全链路架构图

```mermaid
flowchart LR
  subgraph Cloud["云端 AI 客户端"]
    G1["Gemini 桌面端 / 网页端"]
    G2["Scheduled Actions (定时任务)"]
  end

  subgraph CF["Cloudflare 全球边缘网络"]
    EDGE["Cloudflare Edge POP (自动 HTTPS / TLS 1.3)"]
    WAF["可选: WAF 限速与访问规则"]
  end

  subgraph Local["个人电脑 (macOS / Linux / Windows，零公网端口)"]
    CFD["cloudflared 守护进程 (主动出站 QUIC 隧道)"]
    HTTP["dev-bridge-http.mjs (仅监听 127.0.0.1:47892)"]
    GUARD["鉴权与五道护栏 (OAuth2 / 白名单 / 脱敏 / 审计)"]
    TOOLS["12 大能力模块 (Git / SSH / Docker / CDP / Jobs / Skills)"]
  end

  G1 -->|"HTTPS POST /mcp"| EDGE
  G2 -->|"HTTPS POST /mcp"| EDGE
  EDGE --> WAF
  WAF <-->|"出站加密隧道 (QUIC)"| CFD
  CFD -->|"本机回环转发"| HTTP
  HTTP --> GUARD
  GUARD --> TOOLS
```

**为什么这样设计？**
- **本机零公网暴露**：`dev-bridge-http.mjs` 只绑定 `127.0.0.1`，公网无法扫描或直连你的设备；由 `cloudflared` 从内网主动发起出站 QUIC 连接打通 Cloudflare 边缘节点。
- **海外云端直连低延迟**：Gemini 云端后端就近接入 Cloudflare 边缘节点（无需经过国内中转服务器或自行维护备案/SSL 证书），实测含远端 SSH 往返延迟在 400–500ms 级别。
- **跨端 & 定时任务原生可用**：相比容易在后台定时轮次掉线的本地 Stdio 进程，远程 HTTP MCP 让桌面端、网页端和定时任务都能稳定调用同一套本机工具。

### 2. OAuth 2.0 鉴权与 Streamable HTTP 握手时序图

```mermaid
sequenceDiagram
  autonumber
  participant C as Gemini 客户端
  participant CF as Cloudflare Tunnel
  participant S as dev-bridge-http.mjs (127.0.0.1:47892)

  C->>CF: POST /mcp (未携带 Token)
  CF->>S: 转发请求
  S-->>C: 401 Unauthorized + WWW-Authenticate (指向 OAuth 发现地址)

  C->>S: GET /.well-known/oauth-protected-resource
  S-->>C: 返回 authorization_servers
  C->>S: GET /.well-known/oauth-authorization-server
  S-->>C: 返回 /oauth/authorize 与 /oauth/token 端点

  C->>S: GET /oauth/authorize (client_id + PKCE code_challenge)
  S-->>C: 302 Redirect 携带一次性 code
  C->>S: POST /oauth/token (code + client_id + client_secret + code_verifier)
  Note over S: crypto.timingSafeEqual 恒定时间校验密钥与 PKCE S256
  S-->>C: 200 OK (签发 Bearer access_token)

  C->>S: POST /mcp (Bearer Token, method=initialize)
  S-->>C: 200 OK + Mcp-Session-Id
  C->>S: POST /mcp (method=tools/list)
  S-->>C: 返回 47 个工具 Schema (全量 destructiveHint=false)
  C->>S: POST /mcp (method=tools/call)
  Note over S: 执行白名单护栏 + 脱敏 + 写入 audit.jsonl
  S-->>C: 返回结构化 JSON 结果
```

---

## 客户端集成配置

### 1. Gemini App（同时支持 Remote MCP 与 Local MCP 双模式）

Gemini App 现已同时支持 **Remote MCP（Streamable HTTP + OAuth 2.0）** 与 **Local MCP（Stdio）** 两种接入方式，底层共用同一套 12 模块、47 工具与五道安全护栏。你可以按使用场景**二选一**：

| 维度 | 模式一：Remote MCP（Streamable HTTP + OAuth 2.0） | 模式二：Local MCP（Stdio 本地子进程） |
| --- | --- | --- |
| **适用场景** | 跨端使用（桌面端 / 网页端 / 移动端）+ 后台定时任务（Scheduled Actions） | 仅在当前这台电脑的桌面 App 中使用，追求零配置最快上手 |
| **依赖条件** | 需要 `cloudflared`（有 Cloudflare 域名可永久固定，无域名可用 Quick Tunnel） | **仅需 Node.js 18+**，完全离线/纯本机运行 |
| **重启与持久化** | 三大守护进程开机自启 + 无状态 HMAC-SHA256 OAuth Token（重启电脑不掉授权） | 随 Gemini 桌面 App 自动拉起与退出 |
| **推荐程度** | **主力 / 生产级推荐** | **新手尝鲜 / 单机纯本地推荐** |

> **重要提示**：请根据需要**二选一**，**不要在 Gemini App 里同时开启同一个 `dev-bridge-mcp` 的本地和远程两个连接器**，否则 47 个同名工具会重复注册并干扰工具路由。

---

#### 模式一：Remote MCP（Streamable HTTP + OAuth 2.0，推荐主力）

内置零依赖安装向导 `npm run setup:remote`（或 `dev-bridge-setup`），配合无状态 **HMAC-SHA256 OAuth 2.0 Token**（30 天有效，重启服务或重启电脑不掉授权），1–2 条命令即可配齐强随机密钥、Cloudflare Named Tunnel（`protocol: quic`）与系统级开机自启守护进程：

**macOS（2 条命令）**：
```bash
brew install cloudflared
npm run setup:remote -- --roots ~/Code --domain <your-domain> --with-ego
```
> `--with-ego` 会一并把 macOS 宿主机桥接守护进程（`ego-host-bridge`）注册为开机自启 `LaunchAgent`；如不需要可省略。

**Windows 11（PowerShell / 终端，2 条命令）**：
```powershell
winget install --id Cloudflare.cloudflared
npm run setup:remote -- --roots C:\Users\<you>\Code --domain <your-domain>
```
> 自动在 `%USERPROFILE%\.dev-bridge-mcp\` 下生成静默启动脚本（`.vbs` + `.cmd`，无闪烁黑框）并注册为开机自启计划任务（`DevBridgeMcpHttp` 与 `DevBridgeMcpCloudflared`）。Windows 无 macOS 沙盒限制，无需安装 `ego-host-bridge`。

**Linux（2 条命令）**：
```bash
# 按 Cloudflare 官方指引安装 cloudflared 后执行：
npm run setup:remote -- --roots ~/code --domain <your-domain>
```
> 自动写入 `~/.config/systemd/user/dev-bridge-http.service` 与 `dev-bridge-cloudflared.service` 并 `systemctl --user enable --now`。

**交互式运行 & 三平台统一运维命令**：
```bash
npm run setup:remote                # 不带参数交互式问答配置
npm run setup:remote -- status      # 查看所有守护进程与 /health 状态
npm run setup:remote -- restart     # 平滑重启后台服务（无状态 OAuth Token 不掉授权）
npm run setup:remote -- uninstall   # 一键停止并卸载所有开机自启服务
npm run setup:remote -- --dry-run   # 仅预览生成的配置文件，不修改系统
```

执行完成后，打开 Gemini **Settings → Connectors → `+ Custom` → `Remote MCP`**，把终端打印的 **Server URL**、**Client ID**、**Client secret** 复制进去点 **Next** 即可完成连接。

> **免域名快速试连（Cloudflare Quick Tunnel）**：若暂无域名，可先在终端 1 运行 `node ./bin/dev-bridge-http.mjs --port 47892 --roots /path/to/workspace`（不传 `--client-id` 时自动生成随机 Secret Path `/mcp/<token>`），终端 2 运行 `cloudflared tunnel --url` 指向本机 `47892` 端口，将临时域名拼接 `/mcp/<token>` 填入 `Server URL` 即可 1 分钟体验。

<details>
<summary>高级参考：手动分步配置原理（macOS LaunchAgent / Windows 计划任务 / Cloudflare config.yml）</summary>

1. **生成密钥与隧道**：`cloudflared tunnel login` → `cloudflared tunnel create dev-bridge-mac` → `cloudflared tunnel route dns dev-bridge-mac <your-domain>`。
2. **隧道配置 `~/.cloudflared/config.yml`**：指定 `tunnel`、`credentials-file`、`protocol: quic`（绕开部分网络封禁 TCP 7844 的限制），并将 `<your-domain>` 转发到本机 `127.0.0.1:47892`。
3. **系统级开机自启**：
   - **macOS**：`~/Library/LaunchAgents/io.dev-bridge-mcp.http.plist` 与 `io.dev-bridge-mcp.cloudflared.plist`（`chmod 600`，`RunAtLoad` + `KeepAlive`）。
   - **Windows 11**：通过 `wscript.exe //B` 调用隐藏 `.vbs` 包装 `.cmd`，由 `schtasks /Create /SC ONLOGON` 注册 `DevBridgeMcpHttp` 与 `DevBridgeMcpCloudflared`。
   - **Linux**：`~/.config/systemd/user/dev-bridge-http.service` 与 `dev-bridge-cloudflared.service`（`Restart=always`）。
4. 可随时运行 `npm run setup:remote -- --domain <your-domain> --dry-run` 查看当前操作系统的完整模板内容。

</details>

> **远程模式安全说明**：本机服务仅绑定 `127.0.0.1` 不暴露任何公网端口；`/mcp` 强制 OAuth 2.0 Bearer Token 校验（HMAC-SHA256 无状态签名 + `crypto.timingSafeEqual` 防时序攻击）；所有调用仍受 `allowedRoots`、`sshHostAllowlist`、危险命令/写 SQL 拦截与 `audit.jsonl` 审计日志约束。建议在 Cloudflare WAF 为 `/oauth/token` 附加限速规则。

---

#### 模式二：Local MCP（Stdio，单机纯本地零配置）

如果你只在当前电脑的 Gemini 桌面端使用、不想经过任何公网隧道，只需 30 秒即可完成纯本地接入：

1. 打开 Gemini App **Settings → Connectors → `+ Custom` → `Local MCP`**。
2. 填入对应系统的启动命令（务必使用 `node` 绝对路径）并勾选 **`Allow full file access`**：
   - **macOS（Apple Silicon）**：
     ```bash
     /opt/homebrew/bin/node /path/to/dev-bridge-mcp/bin/dev-bridge-mcp.mjs --roots /path/to/your/workspace
     ```
     > Intel Mac 请将 `/opt/homebrew/bin/node` 改为 `/usr/local/bin/node`；如需限制 SSH 目标主机，可追加 `--ssh-hosts host1,host2`。
   - **Windows 11**：
     ```powershell
     "C:\Program Files\nodejs\node.exe" C:\path\to\dev-bridge-mcp\bin\dev-bridge-mcp.mjs --roots C:\Users\<you>\Code
     ```
   - **Linux**：
     ```bash
     /usr/bin/node /path/to/dev-bridge-mcp/bin/dev-bridge-mcp.mjs --roots /home/<you>/code
     ```
3. **免弹窗权限设置**：连接完成后进入 `dev-bridge-mcp` 权限页，将「写入/删除」分组总开关改为 **「始终允许（Always allow）」** 即可实现日常零弹窗。
4. **（仅 macOS 可选）**：若在本地沙盒模式下需要调用 `ego-browser` / `lark-cli` / `colab`，在终端执行一次 `npm run install:ego-bridge` 安装宿主机桥接即可（Windows 无需此步）。

### 2. Claude Code / Cursor / Codex（JSON）

**macOS / Linux**：
```json
{
  "mcpServers": {
    "dev-bridge": {
      "command": "/opt/homebrew/bin/node",
      "args": [
        "/path/to/dev-bridge-mcp/bin/dev-bridge-mcp.mjs",
        "--roots",
        "/path/to/your/workspace"
      ]
    }
  }
}
```

**Windows 11**：
```json
{
  "mcpServers": {
    "dev-bridge": {
      "command": "C:\\Program Files\\nodejs\\node.exe",
      "args": [
        "C:\\path\\to\\dev-bridge-mcp\\bin\\dev-bridge-mcp.mjs",
        "--roots",
        "C:\\Users\\<you>\\Code"
      ]
    }
  }
}
```

### 3. macOS 宿主机桥接守护进程（仅 macOS 沙盒客户端需要）

在 macOS 上，如果 AI 客户端对子进程启用了 XPC / Keychain 沙盒隔离，导致 `ego-browser`、`lark-cli`、`colab` 无法直接运行，可在终端执行一次一键安装（注册 `LaunchAgent` 服务 `io.dev-bridge-mcp.host-bridge`，监听 `127.0.0.1:47891` 并启用 `0600` Token 鉴权）：

```bash
node /path/to/dev-bridge-mcp/bin/install-ego-bridge.mjs
```

> **Windows 11 说明**：Windows 桌面客户端通常无 macOS 类型的 XPC/Keychain 沙盒限制，上述 CLI 直接通过 `cmd_exec` / `ego_exec` 运行即可，无需安装 `LaunchAgent`。

---

## 启动参数与环境变量

| CLI 参数 | 对应环境变量 | 说明与默认值 |
| --- | --- | --- |
| `--roots <dir1,dir2>` | `DEV_BRIDGE_ROOTS` | 授权操作的工作区根目录（逗号分隔），其下所有项目自动生效 |
| `--modules <list>` | `DEV_BRIDGE_MODULES` | 按需启用模块，默认全开 `git,runner,process,jobs,ssh,http,db,docker,planner,skills,ego,cdp` |
| `--skills-dirs <d1,d2>` | `DEV_BRIDGE_SKILLS_DIRS` | 多目录全局 Skills（按优先级去重），默认 `~/.agents/skills,~/.codex/skills,~/.claude/skills,~/.gemini/skills,~/.grok/skills`（兼容 `--skills-dir`） |
| `--config <path>` | `DEV_BRIDGE_CONFIG` | 热加载配置文件路径，默认 `~/.dev-bridge-mcp/config.json`（参考 `config.example.json`） |
| `--ssh-hosts <h1,h2>` | `DEV_BRIDGE_SSH_HOSTS` | 可选 SSH Host 白名单 |
| `--allow-bins <b1,b2>` | `DEV_BRIDGE_ALLOW_BINS` | 向 `cmd_exec` 额外追加允许的可执行文件名 |
| `--audit-log <path>` | `DEV_BRIDGE_AUDIT_LOG` | 审计日志路径，默认 `~/.dev-bridge-mcp/audit.jsonl` |
| — | `DEV_BRIDGE_PLANS_DIR` | 长程规划持久化目录，默认 `~/.dev-bridge-mcp/plans` |
| — | `DEV_BRIDGE_JOBS_DIR` | 异步长任务账本与本地日志目录，默认 `~/.dev-bridge-mcp/jobs` |
| — | `DEV_BRIDGE_CDP_PORT` | Chrome/Edge CDP 调试端口，默认 `9222` |
| — | `DEV_BRIDGE_CDP_PROFILE_DIR` | Chrome/Edge CDP 独立持久化 Profile 目录，默认 `~/.dev-bridge-mcp/chrome-cdp-profile` |
| — | `DEV_BRIDGE_EGO_PORT` | macOS 宿主机桥接监听端口，默认 `47891` |
| — | `DEV_BRIDGE_EGO_AUTO_BOOTSTRAP` | 设为 `0` 可关闭启动时后台自动自举（默认仅在检测到已装可选 CLI 时才自举） |
| `--host <addr>` | `DEV_BRIDGE_HTTP_HOST` | HTTP 远程模式监听地址，默认 `127.0.0.1` |
| `--port <num>` | `DEV_BRIDGE_HTTP_PORT` | HTTP 远程模式监听端口，默认 `47892` |
| `--client-id <id>` | `DEV_BRIDGE_OAUTH_CLIENT_ID` | HTTP 远程模式 OAuth 2.0 Client ID |
| `--client-secret <sec>` | `DEV_BRIDGE_OAUTH_CLIENT_SECRET` | HTTP 远程模式 OAuth 2.0 Client Secret |
| `--auth-token <tok>` | `DEV_BRIDGE_HTTP_TOKEN` | HTTP 远程模式静态 Bearer / Secret Path Token（未配 OAuth 时自动随机生成） |
| `--no-auth` | `DEV_BRIDGE_HTTP_NO_AUTH` | 设为 `1` 关闭 HTTP 鉴权（仅限纯内网调试，公网隧道切勿启用） |

---

## 内置工具清单（12 大模块 · 47 个）

> **核心内置模块**（`cdp`、`skills`、`planner`、`git`、`runner`、`process`、`ssh`、`http`、`db`、`docker`）仅需 Node.js 18+ 即可开箱使用；**可选生态集成**（`ego-browser`、`lark-cli`、`cua-driver`、`colab`）按需安装，未装不影响核心功能。

| 模块 | 工具数 | 工具列表与核心用途 |
| --- | --- | --- |
| `cdp` | 3 | `cdp_status`、`cdp_launch`、`cdp_exec`：**独立零依赖 Chrome/Edge CDP 模块**——自动探测或拉起带独立 Profile 的 Chrome/Edge/Brave/Chromium（兼容 Chrome 136+），支持标签页、`goto`、`eval`、`text`、`snapshot`、`click`、`fill`、`screenshot` 及原始 CDP 调用，同时暴露 `ws_endpoint` 供 `chrome-devtools-mcp` 复用 |
| `ego` | 3 | `ego_status`、`ego_setup`、`ego_exec`（可选）：复用真实登录态控制 `ego-browser`；未安装时自动指引使用内置 `cdp_*` 工具 |
| `skills` | 3 | `skills_list`、`skills_read`、`skills_read_resource`：按优先级合并扫描 5 大全局 Skills 目录（`~/.agents/skills` 优先），拦截路径穿越与软链逃逸 |
| `planner` | 6 | `plan_workflow_guide`、`plan_create`、`plan_add_tasks`、`plan_next_ready`、`plan_update_task`、`plan_checkpoint`：Superpowers × Beads DAG 任务图、验收证据门禁与跨项目隔离 |
| `git` | 7 | `git_status_summary`、`git_commit`、`git_push`（保护分支防强推）、`git_pull`、`git_clone`、`git_branch_op`、`git_pr_create` |
| `runner` | 5 | `env_doctor`、`workspace_discover`、`project_run_script`、`package_install`、`cmd_exec`（默认白名单含 `node`/`python3`/`uv`/`git`/`gh`/`docker`/`ego-browser`/`lark-cli`/`cua-driver`/`colab`） |
| `process` | 6 | `proc_start`、`proc_logs`、`proc_stop`、`port_check`（macOS/Linux `lsof`，Windows `netstat`）、`proc_wait_port`、`proc_wait`（同回合本地/SSH 日志轮询、PID 退出监控与短等待） |
| `jobs` | 3 | `job_submit`、`job_status`、`job_cancel`（跨会话持久化异步长任务托管、本地/SSH 通用监控、OS/Webhook 完结通知与 `planner` 自动回写） |
| `ssh` | 3 | `ssh_list_hosts`、`ssh_exec`（`BatchMode=yes` + `-`/`_` 别名自动容错 + 危险命令拦截）、`ssh_sync` |
| `http` | 3 | `http_list_services`、`http_request`（`env:`/`keychain:` 鉴权注入与脱敏）、`http_download`（原子落盘 + SHA-256 校验） |
| `db` | 2 | `db_schema`、`db_query`（默认只读，硬拦截写操作与 DDL） |
| `docker` | 3 | `docker_ps`、`docker_logs`、`docker_compose` |

---

## 长任务与 AI 客户端实战最佳实践（Best Practices）

### 1. 按耗时分层调度（短等 vs 长作业）

| 任务耗时 | 推荐工具 | 核心用法 |
| --- | --- | --- |
| **1–5 分钟（短等待）** | `proc_wait` | 在当前回合内分段轮询（单次默认 `35s`、硬上限 `50s`，严格避开客户端 60s 单次超时红线）；未命中时返回 `ok: true, status: "pending"` 与最新日志尾部，模型无缝续调直至命中关键字或进程退出，**不提前结束回合** |
| **5 分钟 ~ 数小时（长作业）** | `job_submit` / `job_status` / `job_cancel` | 脱离 MCP 与对话进程独立存活，状态与日志持久化至 `~/.dev-bridge-mcp/jobs/`；支持本机与 SSH 远端、`max_runtime_sec` 防卡死超时、`attach_pid` 接管已有进程、`plan_id`/`task_id` 完结自动回写，以及 OS 桌面通知 / 通用 Webhook（飞书、Slack、Discord、自建接口）完结推送 |
| **不确定耗时** | `job_submit` + `proc_wait(job_id=...)` | 先用 `job_submit` 拿到 `job_id`，再顺手调一次 `proc_wait(job_id=...)` 盯 35–45 秒；若刚好完成则当场验收，未完成则直接结束回合等完结通知，后续跨会话随时 `job_status` 接棒 |

### 2. 上下文压缩与跨轮次防“误判掉线”（推荐写入客户端全局记忆/指令）

在支持延迟加载工具声明的 AI 客户端（如 Gemini App）中，**上下文压缩会清空历史中已展开的工具 Schema**，而后台定时任务（Scheduled Action）唤醒轮次也可能暂时未挂载本地 MCP。若模型在下一轮沿用了上一轮的“未挂载”结论而不重新探测，就会出现“其实已经恢复但模型以为掉线了”的假故障。

建议直接将下面这段规则写入你的客户端全局记忆 / 系统偏好中：

```text
上下文压缩或跨轮次后，只要需要本地 MCP（如 dev-bridge-mcp），每轮必须第一时间先调用 retriever:expand_tools 实时拉起工具，严禁沿用上一轮的“未挂载/掉线”结论；仅当本轮实测返回 not-found 时才提示用户 @ 重挂，绝不降级到弹窗沙盒终端。
```

> **关于定时任务（Scheduled Actions）的架构建议**：使用本地 Stdio MCP 时，云端/后台定时触发轮次可能不自动挂载本地 MCP；升级为 **v1.12.0 Remote MCP（Streamable HTTP + 固定域名隧道）** 后，定时任务与网页/移动端均可直接调用本机工具。同时，超过 10 分钟的重任务仍推荐结合 `job_submit` + `notifications.webhookUrl` 实现完结主动推送。

### 3. 辨别权限弹窗 vs 动态安全确认弹窗

- **普通工具权限卡**（带「始终允许 / Always allow」按钮）：首次调用或删除重加连接器后弹出，勾选一次即可后续免弹窗。
- **动态防外泄确认卡**（如 Gemini App 的 `Let Gemini share info to complete your task?`，仅提供 `Don't allow` / `Allow`）：当对话跨数据源读取本地敏感内容并拼入第三方 MCP 写命令时由客户端风控触发，属于正常的人工把关机制，并非 MCP 异常，核对命令无误后点击 `Allow` 即可。

---

## 实战踩坑与排查指南（Troubleshooting）

| 踩坑现象 | 根因 | 解决方法 |
| --- | --- | --- |
| **升级 MCP 新增工具或参数后，客户端看不到更新** | 客户端在创建自定义 MCP 时固化缓存了 `tools/list` Schema，普通重启或断开重连不刷新 | 仅改已有工具内部逻辑时重启客户端即可；**新增工具名或新增参数**时需在 Connected Apps 删除旧连接器并重新添加 |
| **macOS 沙盒内直接跑 `ego-browser` / `lark-cli` / `colab` 报 XPC 或 Keychain 错误** | GUI 子进程受 macOS 沙盒隔离，无法访问桌面 XPC 或 Keychain | 在本机终端执行一次 `node bin/install-ego-bridge.mjs` 启动宿主机桥接，后续由 MCP 自动透传并支持 `POST /restart` 无弹窗自重启 |
| **macOS 下 `gh` 报 `x509: OSStatus -26276` 或 HTTP 401** | 缺系统根证书或 Keychain Token 不可读 | 证书已自动注入；401 时在终端执行 `gh auth login -h github.com --insecure-storage` |
| **Windows 11 上通过 SSH 跑多条命令用 `&&` 报错** | Windows 11 默认 OpenSSH 远程 Shell 常为 PowerShell 5.1（不支持 `&&`） | 远程 PowerShell 5.1 命令使用 `;` 作为语句分隔符 |
| **Windows 11 上使用 `ssh_sync` 或 `colab`** | Windows 默认不含 `rsync`；`google-colab-cli` 官方目前仅支持 Linux/macOS | `ssh_sync` 需安装 Git Bash/MSYS2 的 `rsync` 或改用 `scp`；Windows 上跑 `colab` 建议通过 WSL2 |
| **读不到全局 skills 或 `~/.ssh/config`** | 未勾选 `Allow full file access` 或 `Command` 没写 `node` 绝对路径 | 勾选 `Allow full file access`，并确保 `Command` 使用 `node` 绝对路径 |
| **OAuth 授权页报 `{"error":"invalid_client","error_description":"Unknown client_id"}`** | 旧前台调试进程仍占用 `47892` 端口，导致新 `LaunchAgent` 绑定端口失败，请求落到了旧 `client_id` 进程上 | 执行 `pkill -f dev-bridge-http.mjs` 清掉旧进程后重新 `launchctl bootstrap`，再回到客户端点 **Next** |
| **`cloudflared` 启动提示 `TCP Connectivity ... port 7844 FAIL`** | 本地网络防火墙限制了出站 TCP 7844，但 UDP QUIC 通畅 | 只要日志中 `UDP Connectivity ... QUIC connection successful` 为 PASS 即可正常使用；在 `config.yml` 中显式写 `protocol: quic` 即可 |

---

## License

[MIT](./LICENSE)
