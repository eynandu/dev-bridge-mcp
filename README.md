# dev-bridge-mcp

面向多项目日常研发、运维、多目录全局 Skills 加载、Ego 浏览器与飞书/Colab CLI 宿主机桥接、长程任务执行的**零依赖、开箱即用**本地工程桥接 MCP 服务（Node.js 18+ Stdio JSON-RPC 2.0，v1.7.1）。

融合 **Superpowers 工作流纪律** + **Beads 依赖任务图** + **本地免授权工程桥接** + **全局 Skills 只读加载** + **Ego 自举与自愈桥接**：
- **零外部依赖**：无需 `npm install`，直接由 Node 18+ 启动。
- **全量免弹窗标注**：10 大模块共 **40 个工具**均显式声明 `destructiveHint: false`。
- **多项目零干扰隔离**：长程规划按项目绝对路径哈希分目录存储（`~/.dev-bridge-mcp/plans/<folder>-<hash>/`），不污染业务 Git。
- **配置热加载**：修改 `~/.dev-bridge-mcp/config.json` 新增外部服务、数据库、SSH 主机、白名单命令或目录后**自动生效，无需重启客户端**。
- **全工具链自动兼容**：自动注入 Homebrew、nvm、fnm、Volta、pyenv、conda、Cargo、Go、Bun 的 `PATH`，并自动注入 macOS 系统证书 `SSL_CERT_FILE=/etc/ssl/cert.pem`。
- **五道安全护栏**：`shell: false` 无命令拼接、防软链目录逃逸、保护分支防强推与高危命令/写 SQL 拦截、凭证隔离注入（`env:` / macOS `keychain:`）与输出脱敏、全量 `audit.jsonl` 审计日志。

---

## 在 Gemini App 中配置教程（推荐）

### 1. 打开自定义 MCP 入口

1. 点击 Gemini App 左下角 **Settings（设置）**。
2. 左侧菜单选择 **Personal Intelligence** → 右侧点击 **Connected Apps → Manage**。
3. 顶部切到 **Connectors** 页签，点击右上角 **`+ Custom`** 按钮。

### 2. 填写 Local MCP 参数

在弹出的 **Connect to an MCP server** 窗口中，保持选中 **`Local MCP`**，按以下内容填写：

- **Name**：
  ```text
  dev-bridge-mcp
  ```
- **Description**：
  ```text
  本地工程桥接 MCP（Git、终端、SSH、Docker、数据库、全局 Skills、Ego 浏览器自愈桥接与长程规划）
  ```
- **Command**（单行完整命令，注意使用 `node` 绝对路径）：
  ```text
  /opt/homebrew/bin/node /Users/wuji/Smssy/Code/wuji/agent-toolkit/mcps/dev-bridge-mcp/bin/dev-bridge-mcp.mjs --roots /Users/wuji/Smssy/Code
  ```
  - Intel Mac 请将 `/opt/homebrew/bin/node` 替换为 `/usr/local/bin/node`。
  - 如需自定义全局 Skills 目录（默认 `~/.agents/skills`），可在末尾追加 `--skills-dir /你的/skills/目录`。
  - 如需按需裁剪模块，可追加 `--modules git,runner,process,planner,skills,ego`（不写则默认开启全部 10 个模块）。
- **勾选 `Allow full file access`（务必勾选）**：
  - 默认仅允许访问已连接的单个文件夹；勾选后才能读取 `~/.agents/skills`、`~/.ssh/config`、`~/.dev-bridge-mcp/config.json`、`~/Library/LaunchAgents/` 以及工作区下的多项目目录。

点击右下角 **Next** 完成连接。

### 3. 配置免弹窗权限（关键一步）

连接完成后进入 `dev-bridge-mcp` 的权限设置页，Gemini App 会按 `readOnlyHint` 自动把 **40 个工具**分为两组：

1. **只读组**（`ego_status`、`skills_list`、`skills_read`、`skills_read_resource`、`git_status_summary`、`env_doctor`、`workspace_discover`、`proc_logs`、`port_check`、`ssh_list_hosts`、`http_list_services`、`db_schema`、`db_query`、`docker_ps`、`docker_logs`、`plan_workflow_guide`、`plan_next_ready`、`plan_checkpoint` 等）：
   - 默认即为 **「始终允许（Always allow）」**，无需调整。
