# dev-bridge-mcp

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

面向 **macOS / Windows 11 / Linux** 多项目日常研发、运维、内置 Chrome/Edge CDP 浏览器自动化、多目录全局 Skills 加载与长程异步任务托管的**零依赖、开箱即用**本地工程桥接 MCP 服务（Node.js 18+ Stdio JSON-RPC 2.0，v1.11.1）。

融合 **Superpowers 工作流纪律** + **Beads 依赖任务图** + **内置 Chrome/Edge CDP 引擎** + **本地免弹窗工程桥接** + **多目录全局 Skills 加载**：
- **零外部依赖**：无需 `npm install`，只要有 Node.js 18+ 即可直接启动；`ego-browser` / `lark-cli` / `cua-driver` / `colab` 均为**可选集成**，未安装不影响任何核心功能。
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

## 客户端集成配置

### 1. Gemini App（macOS / Windows）

1. 点击左下角 **Settings（设置）** → **Personal Intelligence** → **Connected Apps → Manage**。
2. 切到 **Connectors** 页签，点击右上角 **`+ Custom`**，保持选中 **`Local MCP`**。
3. 填写参数（**Command 必须使用 `node` 绝对路径**）：
   - **Name**：`dev-bridge-mcp`
   - **Description**：`跨平台本地工程桥接 MCP（Git、终端、SSH、Docker、数据库、多目录 Skills、宿主机桥接与长程规划）`
   - **Command（macOS Apple Silicon）**：
     ```text
     /opt/homebrew/bin/node /path/to/dev-bridge-mcp/bin/dev-bridge-mcp.mjs --roots /path/to/your/workspace
     ```
     > Intel Mac 请将 `/opt/homebrew/bin/node` 改为 `/usr/local/bin/node`。
   - **Command（Windows 11）**：
     ```text
     "C:\Program Files\nodejs\node.exe" C:\path\to\dev-bridge-mcp\bin\dev-bridge-mcp.mjs --roots C:\Users\<you>\Code
     ```
   - **务必勾选 `Allow full file access`**：否则无法读取全局 skills 目录、`~/.ssh/config` 与 `~/.dev-bridge-mcp/config.json`。
4. **免弹窗权限设置**：连接完成后进入 `dev-bridge-mcp` 权限页，只读组默认「始终允许」；将「写入/删除」分组总开关改为 **「始终允许（Always allow）」** 即可实现日常零弹窗（也可单独将 `ssh_exec` / `git_push` 保留为「始终询问」）。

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

> **关于定时任务（Scheduled Actions）的架构建议**：由于云端/后台定时触发轮次经常不自动挂载本地 MCP，耗时超过 10 分钟的重任务更推荐采用 `job_submit` + `notifications.webhookUrl`（或由远端脚本将摘要推送至云端文档/仓库，再由定时任务读取验收），彻底解耦本地连接状态。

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

---

## License

[MIT](./LICENSE)
