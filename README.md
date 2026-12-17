# dev-bridge-mcp

面向多项目日常开发、运维与长程任务执行的**零依赖、开箱即用**本地工程桥接 MCP 服务（Node.js 18+ Stdio JSON-RPC 2.0，v1.2.0）。

融合 **Superpowers 工作流纪律** + **Beads 依赖任务图** + **本地免授权工程桥接**：
- **零外部依赖**：无需 `npm install`，直接由 Node 18+ 启动。
- **全量免弹窗标注**：8 大模块共 **34 个工具**均显式声明 `destructiveHint: false`。
- **配置热加载**：修改 `~/.dev-bridge-mcp/config.json` 新增外部服务、数据库、SSH 主机或目录后**自动生效，无需重启客户端**。
- **全工具链自动兼容**：自动注入 Homebrew、nvm、fnm、Volta、pyenv、conda、Cargo、Go、Bun 的 `PATH`。
- **五道安全护栏**：`shell: false` 无命令拼接、防软链目录逃逸、保护分支防强推与高危命令/写 SQL 拦截、凭证隔离注入（`env:` / macOS `keychain:`）与输出脱敏、全量 `audit.jsonl` 审计日志。

## 零配置快速接入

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
- `--modules <list>`（或 `DEV_BRIDGE_MODULES`）：按需启用模块，默认全开 `git,runner,process,ssh,http,db,docker,planner`。
- `--config <path>`（或 `DEV_BRIDGE_CONFIG`）：配置文件路径，默认 `~/.dev-bridge-mcp/config.json`（参考 `config.example.json`）。
- `--ssh-hosts <h1,h2>`（或 `DEV_BRIDGE_SSH_HOSTS`）：可选 SSH Host 白名单。
- `--allow-bins <b1,b2>`（或 `DEV_BRIDGE_ALLOW_BINS`）：向 `cmd_exec` 额外追加允许的可执行文件名。
- `--audit-log <path>`（或 `DEV_BRIDGE_AUDIT_LOG`）：审计日志路径，默认 `~/.dev-bridge-mcp/audit.jsonl`。

## 内置工具清单（8 大模块 · 34 个）

### 1. 长程规划与断点续跑（`planner` · 6 个，融合 Superpowers + Beads）
- `plan_workflow_guide`：内置 Superpowers x Beads 长程闭环、四阶段系统排错与跨会话续跑 SOP。
- `plan_create`：创建持久化 DAG 任务图（按项目绝对路径哈希隔离存储在 `~/.dev-bridge-mcp/plans/<folder>-<hash>/`，多项目共用零干扰、不污染业务 Git），支持多级任务、`depends_on` 依赖环检测、目标文件、验收标准与验证命令。
- `plan_add_tasks`：执行中途发现新 Bug 或技术债时随手挂入任务图，避免遗漏。
- `plan_next_ready`：自动计算当前前置依赖已满足、可立即执行的无阻塞任务，并注入「根目标 → 父任务 → 当前任务」血缘上下文防跑偏。
- `plan_update_task`：流转任务状态、记录决策笔记与 commit SHA，**内置验收门禁（标记 `done` 时必须提供真实测试/构建验证证据 `evidence`）**。
- `plan_checkpoint`：生成紧凑交接快照（支持按 `cwd` 过滤当前项目计划或跨项目全局检索），跨会话或上下文压缩后一次调用即可原地续跑。

### 2. 通用 Git 协同（`git` · 7 个，不区分 GitHub / GitLab / Gitea / SSH / HTTPS）
- `git_status_summary`、`git_commit`、`git_push`（保护分支防强推）、`git_pull`、`git_clone`、`git_branch_op`（分支/stash）、`git_pr_create`（自动识别 `gh` / `glab`）。

### 3. 项目自检、联网与回环端口执行（`runner` · 5 个）
- `env_doctor`、`workspace_discover`（技术栈/scripts/Makefile/`.env` 变量名摸底）、`project_run_script`、`package_install`、`cmd_exec`。

### 4. 本地开发服务托管与就绪探活（`process` · 5 个）
- `proc_start`、`proc_logs`、`proc_stop`、`port_check`、`proc_wait_port`。

### 5. 免密 SSH 运维与部署（`ssh` · 3 个）
- `ssh_list_hosts`、`ssh_exec`（`BatchMode=yes` + 危险命令拦截）、`ssh_sync`（`rsync`）。

### 6. 外部系统 HTTP 与产物下载（`http` · 3 个）
- `http_list_services`、`http_request`（`env:`/`keychain:` 鉴权注入 + 自动脱敏）、`http_download`（原子落盘 + SHA-256 校验）。

### 7. 数据库只读排查（`db` · 2 个）
- `db_schema`、`db_query`（默认只读，硬拦截写操作与 DDL）。

### 8. 本地 Docker 与 Compose 编排（`docker` · 3 个）
- `docker_ps`、`docker_logs`、`docker_compose`。