2. **写入/删除组**（`ego_setup`、`ego_exec`、`git_commit`、`git_push`、`git_pr_create`、`project_run_script`、`package_install`、`cmd_exec`、`proc_start`、`ssh_exec`、`plan_create`、`plan_update_task` 等）：
   - 默认是 **「始终询问（Ask every time）」**。
   - **日常研发零弹窗**：直接点击「写入/删除」标题右侧的总下拉框，改为 **「始终允许（Always allow）」**。
   - **稳妥折中**：先把分组总开关设为「始终允许」，再单独把 `ssh_exec` 或 `git_push` 改回「始终询问」。

### 4. Ego 浏览器自动自举与异常自愈

MCP 启动及每次调用 `ego_exec` 时会自动检测宿主机 `ego-host-bridge` 守护进程（`127.0.0.1:47891`），并按三级阶梯自动构建或自愈重启：
1. **静默自举 / 自主重启**：自动写入 `~/Library/LaunchAgents/com.wuji.dev-bridge-ego.plist` 并通过 `launchctl` 启动或 `kickstart -k` 重启（`KeepAlive: true` + `ThrottleInterval: 3`，崩溃后 3 秒内系统自拉）。
2. **macOS 原生弹窗授权**：若静默 `launchctl` 被沙盒拦截，自动触发 `osascript` 系统授权弹窗，点击「允许并启动」即可完成安装。
3. **兜底一键安装器**：若极端沙盒连弹窗也拦截，自动在 `~/.dev-bridge-mcp/Install-Ego-Bridge.command` 生成可双击的一键安装器，也可在终端手动执行一次：
   ```bash
   /opt/homebrew/bin/node /Users/wuji/Smssy/Code/wuji/agent-toolkit/mcps/dev-bridge-mcp/bin/install-ego-bridge.mjs
   ```

### 5. 验证是否接通

新开一个 Gemini App 对话，直接发送：

> 用 `dev-bridge-mcp` 跑一下 `env_doctor`、`ego_status`，再列出我的全局 skills。

返回本机工具链版本、Ego 桥接状态与 `~/.agents/skills` 列表即表示配置成功。

> **与 `media-craft-mcp` 搭配**：`dev-bridge-mcp` 专注研发、Git、运维、全局 Skills、Ego 浏览器桥接与长程规划；音视频剪辑与 Remotion 渲染由 `media-craft-mcp` 负责，两个 MCP 可同时挂载、互不冲突。

---

## 实战踩坑与避坑指南（Troubleshooting）

以下均为在 macOS + Gemini App 环境下实测验证过的问题与对应解法：

| 踩坑现象 | 根因 | 解决方法 |
| --- | --- | --- |
| **升级 MCP 新增工具后，Gemini App 工具列表里看不到新工具**（例如升级 v1.5.0 后看不到 `ego_*`） | Gemini App 会缓存已添加自定义 MCP 的 `tools/list`，仅开关或普通重启不会刷新清单 | 进入 `Settings → Personal Intelligence → Connected Apps → Connectors`，**移除旧的 `dev-bridge-mcp` 后重新 `+ Custom` 添加**，然后新开对话 |
| **直接运行 `ego-browser` 报 `Connection Invalid error for service com.apple.hiservices-xpcservice` / `Failed to start ego lite`** | Gemini App 拉起的子进程受 macOS XPC 沙盒隔离，无法直连桌面会话中的 `ego lite` | 使用内置 `ego_status` / `ego_setup` / `ego_exec`（通过宿主机 `LaunchAgent` 桥接守护进程转发，彻底绕开 XPC 沙盒） |
| **在 MCP 里执行 `gh` 报 `x509: OSStatus -26276`** | GUI 子进程缺少 macOS 系统根证书环境变量 | v1.3.1+ 已在 `src/proc.mjs` 自动注入 `SSL_CERT_FILE=/etc/ssl/cert.pem`，无需手动处理 |
| **在 MCP 里执行 `gh` 报 HTTP 401 / 无法读取凭证** | `gh` 默认把 Token 存在 macOS Keychain，沙盒内子进程无法读取 Keychain | 在宿主机终端执行一次 `gh auth login -h github.com --insecure-storage`，将凭证落盘至 `~/.config/gh/hosts.yml` 即可 |
| **读不到 `~/.agents/skills`、`~/.ssh/config` 或 `~/.dev-bridge-mcp/config.json`** | 添加 Local MCP 时未勾选 `Allow full file access` | 重新配置时务必勾选 `Allow full file access` |
| **只填 `node` 导致 MCP 启动失败** | GUI 应用不加载 `~/.zshrc` / Homebrew `PATH` | `Command` 必须写绝对路径（Apple Silicon 用 `/opt/homebrew/bin/node`，Intel 用 `/usr/local/bin/node`） |
| **频繁弹出 Gemini App「运行命令」确认框** | 回退调用了 Gemini App 内置终端工具并开启了网络/本地端口权限（内置工具强制弹窗，不可关闭） | 保持 `dev-bridge-mcp` 在线并将「写入/删除」分组设为「始终允许」，测试、Git 推送和回环端口操作统一走 `dev-bridge-mcp` 即可零弹窗 |
| **启动命令里手动写了 `--modules` 导致部分工具缺失** | `--modules` 为白名单模式，未列出的模块不会加载 | 去掉 `--modules`（默认全开 10 个模块），或在列表中补全 `,skills,ego` |

