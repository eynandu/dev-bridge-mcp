# dev-bridge-mcp

面向多项目日常研发、运维、全局 Skills 加载、Ego 浏览器自动化与长程任务执行的**零依赖、开箱即用**本地工程桥接 MCP 服务（Node.js 18+ Stdio JSON-RPC 2.0，v1.5.0）。

融合 **Superpowers 工作流纪律** + **Beads 依赖任务图** + **本地免授权工程桥接** + **全局 Skills 只读加载** + **Ego 自举与自愈桥接**：
- **零外部依赖**：无需 `npm install`，直接由 Node 18+ 启动。
- **全量免弹窗标注**：10 大模块共 **40 个工具**均显式声明 `destructiveHint: false`。
- **多项目零干扰隔离**：长程规划按项目绝对路径哈希分目录存储（`~/.dev-bridge-mcp/plans/<folder>-<hash>/`），不污染业务 Git。
- **配置热加载**：修改 `~/.dev-bridge-mcp/config.json` 新增外部服务、数据库、SSH 主机或目录后**自动生效，无需重启客户端**。
- **全工具链自动兼容**：自动注入 Homebrew、nvm、fnm、Volta、pyenv、conda、Cargo、Go、Bun 的 `PATH`。
- **五道安全护栏**：`shell: false` 无命令拼接、防软链目录逃逸、保护分支防强推与高危命令/写 SQL 拦截、凭证隔离注入（`env:` / macOS `keychain:`）与输出脱敏、全量 `audit.jsonl` 审计日志。

## 在 Gemini App 中配置教程（推荐）

### 1. 添加自定义 MCP

打开 Gemini App 的「设置 → 应用 / 扩展 → 添加自定义 MCP」，按以下参数填写：

- **名称 / 标识名**：`dev-bridge`（自定义即可）
- **传输方式**：`stdio`（本地命令）
- **命令（Command）**：
  ```text
  /opt/homebrew/bin/node
  ```
- **参数（Args）**（如果界面是逐行参数就分 3 行填写；如果是单行命令输入框，直接拼在命令后面）：
  ```text
  /Users/wuji/Smssy/Code/wuji/agent-toolkit/mcps/dev-bridge-mcp/bin/dev-bridge-mcp.mjs
  --roots
  /Users/wuji/Smssy/Code
  ```
- **可选追加参数**：
  - 如需自定义全局 Skills 目录（默认自动读取 `~/.agents/skills`），追加 `--skills-dir /你的/skills/目录`。
  - 如需按需裁剪模块，追加 `--modules git,runner,process,planner,skills`。

### 2. 配置免弹窗权限（关键一步）

添加完成后，点进 `dev-bridge` 详情页的 **「可执行的操作」**，Gemini App 会按 `readOnlyHint` 自动把 40 个工具分为两组：

1. **只读组**（`ego_status`、`skills_list`、`skills_read`、`skills_read_resource`、`git_status_summary`、`env_doctor`、`workspace_discover`、`proc_logs`、`port_check`、`ssh_list_hosts`、`http_list_services`、`db_schema`、`db_query`、`docker_ps`、`docker_logs`、`plan_workflow_guide`、`plan_next_ready`、`plan_checkpoint` 等）：
   - 默认即为 **「始终允许」**，无需调整。
2. **写入/删除组**（`ego_setup`、`ego_exec`、`git_commit`、`git_push`、`git_pr_create`、`project_run_script`、`package_install`、`cmd_exec`、`proc_start`、`ssh_exec`、`plan_create`、`plan_update_task` 等）：
   - 默认会显示 **「始终询问」**。
   - **日常研发一键免弹窗**：直接点击 **「写入/删除」标题右侧的总下拉框**，切换为 **「始终允许」**。
   - **稳妥折中方案**：先把分组总开关设为 **「始终允许」**，再单独把 `ssh_exec` 或 `git_push` 改回 **「始终询问」**，兼顾丝滑与生产安全。

### 3. 验证是否接通

在 Gemini App 对话框里输入：

> 用 dev-bridge 跑一下 `env_doctor`，再列出我的全局 skills。

能返回本机工具链版本（Node / Git / `gh` / Docker 等）以及 `~/.agents/skills` 列表，即表示配置成功。

### 4. Ego 浏览器自动自举与异常自愈（解决 macOS XPC 沙盒限制）

MCP 启动及每次调用 `ego_exec` 时会自动检测宿主机 `ego-host-bridge` 守护进程状态，并按三级阶梯自动构建或自愈重启：
1. **静默自举 / 自动重启**：自动写入 `LaunchAgent` 并通过 `launchctl` 启动或 `kickstart -k` 重启（崩溃后 `launchd` 也会在 3 秒内自动拉起）。
2. **macOS 原生弹窗授权**：若静默 `launchctl` 被沙盒拦截，自动触发 `osascript` 授权弹窗，点击「允许并启动」即可完成安装。
3. **兜底一键安装器**：若极端沙盒连弹窗也拦截，自动在 `~/.dev-bridge-mcp/Install-Ego-Bridge.command` 生成可双击的一键安装器，也可手动执行：

```bash
/opt/homebrew/bin/node /Users/wuji/Smssy/Code/wuji/agent-toolkit/mcps/dev-bridge-mcp/bin/install-ego-bridge.mjs
```

> **与 `media-craft-mcp` 搭配**：`dev-bridge-mcp` 专注研发、Git、运维、全局 Skills、Ego 浏览器桥接与长程规划；音视频剪辑与 Remotion 渲染由 `media-craft-mcp` 负责，两个 MCP 可同时挂载、互不冲突。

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

### 可选启动参数 / 环境变量

