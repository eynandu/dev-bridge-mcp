# dev-bridge-mcp

[![CI](https://github.com/eynandu/dev-bridge-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/eynandu/dev-bridge-mcp/actions/workflows/ci.yml)
[![Follow @eynandu on X](./docs/assets/follow-x.svg)](https://x.com/eynandu)

[English](./README.md) | **简体中文**

**让 Gemini App 真正连上你的本机开发环境，告别沙箱限制和反复弹窗。**

装上它之后，Gemini 可以直接用你电脑里的 Git、SSH、Docker、本地数据库、全局 Skills、跨项目文件夹，以及更高效的浏览器和桌面应用控制——支持 macOS / Windows 11 / Linux，零依赖安装，既能纯本地离线用，也能远程连（网页、手机和定时任务也能调用你开机中的电脑），并内置五道安全边界（[`SECURITY.md`](./SECURITY.md)）。

---

## 为什么需要 dev-bridge-mcp？

Gemini App 自带的本地环境出于安全沙箱设计，在真实工程与运维中有八个高频痛点，`dev-bridge-mcp` 逐一补齐：

| 使用场景 | Gemini App 原生局限 | 接入 `dev-bridge-mcp` 后 |
| --- | --- | --- |
| **网络与开发命令** | 默认阻断网络与回环，跑 `git push`、`ssh`、`docker`、`curl`、装包频繁弹窗 | 在宿主机直跑白名单命令，完整支持网络与本机端口，日常免重复授权 |
| **本机开发配置** | 隔离的沙箱 `$HOME`，无法识别你已配好的 Git/`gh` 环境、SSH 主机配置与本地数据库 | 无缝沿用电脑里已配好的 Git/`gh`/`glab`、SSH 主机连接与本地数据库查询（只看数据不能删改，且不读私钥、输出自动脱敏） |
| **系统全局 Skills** | 沙箱隔离，无法访问电脑上已安装的全局 Skills | 自动扫描并复用 `~/.agents`、`~/.codex`、`~/.claude`、`~/.gemini`、`~/.grok` 五大目录技能库 |
| **跨项目目录互通** | 原生文件夹连接按单目录隔离 | `--roots` 递归生效——指定共享父目录（如 `~/Code`），各子项目即可互相读写联动 |
| **浏览器自动化** | 自带浏览器控制仅限内置 Chrome 通道，扩展性受限 | 可自由调用任意本地浏览器自动化工具（内置零依赖 Chrome / Edge **CDP** 等），**特别推荐搭配 `ego-browser`（ego-lite）** *(需自行安装)*，复现实战登录态且效率更高 |
| **桌面应用操控（Computer Use）** | 自带 Computer Use 仅限操作第三方软件，不能操作系统自带应用，且截屏点击效率偏低 | **推荐使用 `cua-driver`** *(需自行安装，已原生放行)*，可直接操控第三方及**系统自带软件**，基于底层无障碍树与批量动作，效率明显高于自带 Computer Use |
| **耗时命令轮询** | 单轮对话跑长命令容易超时中断 | 提供后台进程与异步轮询（`proc_wait`、`job_submit`、`job_status`），丢后台跑并按需查日志与退出码 |
| **多端与定时任务** | Local MCP 仅限当前桌面端使用 | **Cloud MCP** 将**开机联网**的宿主机贯通至桌面端、网页端、移动端（同账号其他设备也可直接调用）与定时任务（重启自动恢复、免重授权） |

> **可选工具说明**：内置 Chrome/Edge **CDP** 零配置开箱即用；**`ego-browser`（ego-lite）** 与 **`cua-driver`**（及其对应 Skill）需用户自行安装，安装后 `dev-bridge-mcp` 会自动探测并原生桥接。

---

## 快速上手

### 第一步：克隆并自检（无需 `npm install`）

仅需 **Node.js >= 18**：

```bash
git clone https://github.com/eynandu/dev-bridge-mcp.git
cd dev-bridge-mcp
npm test
```

### 第二步：在 Gemini App 选择一种接入模式

打开 Gemini App **Settings → Personal Intelligence → Connected Apps → `+ Custom`**（弹窗 **`Connect to an MCP server`**），按场景**二选一**（**切勿同时开启 `Cloud MCP` 与 `Local MCP` 两个同名连接器**，否则 47 个工具会冲突）：

> **客户端版本提示**：不同版本的 Gemini App 开放的入口可能不同——**有的版本只支持 `Local MCP`（本地模式），有的版本只支持 `Cloud MCP`（服务端/远程模式），也有版本两种模式都支持**。请直接以你当前客户端弹窗里实际出现的标签页/选项为准，只选其中一种即可。
>
> **Windows 实测避坑**：无论是 Windows 还是 macOS，均需通过 **`Settings → Personal Intelligence → Connected Apps`** 进入；但 **Windows 版**首次点开 `Connected Apps` 时看不到自定义入口（`+ Custom`），点一下**左下角的返回**再重新点进去即可显示。

| 维度 | 模式一：Cloud MCP（远程主力推荐） | 模式二：Local MCP（纯本地离线） |
| --- | --- | --- |
| **适用场景** | 桌面端 + 网页端 + 移动端 + 定时任务 *(需宿主机开机联网)* | 仅单台电脑桌面端使用，纯本地离线 |
| **依赖条件** | Node.js 18+ & `cloudflared` | 仅 Node.js 18+ |
| **重启体验** | 开机自启守护进程 + 无状态 OAuth Token *(重启电脑自动恢复、免重授权)* | 随桌面 App 自动启停 |

---

### 模式一：Cloud MCP 一键全自动配置（macOS / Windows 11 / Linux）

> **安装前必看**：
> 1. **域名要求**：`--domain` 需要一个已托管在 **Cloudflare DNS** 下的域名。*（没有域名？直接跳到下方 [免域名 1 分钟体验（Quick Tunnel）](#免域名-1-分钟体验quick-tunnel)。）*
> 2. **首次安装会自动弹出 Cloudflare 登录授权**：如果你在这台电脑上从未登录过 `cloudflared`（没有 `~/.cloudflared/cert.pem`），运行下方命令时会**自动执行 `cloudflared tunnel login` 并弹出浏览器**。只需登录 Cloudflare 账号、勾选对应域名点 **Authorize**，再切回终端，脚本就会自动继续建隧道、绑 DNS CNAME、生成独立配置 `~/.cloudflared/dev-bridge-<os>.yml` 并拉起两个开机自启守护进程，**无需提前手动折腾**。
> 3. **支持重复运行**：二次运行 `setup:remote` 会自动复用原有 OAuth `client_secret`，不会导致 Gemini 掉授权。

#### 1. 安装 `cloudflared` 并一键部署

> **参数说明**：`--roots` 填你允许 Gemini 访问的项目根目录（对其下所有子目录递归生效，例如放多个项目的 `~/Code`）；`--domain` 填你已托管在 Cloudflare 下的自定义域名（如 `mcp.example.com`，没有域名见下方 Quick Tunnel）。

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
> 自动在 `%USERPROFILE%\.dev-bridge-mcp\` 生成无黑框、带断线自重启的 `.vbs` + `.cmd` 静默脚本，并注册开机自启计划任务（`DevBridgeMcpHttp` 与 `DevBridgeMcpCloudflared`）。Windows 无需 `--with-ego`。

**Linux**：安装 `cloudflared` 后运行：
```bash
npm run setup:remote -- -y --roots ~/code --domain <your-domain>
```
> 自动写入并启用 `systemd --user` 常驻服务。

#### 2. 在 Gemini App 中连接（`Cloud MCP` 标签页）

打开 **Settings → Personal Intelligence → Connected Apps → `+ Custom` → `Cloud MCP`**，直接复制 **`setup:remote` 运行结束时终端自动打印的三个值** *（无需去任何第三方平台申请 OAuth 应用，`dev-bridge-http.mjs` 自身内置无状态 OAuth 2.0 服务端）*：

- **Server URL**：`https://<your-domain>/mcp` *（由 `--domain` 自动拼接）*
- **Client ID**：默认 `dev-bridge-mac` / `dev-bridge-win` / `dev-bridge-linux` *（也可用 `--client-id` 自定义）*
- **Client secret**：形如 `dbm_...` 的 48 位随机密钥 *（脚本自动生成，也可用 `--client-secret` 指定）*

点击 **Next** 完成一次 OAuth 授权确认即可。

#### 三端统一运维命令

```bash
npm run setup:remote                # 交互式问答配置
npm run setup:remote -- status      # 查看守护进程与 /health 状态
npm run setup:remote -- restart     # 平滑重启（不掉 OAuth 授权）
npm run setup:remote -- uninstall   # 一键停止并卸载开机自启服务
npm run setup:remote -- --dry-run   # 仅预览生成的配置，不修改系统
```

#### 免域名 1 分钟体验（Quick Tunnel）

没有托管在 Cloudflare 的域名？开两个终端即可临时体验：
1. 终端 1：`node ./bin/dev-bridge-http.mjs --port 47892 --roots /path/to/workspace` *（终端会打印随机生成的 `/mcp/<token>` 路径）*
2. 终端 2：`cloudflared tunnel --url` 指向本机 `47892` 端口，将生成的临时域名拼上 `/mcp/<token>` 填入即可。

---

### 模式二：Local MCP（纯本地离线，30 秒配置）

> **无需启动任何后台服务，也不用安装 `cloudflared`** —— 按下面填完配置即可，Gemini App 会在需要时自动启停本地进程。

1. 打开 Gemini **Settings → Personal Intelligence → Connected Apps → `+ Custom` → `Local MCP`**，按界面顺序填写四个字段：
   - **Name**：填自定义名称，例如 `Dev-Bridge-MCP`
   - **Description**：填简短说明，例如 `Local engineering & ops bridge (Git, SSH, Docker, DB, CDP, Skills)`
   - **Command**：填入 `node` 绝对路径与启动参数 *（用 `nvm`/`fnm` 安装请先跑 `which node` 或 Windows `where.exe node` 查真实路径）*：
     - **macOS（Apple Silicon）**：`/opt/homebrew/bin/node /path/to/dev-bridge-mcp/bin/dev-bridge-mcp.mjs --roots /path/to/workspace` *（Intel Mac 改为 `/usr/local/bin/node`）*
     - **Windows 11**：`"C:\Program Files\nodejs\node.exe" C:\path\to\dev-bridge-mcp\bin\dev-bridge-mcp.mjs --roots C:\Users\<you>\Code`
     - **Linux**：`/usr/bin/node /path/to/dev-bridge-mcp/bin/dev-bridge-mcp.mjs --roots /home/<you>/code`
   - **Allow full file access**：勾选此项，允许访问已连接文件夹之外的工作区路径 *（仍受 `--roots` 白名单约束）*。
2. 点击 **Next**，在连接器权限页将「写入/删除」设为 **Always allow** 即可免弹窗。*（macOS 如需在沙盒内调用可选的 `ego-browser`/`lark-cli`/`colab`，运行一次 `npm run install:ego-bridge`。）*

---

### 第三步（强烈推荐）：在 `Instructions for Gemini` 中添加一条路由指令

为了让 Gemini 在日常对话中稳定优先调用 `dev-bridge-mcp`（而不是频繁退回到弹窗沙盒终端），建议打开 **Settings → Personal Intelligence → Instructions for Gemini → Manage**，添加下面这条指令（直接复制即可）：

```text
本地工程与运维任务（Git、终端命令、SSH、Docker、本地数据库查询、全局 Skills、Chrome/Edge CDP 或 ego-browser 浏览器自动化、后台任务轮询）统一优先通过 Dev-Bridge-MCP 连接器执行（如已安装 cua-driver，桌面及系统自带应用自动化优先交由 cua-driver 处理）。跨轮对话或上下文压缩后，务必先实时探测本地连接器状态，不要沿用上轮的掉线结论；仅当本轮确认未挂载时，第一时间提示我用 @Dev-Bridge-MCP 重新挂载，不要降级回弹窗沙盒终端。
```

> **小技巧**：如果新开会话时连接器没有自动生效，直接在输入框里用 **`@Dev-Bridge-MCP`**（或你自定义的连接器名称）`@` 一下即可立即挂载唤醒。

---

## 核心参数速览

`npm run setup:remote -- <参数>` *（注意 `npm run` 后必须带 `--` 才能透传参数）* 与本地模式（`dev-bridge-mcp.mjs`）常用基础参数：

| 参数 | 适用模式 | 默认值 | 作用说明 |
| --- | --- | --- | --- |
| `--roots <目录1,目录2>` | Cloud & Local | `~`（向导）/ 当前目录与 `~/Code` | 允许读写和执行命令的工作区白名单（逗号分隔，**对其下所有子目录递归生效**） |
| `--domain <域名>` | `setup:remote` | 空（仅本地） | Cloudflare 自定义域名，自动创建/复用 Named Tunnel 并绑定 DNS |
| `--port <端口>` | Cloud | `47892` | 本地 HTTP 监听端口（默认仅绑定 `127.0.0.1`） |
| `--client-id` / `--client-secret` | Cloud | `dev-bridge-<os>` / 自动生成 `dbm_...` | OAuth 2.0 凭证与无状态 HMAC-SHA256 Token 签名密钥 |
| `--ssh-hosts <主机1,主机2>` | Cloud & Local | 不限制 | 可选 SSH Host 别名白名单（对应 `~/.ssh/config`） |
| `--modules <模块1,模块2>` | Cloud & Local | 全部 12 模块 | 按需启用子模块（如 `git,runner,ssh,cdp`），缩小工具面 |
| `--config <路径>` | Cloud & Local | `~/.dev-bridge-mcp/config.json` | JSON 配置文件路径，修改后自动热重载、无需重启 MCP |
| `--with-ego` | `setup:remote`（macOS） | `false` | 同时安装 `ego-host-bridge` 开机自启守护进程 |

> **推荐的 `--roots` 用法**：建议把多个代码仓库或资料放在同一个父目录下（例如 `~/Code` 下包含 `project-a/`、`project-b/`、`shared-data/`），并将 `--roots` 设为该父目录（`--roots ~/Code`）。由于授权对其下所有二级及更深层子目录递归生效，即使 Gemini App 当前只聚焦在单个项目目录里，也能通过 MCP 直接跨项目互相读取和联动，同时把权限牢牢锁在父目录范围内。

生效优先级：`命令行参数 > 环境变量 > ~/.dev-bridge-mcp/config.json > 内置默认值`。全部参数与环境变量详见 [`docs/TOOLS.md`](./docs/TOOLS.md)。

---

## 可用入口与使用场景（实测）

- **侧边栏 Agent 入口**：Gemini App 左侧边栏提供的 **Agent** 模式下可直接调用 `dev-bridge-mcp`。
- **对话与任务模式**：在主对话区的 **Chat** 模式与 **Task** 模式下均可正常使用。
- **跨端与远程调用**：只要宿主机保持开机并已安装/接入 MCP，不仅能在当前电脑使用，还可在**手机端**以及**同一账号登录的其他设备**上直接调用本机能力。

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

## 详细文档

- [工具与参数完整清单（12 模块 · 47 工具）](./docs/TOOLS.md)
- [长任务最佳实践与常见踩坑排查](./docs/BEST_PRACTICES.md)
- [安全模型与漏洞报告](./SECURITY.md)
- [版本变更记录（CHANGELOG）](./CHANGELOG.md)
- [参与贡献（CONTRIBUTING）](./CONTRIBUTING.md)

## 作者

由 **Eynan** 维护，欢迎关注 X（Twitter）获取后续更新与 AI 工程实践分享：

[![Follow @eynandu on X](./docs/assets/follow-x.svg)](https://x.com/eynandu)
