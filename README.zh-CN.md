# dev-bridge-mcp

[![CI](https://github.com/eynandu/dev-bridge-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/eynandu/dev-bridge-mcp/actions/workflows/ci.yml)
[![Follow @eynandu on X](./docs/assets/follow-x.svg)](https://x.com/eynandu)

[English](./README.md) | **简体中文**

专为 **Gemini App** 打造的零外部依赖、跨平台（macOS / Windows 11 / Linux）本地工程与运维 MCP 服务器（v1.13.0）。同时支持 **Cloud MCP**（Streamable HTTP + 无状态 OAuth 2.0）与 **Local MCP**（Stdio），内置 **12 大模块 / 47 个工具**（Git、SSH、Docker、只读 SQL、Chrome/Edge CDP 与 `ego-browser`/ego-lite 浏览器自动化、`cua-driver` 桌面应用控制、多目录跨项目访问、全局 Skills、DAG 规划与后台任务状态轮询），全量声明 `destructiveHint: false`。

---

## 为什么需要 dev-bridge-mcp？（专为补齐 Gemini App 工程短板）

Gemini App 桌面端自带的本地环境出于安全沙箱设计，在实际工程与运维中存在七个高频痛点：

| Gemini App 原生局限 | 接入 `dev-bridge-mcp` 后实现的效果 |
| --- | --- |
| **默认阻断网络与回环访问**（执行 `git push`、`ssh`、`docker`、`curl`、装包频繁弹授权框） | 在宿主机直接运行白名单开发命令，完整支持网络与本机端口，日常免重复弹窗 |
| **隔离的沙箱 `$HOME`**（读不到本机 `~/.ssh/config`、SSH 密钥、Git/`gh` 登录态与全局 Skills） | 原生复用本机 SSH 密钥、Git/GitHub CLI 凭证、本地数据库以及 `~/.agents` / `.claude` / `.codex` 技能库 |
| **原生文件夹连接按单目录隔离** | **支持跨项目目录互通**：`--roots` 对其下所有二级及子目录递归生效——只需指定存放多个项目的公共父目录（如 `~/Code`），在 `project-a` 中就能直接访问 `project-b` 的代码与数据，同时严格拦截根目录外路径 |
| **浏览器操作依赖截屏式 Computer Use，速度慢且难复用登录态** | 支持内置 Chrome/Edge **CDP** 与可选 **ego-browser（ego-lite）**，通过协议/DOM 层直连浏览器并复用登录态，效率和稳定性远高于自带 Computer Use |
| **原生桌面操控仅限第三方软件，不能操作系统自带应用且效率偏低** | 原生放行 **`cua-driver`**，可直接操控本机已安装的第三方应用及**系统自带软件**，弥补原生 App 的操控短板，执行效率明显高于界面自带 Computer Use |
| **耗时命令在单轮对话中容易超时** | 提供后台进程与异步任务轮询工具（`proc_wait`、`job_submit`、`job_status`），把耗时命令丢进后台运行并按需查日志与退出码 |
| **Local MCP 仅限当前桌面端使用** | **Cloud MCP** 模式在宿主机**开机联网**状态下通过 Cloudflare Tunnel + 无状态 OAuth 2.0 贯通桌面端、网页端、移动端与定时任务（关机/休眠期间不可达，重启电脑后自动恢复且免重授权） |

全部 47 个工具均内置五道安全护栏（`shell: false`、工作区防软链逃逸、保护分支/危险命令/写 SQL 拦截、凭证脱敏、`audit.jsonl` 审计，详见 [`SECURITY.md`](./SECURITY.md)）。

## 核心特性

- **零外部依赖**：仅需 Node.js >= 18，无需 `npm install`，克隆即可运行与测试。
- **专为 Gemini App 双模式优化**：支持 **Cloud MCP**（桌面端、网页端、移动端、定时任务）与 **Local MCP**（纯本地离线）。
- **高效浏览器与桌面应用控制**：内置 Chrome/Edge CDP、可选 **ego-browser（ego-lite）** 桥接与原生 **`cua-driver`** 白名单，弥补原生 App 不能操作系统自带软件的短板，操作效率显著高于自带 Computer Use。
- **多目录跨项目数据互通**：通过 `--roots` 或热重载 `config.json` 灵活放行多个工作区与数据目录。
- **无状态 OAuth 2.0 + 1–2 条命令部署**：重启电脑不掉授权，`npm run setup:remote` 自动配齐 Cloudflare 隧道与三端开机静默自启。

---

## 快速安装

```bash
git clone https://github.com/eynandu/dev-bridge-mcp.git
cd dev-bridge-mcp
npm test
```

---

## 架构与实现原理

```mermaid
flowchart LR
  subgraph Cloud["云端 AI 客户端"]
    G1["Gemini 桌面端 / 网页端 / 移动端"]
    G2["Scheduled Actions (定时任务)"]
  end

  subgraph CF["Cloudflare 全球边缘网络"]
    EDGE["Cloudflare Edge POP (自动 HTTPS / TLS 1.3)"]
  end

  subgraph Local["个人电脑 (macOS / Windows 11 / Linux，零公网端口)"]
    CFD["cloudflared 守护进程 (主动出站 QUIC 隧道)"]
    HTTP["dev-bridge-http.mjs (仅监听 127.0.0.1:47892)"]
    GUARD["无状态 OAuth 2.0 + 五道安全护栏"]
    TOOLS["12 大能力模块 / 47 个工具"]
  end

  G1 -->|"HTTPS POST /mcp"| EDGE
  G2 -->|"HTTPS POST /mcp"| EDGE
  EDGE <-->|"出站加密隧道 (QUIC)"| CFD
  CFD -->|"本机回环转发"| HTTP
  HTTP --> GUARD
  GUARD --> TOOLS
```

<details>
<summary>查看 OAuth 2.0 鉴权与 Streamable HTTP 握手时序图</summary>

```mermaid
sequenceDiagram
  autonumber
  participant C as AI 客户端
  participant CF as Cloudflare Tunnel
  participant S as dev-bridge-http.mjs (127.0.0.1:47892)

  C->>CF: POST /mcp (未携带 Token)
  CF->>S: 转发请求
  S-->>C: 401 Unauthorized + WWW-Authenticate (指向 OAuth 发现地址)
  C->>S: GET /.well-known/oauth-authorization-server
  S-->>C: 返回 /oauth/authorize 与 /oauth/token
  C->>S: GET /oauth/authorize (client_id + PKCE)
  S-->>C: 302 Redirect 携带一次性 code
  C->>S: POST /oauth/token (code + client_id + client_secret + code_verifier)
  Note over S: timingSafeEqual 校验 + 签发无状态 HMAC-SHA256 Token (30 天有效)
  S-->>C: 200 OK (access_token + refresh_token)
  C->>S: POST /mcp (Bearer Token: initialize / tools/list / tools/call)
  S-->>C: 返回结构化 JSON 结果并写入 audit.jsonl
```

</details>

---

## Gemini App 接入（支持 Cloud MCP / Local MCP 双模式）

打开 Gemini App **Settings → Connectors → `+ Custom`**，弹窗 **`Connect to an MCP server`** 提供 **`Local MCP`** 与 **`Cloud MCP`** 两个标签页，按场景**二选一**即可（**切勿同时开启同一个 `dev-bridge-mcp` 的本地与云端两个连接器**，避免 47 个同名工具重复挂载）：

| 维度 | 模式一：Cloud MCP（远程主力推荐） | 模式二：Local MCP（纯本地离线） |
| --- | --- | --- |
| **适用场景** | 桌面端 + 网页端 + 移动端 + 后台定时任务（需宿主机开机联网） | 仅单台电脑桌面端使用，纯本地离线 |
| **依赖条件** | Node.js 18+ + `cloudflared` | 仅 Node.js 18+ |
| **重启体验** | 开机自启守护进程 + 无状态 HMAC Token（重启不掉授权） | 随桌面 App 自动启停 |

### 模式一：Cloud MCP 一键全自动配置（macOS / Windows 11 / Linux）

> **前置说明**：`--domain` 需要一个已托管在 Cloudflare DNS 下的域名（无域名请直接走下方「免域名快速试连」）。重复运行 `setup:remote` 时会自动复用原有的 OAuth `client_secret`，不会导致 Gemini 掉授权。

1. **安装 `cloudflared` 并运行一键部署**：
   - **macOS**：
     ```bash
     brew install cloudflared
     npm run setup:remote -- -y --roots ~/Code --domain <your-domain> --with-ego
     ```
   - **Windows 11（PowerShell / 终端）**：
     ```powershell
     winget install --id Cloudflare.cloudflared
     npm run setup:remote -- -y --roots C:\Users\<you>\Code --domain <your-domain>
     ```
     > 自动在 `%USERPROFILE%\.dev-bridge-mcp\` 生成无黑框、带断线自重启的 `.vbs` + `.cmd` 静默启动脚本，并注册开机自启计划任务（`DevBridgeMcpHttp` 与 `DevBridgeMcpCloudflared`）。Windows 无 macOS 沙盒限制，无需 `--with-ego`。
   - **Linux**：安装 `cloudflared` 后运行：
     ```bash
     npm run setup:remote -- -y --roots ~/code --domain <your-domain>
     ```
     > 自动写入并启用 `systemd --user` 常驻服务。

2. **完成首次 Cloudflare 浏览器授权登录（自动触发）**：
   - 如果本机还没有 `~/.cloudflared/cert.pem`，`setup:remote` 会自动执行 `cloudflared tunnel login` 并弹出浏览器。
   - 登录你的 Cloudflare 账号，选择 `--domain` 对应的托管域名并点击 **Authorize**。
   - 授权完成后切回终端，脚本会自动创建/复用 Named Tunnel、绑定 DNS CNAME 记录、写入独立配置 `~/.cloudflared/dev-bridge-<os>.yml`，并启动两个后台常驻进程。

3. **在 Gemini App 中填入配置（`Cloud MCP` 标签页）**：
   - 打开 **Settings → Connectors → `+ Custom` → `Cloud MCP`**。
   - 以下三个字段**全部由 `setup:remote` 运行结束时自动生成并打印在终端**（无需去第三方平台申请 OAuth 应用，`dev-bridge-http.mjs` 自身内置了无状态 OAuth 2.0 服务端）：
     - **Server URL**：`https://<your-domain>/mcp`（由你传入的 `--domain` 拼接而成）
     - **Client ID**：默认 `dev-bridge-mac` / `dev-bridge-win` / `dev-bridge-linux`（也可用 `--client-id` 自定义）
     - **Client secret**：形如 `dbm_...` 的 48 位随机密钥（脚本自动生成，也可用 `--client-secret` 指定）
   - 点击 **Next** 完成一次 OAuth 授权确认即可永久生效。

**交互式配置 & 三平台统一运维**：
```bash
npm run setup:remote                # 交互式问答配置
npm run setup:remote -- status      # 查看守护进程与 /health 状态
npm run setup:remote -- restart     # 平滑重启（不掉 OAuth 授权）
npm run setup:remote -- uninstall   # 一键停止并卸载开机自启服务
npm run setup:remote -- --dry-run   # 仅预览生成的配置，不修改系统
```

> **免域名快速试连**：终端 1 运行 `node ./bin/dev-bridge-http.mjs --port 47892 --roots /path/to/workspace`，终端 2 运行 `cloudflared tunnel --url` 指向本机 `47892` 端口，将临时域名拼接服务端打印的 `/mcp/<token>` 填入即可 1 分钟体验。

### 模式二：Local MCP（纯本地离线，30 秒零配置）

1. 打开 Gemini **Settings → Connectors → `+ Custom` → `Local MCP`**，按界面顺序填写四个字段：
   - **Name**：填自定义名称，例如 `Dev-Bridge-Mcp`
   - **Description**：填简短说明，例如 `Local engineering & ops bridge (Git, SSH, Docker, DB, CDP, Jobs)`
   - **Command**：填入对应系统的完整启动命令（使用 `node` 绝对路径；如果用 `nvm`/`fnm` 安装，请先在终端跑 `which node` 或 Windows `where.exe node` 查真实路径）：
     - **macOS（Apple Silicon）**：`/opt/homebrew/bin/node /path/to/dev-bridge-mcp/bin/dev-bridge-mcp.mjs --roots /path/to/workspace`（Intel Mac 改为 `/usr/local/bin/node`）
     - **Windows 11**：`"C:\Program Files\nodejs\node.exe" C:\path\to\dev-bridge-mcp\bin\dev-bridge-mcp.mjs --roots C:\Users\<you>\Code`
     - **Linux**：`/usr/bin/node /path/to/dev-bridge-mcp/bin/dev-bridge-mcp.mjs --roots /home/<you>/code`
   - **Allow full file access**：勾选此项，允许该 MCP 访问已连接文件夹之外的工作区路径（仍受 `--roots` 白名单约束）。
2. 点击 **Next**，并在连接器权限页将「写入/删除」设为 **Always allow** 即可免弹窗。macOS 如需在沙盒内调用 `ego-browser`/`lark-cli`/`colab`，运行一次 `npm run install:ego-bridge`。

---

## 核心参数速览

`npm run setup:remote -- <参数>`（注意 `npm run` 后必须带 `--` 才能把参数透传给脚本）与本地模式（`dev-bridge-mcp.mjs`）最常用的基础参数如下：

| 参数 | 适用模式 | 默认值 | 作用说明 |
| --- | --- | --- | --- |
| `--roots <目录1,目录2>` | 远程 & 本地 | `~`（向导）/ 当前目录与 `~/Code` | 允许读写和执行命令的工作区白名单（逗号分隔，**对其下所有子目录递归生效**），越界路径自动拦截 |
| `--domain <域名>` | `setup:remote` | 空（仅本地） | Cloudflare 自定义域名，自动创建/复用 Named Tunnel 并绑定 DNS |
| `--port <端口>` | 远程 | `47892` | 本地 HTTP 监听端口（默认仅绑定 `127.0.0.1`） |
| `--client-id` / `--client-secret` | 远程 | `dev-bridge-<os>` / 自动生成 `dbm_...` | OAuth 2.0 凭证与无状态 HMAC-SHA256 Token 签名密钥 |
| `--ssh-hosts <主机1,主机2>` | 远程 & 本地 | 不限制 | 可选 SSH Host 别名白名单（对应 `~/.ssh/config`） |
| `--modules <模块1,模块2>` | 远程 & 本地 | 全部 12 模块 | 按需启用子模块（如 `git,runner,ssh,cdp`），缩小工具面 |
| `--config <路径>` | 远程 & 本地 | `~/.dev-bridge-mcp/config.json` | JSON 配置文件路径，修改后自动热重载、无需重启 MCP |
| `--with-ego` | `setup:remote`（macOS） | `false` | 同时安装 `ego-host-bridge` 开机自启守护进程 |

> **推荐的 `--roots` 用法**：建议把多个代码仓库或资料放在同一个父目录下（例如 `~/Code` 下包含 `project-a/`、`project-b/`、`shared-data/`），并将 `--roots` 设为该父目录（`--roots ~/Code`）。由于授权对其下所有二级及更深层子目录递归生效，即使 Gemini App 当前只聚焦在单个项目目录里，也能通过 MCP 直接跨项目互相读取和联动，同时把权限牢牢锁在父目录范围内。

生效优先级：`命令行参数 > 环境变量 > ~/.dev-bridge-mcp/config.json > 内置默认值`。全部参数与环境变量详见 [`docs/TOOLS.md`](./docs/TOOLS.md)。

---

## 详细文档

- [工具与参数完整清单（12 模块 · 47 工具）](./docs/TOOLS.md)
- [长任务最佳实践与常见踩坑排查](./docs/BEST_PRACTICES.md)
- [安全模型与漏洞报告](./SECURITY.md)
- [版本变更记录（CHANGELOG）](./CHANGELOG.md)
- [参与贡献（CONTRIBUTING）](./CONTRIBUTING.md)

## 作者

由 **Eynan Du（杜逸南）** 维护，欢迎关注 X（Twitter）获取后续更新与 AI 工程实践分享：

[![Follow @eynandu on X](./docs/assets/follow-x.svg)](https://x.com/eynandu)