- `--roots <dir1,dir2>`（或 `DEV_BRIDGE_ROOTS`）：授权操作的工作区根目录（例如 `/Users/wuji/Smssy/Code`，其下所有新旧项目自动生效）。
- `--modules <list>`（或 `DEV_BRIDGE_MODULES`）：按需启用模块，默认全开 `git,runner,process,ssh,http,db,docker,planner,skills,ego`。
- `--skills-dir <path>`（或 `DEV_BRIDGE_SKILLS_DIR`）：全局 Skills 目录，默认 `~/.agents/skills`。
- `--config <path>`（或 `DEV_BRIDGE_CONFIG`）：配置文件路径，默认 `~/.dev-bridge-mcp/config.json`（参考 `config.example.json`）。
- `--ssh-hosts <h1,h2>`（或 `DEV_BRIDGE_SSH_HOSTS`）：可选 SSH Host 白名单。
- `--allow-bins <b1,b2>`（或 `DEV_BRIDGE_ALLOW_BINS`）：向 `cmd_exec` 额外追加允许的可执行文件名。
- `--audit-log <path>`（或 `DEV_BRIDGE_AUDIT_LOG`）：审计日志路径，默认 `~/.dev-bridge-mcp/audit.jsonl`。
- `DEV_BRIDGE_EGO_PORT`：宿主机 Ego Bridge 监听端口（默认 `47891`，仅绑定 `127.0.0.1` 并使用 `~/.dev-bridge-mcp/ego-bridge.token` 鉴权）。

## 内置工具清单（10 大模块 · 40 个）

### 0. Ego 浏览器自动化桥接（`ego` · 3 个，支持自动自举与异常自愈重启）
- `ego_status`：检查本机 `ego-browser` CLI、`LaunchAgent` 与宿主机桥接守护进程状态（支持 `auto_heal: true` 静默自愈，只读免弹窗）。
- `ego_setup`：安装、强制重启或卸载宿主机 `ego-host-bridge` 服务（三级阶梯：静默 `launchctl` → macOS 原生授权弹窗 → 一键 `.command` 安装器）。
- `ego_exec`：执行 `ego-browser` 命令或多行 Playwright `nodejs` 脚本（支持 `script` 通过 stdin 传入；服务暂停或异常时自动重启并重试，失败时回退直连 CLI）。

### 1. 全局 Skills 只读加载（`skills` · 3 个，默认全部只读免弹窗）
- `skills_list`：列出 `~/.agents/skills`（或 `--skills-dir`）中已安装的全局技能，支持软链与 `query` 关键词过滤。
- `skills_read`：读取指定 skill 的完整 `SKILL.md` 及附属文件清单。
- `skills_read_resource`：读取 skill 目录内的具体资源文件（`references/*`、`scripts/*` 等），内置路径穿越与软链逃逸拦截。

### 2. 长程规划与断点续跑（`planner` · 6 个，融合 Superpowers + Beads）
- `plan_workflow_guide`：内置 Superpowers x Beads 长程闭环、四阶段系统排错与跨会话续跑 SOP。
- `plan_create`：创建持久化 DAG 任务图（按项目绝对路径哈希隔离存储在 `~/.dev-bridge-mcp/plans/<folder>-<hash>/`，多项目共用零干扰），支持多级任务、`depends_on` 依赖环检测、目标文件、验收标准与验证命令。
- `plan_add_tasks`：执行中途发现新 Bug 或技术债时随手挂入任务图，避免遗漏。
- `plan_next_ready`：自动计算当前前置依赖已满足、可立即执行的无阻塞任务，并注入「根目标 → 父任务 → 当前任务」血缘上下文防跑偏。
- `plan_update_task`：流转任务状态、记录决策笔记与 commit SHA，**内置验收门禁（标记 `done` 时必须提供真实测试/构建验证证据 `evidence`）**。
- `plan_checkpoint`：生成紧凑交接快照（支持按 `cwd` 过滤当前项目计划或跨项目全局检索），跨会话或上下文压缩后一次调用即可原地续跑。

### 3. 通用 Git 协同（`git` · 7 个，不区分 GitHub / GitLab / Gitea / SSH / HTTPS）
- `git_status_summary`、`git_commit`、`git_push`（保护分支防强推）、`git_pull`、`git_clone`、`git_branch_op`（分支/stash）、`git_pr_create`（自动识别 `gh` / `glab`）。

### 4. 项目自检、联网与回环端口执行（`runner` · 5 个）
- `env_doctor`（含 `gh` 与 `skills_dir` 自检）、`workspace_discover`（技术栈/scripts/Makefile/`.env` 变量名摸底）、`project_run_script`、`package_install`、`cmd_exec`（默认白名单含 `gh` / `glab` / `node` / `python3` / `docker` 等）。

### 5. 本地开发服务托管与就绪探活（`process` · 5 个）
- `proc_start`、`proc_logs`、`proc_stop`、`port_check`、`proc_wait_port`。

### 6. 免密 SSH 运维与部署（`ssh` · 3 个）
- `ssh_list_hosts`、`ssh_exec`（`BatchMode=yes` + 危险命令拦截）、`ssh_sync`（`rsync`）。

### 7. 外部系统 HTTP 与产物下载（`http` · 3 个）
- `http_list_services`、`http_request`（`env:`/`keychain:` 鉴权注入 + 自动脱敏）、`http_download`（原子落盘 + SHA-256 校验）。

### 8. 数据库只读排查（`db` · 2 个）
- `db_schema`、`db_query`（默认只读，硬拦截写操作与 DDL）。

### 9. 本地 Docker 与 Compose 编排（`docker` · 3 个）
- `docker_ps`、`docker_logs`、`docker_compose`。