---

## 在 Claude Code / Cursor / Codex 中配置（JSON）

```json
{
  "mcpServers": {
    "dev-bridge": {
      "command": "/opt/homebrew/bin/node",
      "args": [
        "/Users/wuji/Smssy/Code/wuji/agent-toolkit/mcps/dev-bridge-mcp/bin/dev-bridge-mcp.mjs",
        "--roots",
        "/Users/wuji/Smssy/Code"
      ]
    }
  }
}
```

### 启动参数与环境变量全集

| CLI 参数 | 对应环境变量 | 说明与默认值 |
| --- | --- | --- |
| `--roots <dir1,dir2>` | `DEV_BRIDGE_ROOTS` | 授权操作的工作区根目录（逗号分隔），其下所有新旧项目自动生效 |
| `--modules <list>` | `DEV_BRIDGE_MODULES` | 按需启用模块，默认全开 `git,runner,process,ssh,http,db,docker,planner,skills,ego` |
| `--skills-dirs <d1,d2>` | `DEV_BRIDGE_SKILLS_DIRS` | 多目录全局 Skills（按优先级去重），默认 `~/.agents/skills,~/.codex/skills,~/.claude/skills,~/.gemini/skills,~/.grok/skills`（兼容 `--skills-dir`） |
| `--config <path>` | `DEV_BRIDGE_CONFIG` | 配置文件路径，默认 `~/.dev-bridge-mcp/config.json`（参考 `config.example.json`，支持热加载） |
| `--ssh-hosts <h1,h2>` | `DEV_BRIDGE_SSH_HOSTS` | 可选 SSH Host 白名单 |
| `--allow-bins <b1,b2>` | `DEV_BRIDGE_ALLOW_BINS` | 向 `cmd_exec` 额外追加允许的可执行文件名（默认已含 `node`/`git`/`gh`/`docker`/`ego-browser` 等） |
| `--audit-log <path>` | `DEV_BRIDGE_AUDIT_LOG` | 审计日志路径，默认 `~/.dev-bridge-mcp/audit.jsonl` |
| — | `DEV_BRIDGE_PLANS_DIR` | 长程规划持久化目录，默认 `~/.dev-bridge-mcp/plans` |
| — | `DEV_BRIDGE_EGO_PORT` | 宿主机 Ego Bridge 监听端口，默认 `47891`（仅监听 `127.0.0.1`，`0600` Token 鉴权） |
| — | `DEV_BRIDGE_EGO_AUTO_BOOTSTRAP` | 设为 `0` 可关闭启动时的后台自动自举（默认开启） |

---

## 内置工具清单（10 大模块 · 40 个）

