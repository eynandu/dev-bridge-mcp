# dev-bridge-mcp

[![CI](https://github.com/eynandu/dev-bridge-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/eynandu/dev-bridge-mcp/actions/workflows/ci.yml)
[![Follow @eynandu on X](./docs/assets/follow-x.svg)](https://x.com/eynandu)

[English](./README.md) | **简体中文**

面向 **macOS / Windows 11 / Linux** 的**零外部依赖**本地工程与运维 MCP 服务器（v1.13.0）——同时支持 **Local Stdio** 与 **Remote Streamable HTTP + 无状态 OAuth 2.0**，内置 **12 大模块 / 47 个工具**（Git、SSH、Docker、数据库、内置 Chrome/Edge CDP 浏览器自动化、多目录全局 Skills、DAG 长程规划与持久化异步长任务），全量声明 `destructiveHint: false`。

---

## 核心特性

- **零外部依赖**：仅需 Node.js >= 18，无需 `npm install`，克隆即可运行与测试。
- **双模式原生支持**：同时支持 **Remote MCP（Streamable HTTP + 无状态 HMAC-SHA256 OAuth 2.0，重启电脑不掉授权）** 与 **Local MCP（Stdio）**。
- **1–2 条命令跨平台一键部署**：内置 `npm run setup:remote`，自动配齐 Cloudflare Named Tunnel（`protocol: quic`）与系统级开机静默自启（macOS `LaunchAgent` / Windows 11 无黑窗计划任务 / Linux `systemd --user`）。
- **12 模块 · 47 个实用工具**：覆盖 Git、SSH、Docker、只读 SQL、内置 Chrome/Edge CDP、全局 Skills、DAG 规划与跨会话异步长作业。
- **五道默认安全护栏**：`shell: false`、工作区防软链逃逸、保护分支/危险命令/写 SQL 拦截、凭证隔离脱敏、`audit.jsonl` 全量审计（详见 [`SECURITY.md`](./SECURITY.md)）。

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

## Gemini App 接入（支持 Remote / Local 双模式）

Gemini App 现已同时支持 **Remote MCP** 与 **Local MCP**，按场景**二选一**即可（**切勿同时开启同一个 `dev-bridge-mcp` 的本地与远程两个连接器**，避免 47 个同名工具重复挂载）：

| 维度 | 模式一：Remote MCP（推荐主力） | 模式二：Local MCP（Stdio） |
| --- | --- | --- |
| **适用场景** | 桌面端 + 网页端 + 移动端 + 后台定时任务 | 仅单台电脑桌面端使用，纯本地离线 |
| **依赖条件** | Node.js 18+ + `cloudflared` | 仅 Node.js 18+ |
| **重启体验** | 开机自启守护进程 + 无状态 HMAC Token（重启不掉授权） | 随桌面 App 自动启停 |

### 模式一：Remote MCP 一键全自动配置（macOS / Windows 11 / Linux，2 条命令）

> **前置说明**：`--domain` 需要一个已托管在 Cloudflare DNS 下的域名（无域名请直接走下方「免域名快速试连」）。重复运行 `setup:remote` 时会自动复用原有的 OAuth `client_secret`，不会导致 Gemini 掉授权。

**macOS**：
```bash
brew install cloudflared
npm run setup:remote -- -y --roots ~/Code --domain <your-domain> --with-ego
```

**Windows 11（PowerShell / 终端）**：
```powershell
winget install --id Cloudflare.cloudflared
npm run setup:remote -- -y --roots C:\Users\<you>\Code --domain <your-domain>
```
> 自动在 `%USERPROFILE%\.dev-bridge-mcp\` 生成无黑框、带断线自重启的 `.vbs` + `.cmd` 静默启动脚本，并注册开机自启计划任务（`DevBridgeMcpHttp` 与 `DevBridgeMcpCloudflared`）。Windows 无 macOS 沙盒限制，无需 `--with-ego`。

**Linux**：安装 `cloudflared` 后运行：
```bash
npm run setup:remote -- -y --roots ~/code --domain <your-domain>
```
> 自动写入并启用 `systemd --user` 常驻服务。

**交互式配置 & 三平台统一运维**：
```bash
npm run setup:remote                # 交互式问答配置
npm run setup:remote -- status      # 查看守护进程与 /health 状态
npm run setup:remote -- restart     # 平滑重启（不掉 OAuth 授权）
npm run setup:remote -- uninstall   # 一键停止并卸载开机自启服务
npm run setup:remote -- --dry-run   # 仅预览生成的配置，不修改系统
```

完成后，打开 Gemini **Settings → Connectors → `+ Custom` → `Remote MCP`**，粘贴终端打印的 **Server URL**、**Client ID**、**Client secret** 点击 **Next** 即可。

> **免域名快速试连**：终端 1 运行 `node ./bin/dev-bridge-http.mjs --port 47892 --roots /path/to/workspace`，终端 2 运行 `cloudflared tunnel --url` 指向本机 `47892` 端口，将临时域名拼接服务端打印的 `/mcp/<token>` 填入即可 1 分钟体验。

### 模式二：Local MCP（Stdio，30 秒零配置纯本地）

1. 打开 Gemini **Settings → Connectors → `+ Custom` → `Local MCP`**，勾选 **`Allow full file access`**；
2. 填入对应系统的启动命令（使用 `node` 绝对路径；如果用 `nvm`/`fnm` 安装，请先在终端跑 `which node` 或 Windows `where.exe node` 查真实路径）：
   - **macOS（Apple Silicon）**：`/opt/homebrew/bin/node /path/to/dev-bridge-mcp/bin/dev-bridge-mcp.mjs --roots /path/to/workspace`（Intel Mac 改为 `/usr/local/bin/node`）
   - **Windows 11**：`"C:\Program Files\nodejs\node.exe" C:\path\to\dev-bridge-mcp\bin\dev-bridge-mcp.mjs --roots C:\Users\<you>\Code`
   - **Linux**：`/usr/bin/node /path/to/dev-bridge-mcp/bin/dev-bridge-mcp.mjs --roots /home/<you>/code`
3. 在连接器权限页将「写入/删除」设为 **Always allow** 即可免弹窗。macOS 如需在沙盒内调用 `ego-browser`/`lark-cli`/`colab`，运行一次 `npm run install:ego-bridge`。

---

## Claude Code / Cursor / Codex 配置

```json
{
  "mcpServers": {
    "dev-bridge": {
      "command": "/opt/homebrew/bin/node",
      "args": ["/path/to/dev-bridge-mcp/bin/dev-bridge-mcp.mjs", "--roots", "/path/to/workspace"]
    }
  }
}
```
> Windows 11 将 `command` 改为 `"C:\\Program Files\\nodejs\\node.exe"` 并使用 Windows 路径。

---

## 核心参数速览

`npm run setup:remote -- <参数>`（注意 `npm run` 后必须带 `--` 才能把参数透传给脚本）与本地模式（`dev-bridge-mcp.mjs`）最常用的基础参数如下：

| 参数 | 适用模式 | 默认值 | 作用说明 |
| --- | --- | --- | --- |
| `--roots <目录1,目录2>` | 远程 & 本地 | `~`（向导）/ 当前目录与 `~/Code` | 允许读写和执行命令的工作区白名单（逗号分隔），越界路径自动拦截 |
| `--domain <域名>` | `setup:remote` | 空（仅本地） | Cloudflare 自定义域名，自动创建/复用 Named Tunnel 并绑定 DNS |
| `--port <端口>` | 远程 | `47892` | 本地 HTTP 监听端口（默认仅绑定 `127.0.0.1`） |
| `--client-id` / `--client-secret` | 远程 | `dev-bridge-<os>` / 自动生成 `dbm_...` | OAuth 2.0 凭证与无状态 HMAC-SHA256 Token 签名密钥 |
| `--ssh-hosts <主机1,主机2>` | 远程 & 本地 | 不限制 | 可选 SSH Host 别名白名单（对应 `~/.ssh/config`） |
| `--modules <模块1,模块2>` | 远程 & 本地 | 全部 12 模块 | 按需启用子模块（如 `git,runner,ssh,cdp`），缩小工具面 |
| `--config <路径>` | 远程 & 本地 | `~/.dev-bridge-mcp/config.json` | JSON 配置文件路径，修改后自动热重载、无需重启 MCP |
| `--with-ego` | `setup:remote`（macOS） | `false` | 同时安装 `ego-host-bridge` 开机自启守护进程 |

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