### 1. Ego 浏览器自动化桥接（`ego` · 3 个，支持自动自举与异常自愈重启）
- `ego_status`：检查本机 `ego-browser` CLI、`LaunchAgent` 与宿主机桥接守护进程状态（支持 `auto_heal: true` 静默自愈，只读免弹窗）。
- `ego_setup`：安装、强制重启或卸载宿主机 `ego-host-bridge` 服务（三级阶梯：静默 `launchctl` → macOS 原生授权弹窗 → 一键 `.command` 安装器）。
- `ego_exec`：执行 `ego-browser` 命令或多行 Playwright `nodejs` 脚本（支持 `script` 通过 stdin 传入；服务暂停或异常时自动重启并重试，失败时回退直连 CLI）。

### 2. 全局 Skills 只读加载（`skills` · 3 个，默认全部只读免弹窗）
- `skills_list`：按优先级自动合并列出 `~/.agents/skills`、`~/.codex/skills`、`~/.claude/skills`、`~/.gemini/skills`、`~/.grok/skills` 中已安装的全局技能（同名优先使用 `~/.agents/skills`），支持软链与 `query` 关键词过滤。
- `skills_read`：读取指定 skill 的完整 `SKILL.md` 及附属文件清单。
- `skills_read_resource`：读取 skill 目录内的具体资源文件（`references/*`、`scripts/*` 等），内置路径穿越与软链逃逸拦截。

### 3. 长程规划与断点续跑（`planner` · 6 个，融合 Superpowers + Beads）
- `plan_workflow_guide`：内置 Superpowers x Beads 长程闭环、四阶段系统排错与跨会话续跑 SOP。
- `plan_create`：创建持久化 DAG 任务图（按项目绝对路径哈希隔离存储在 `~/.dev-bridge-mcp/plans/<folder>-<hash>/`，多项目共用零干扰），支持多级任务、`depends_on` 依赖环检测、目标文件、验收标准与验证命令。
- `plan_add_tasks`：执行中途发现新 Bug 或技术债时随手挂入任务图，避免遗漏。
- `plan_next_ready`：自动计算当前前置依赖已满足、可立即执行的无阻塞任务，并注入「根目标 → 父任务 → 当前任务」血缘上下文防跑偏。
- `plan_update_task`：流转任务状态、记录决策笔记与 commit SHA，**内置验收门禁（标记 `done` 时必须提供真实测试/构建验证证据 `evidence`）**。
- `plan_checkpoint`：生成紧凑交接快照（支持按 `cwd` 过滤当前项目计划或跨项目全局检索），跨会话或上下文压缩后一次调用即可原地续跑。

### 4. 通用 Git 协同（`git` · 7 个，不区分 GitHub / GitLab / Gitea / SSH / HTTPS）
- `git_status_summary`、`git_commit`、`git_push`（保护分支防强推）、`git_pull`、`git_clone`、`git_branch_op`（分支/stash）、`git_pr_create`（自动识别 `gh` / `glab`）。

### 5. 项目自检、联网与回环端口执行（`runner` · 5 个）
- `env_doctor`（含 `gh` 与 `skills_dir` 自检）、`workspace_discover`（技术栈/scripts/Makefile/`.env` 变量名摸底）、`project_run_script`、`package_install`、`cmd_exec`（默认白名单含 `gh` / `glab` / `node` / `python3` / `docker` / `ego-browser` 等）。

### 6. 本地开发服务托管与就绪探活（`process` · 5 个）
- `proc_start`、`proc_logs`、`proc_stop`、`port_check`、`proc_wait_port`。

### 7. 免密 SSH 运维与部署（`ssh` · 3 个）
- `ssh_list_hosts`、`ssh_exec`（`BatchMode=yes` + 危险命令拦截）、`ssh_sync`（`rsync`）。

### 8. 外部系统 HTTP 与产物下载（`http` · 3 个）
- `http_list_services`、`http_request`（`env:`/`keychain:` 鉴权注入 + 自动脱敏）、`http_download`（原子落盘 + SHA-256 校验）。

### 9. 数据库只读排查（`db` · 2 个）
- `db_schema`、`db_query`（默认只读，硬拦截写操作与 DDL）。

### 10. 本地 Docker 与 Compose 编排（`docker` · 3 个）
- `docker_ps`、`docker_logs`、`docker_compose`。
