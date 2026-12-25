# Tools & CLI Reference (12 Modules · 47 Tools)

> **Core built-in modules** (`cdp`, `skills`, `planner`, `git`, `runner`, `process`, `jobs`, `ssh`, `http`, `db`, `docker`) require **Node.js 18+ only**. Optional integrations (`ego-browser`, `lark-cli`, `cua-driver`, `colab`) are detected automatically and never required.
>
> All 47 tools explicitly set `destructiveHint: false` and enforce the five guardrails documented in [`SECURITY.md`](../SECURITY.md).

## Built-in Tool Modules

| Module | Count | Tools & Capabilities |
| --- | --- | --- |
| `cdp` | 3 | `cdp_status`, `cdp_launch`, `cdp_exec`: Zero-dependency Chrome/Edge/Brave/Chromium CDP engine with isolated persistent `--user-data-dir` (Chrome 136+ compatible). Supports `tabs`, `new_tab`, `close_tab`, `goto`, `eval`, `text`, `snapshot`, `click`, `fill`, `screenshot`, and raw CDP commands, plus exposes `ws_endpoint`. |
| `ego` | 3 | `ego_status`, `ego_setup`, `ego_exec` (optional): Controls `ego-browser` with real browser sessions via the macOS host-bridge daemon; gracefully points to built-in `cdp_*` if not installed. |
| `skills` | 3 | `skills_list`, `skills_read`, `skills_read_resource`: Scans and deduplicates 5 global skills directories (`~/.agents/skills` first, then `.codex`, `.claude`, `.gemini`, `.grok`) with path-traversal and symlink-escape protection. |
| `planner` | 6 | `plan_workflow_guide`, `plan_create`, `plan_add_tasks`, `plan_next_ready`, `plan_update_task`, `plan_checkpoint`: Project-isolated DAG task planner (`~/.dev-bridge-mcp/plans/<folder>-<hash>/`) with cycle detection and verification evidence gates. |
| `git` | 7 | `git_status_summary`, `git_commit`, `git_push` (blocks force-push on protected branches), `git_pull`, `git_clone`, `git_branch_op`, `git_pr_create` (GitHub `gh` / GitLab `glab`). |
| `runner` | 5 | `env_doctor`, `workspace_discover`, `project_run_script`, `package_install`, `cmd_exec` (`shell: false`, explicit executable allowlist). |
| `process` | 6 | `proc_start`, `proc_logs`, `proc_stop`, `port_check` (`lsof` on macOS/Linux, `netstat` on Windows), `proc_wait_port`, `proc_wait` (in-turn short polling up to 50s for local/SSH logs & PIDs). |
| `jobs` | 3 | `job_submit`, `job_status`, `job_cancel`: Detached persistent async job runner (5 min to multi-hour builds, training, renders, SSH batches) surviving MCP/client restarts, with OS/Webhook notifications and `planner` auto-sync. |
| `ssh` | 3 | `ssh_list_hosts`, `ssh_exec` (`BatchMode=yes`, automatic `-`/`_` alias matching, destructive command guard), `ssh_sync` (`rsync`). |
| `http` | 3 | `http_list_services`, `http_request` (`env:` / macOS `keychain:` auth injection & redaction), `http_download` (atomic write + optional SHA-256 verification). |
| `db` | 2 | `db_schema`, `db_query` (strictly read-only SQL; blocks writes & DDL). |
| `docker` | 3 | `docker_ps`, `docker_logs`, `docker_compose` (safe lifecycle commands). |

## CLI Flags & Environment Variables

| CLI Flag | Environment Variable | Description & Default |
| --- | --- | --- |
| `--roots <dir1,dir2>` | `DEV_BRIDGE_ROOTS` | Comma-separated allowed workspace root directories |
| `--modules <list>` | `DEV_BRIDGE_MODULES` | Enabled modules (default: all 12) |
| `--skills-dirs <d1,d2>` | `DEV_BRIDGE_SKILLS_DIRS` | Priority-ordered global skills directories |
| `--config <path>` | `DEV_BRIDGE_CONFIG` | Hot-reloaded config file (default: `~/.dev-bridge-mcp/config.json`) |
| `--ssh-hosts <h1,h2>` | `DEV_BRIDGE_SSH_HOSTS` | Optional SSH host allowlist |
| `--allow-bins <b1,b2>` | `DEV_BRIDGE_ALLOW_BINS` | Extra executables to add to `cmd_exec` allowlist |
| `--audit-log <path>` | `DEV_BRIDGE_AUDIT_LOG` | Audit log path (default: `~/.dev-bridge-mcp/audit.jsonl`) |
| — | `DEV_BRIDGE_PLANS_DIR` | Planner storage dir (default: `~/.dev-bridge-mcp/plans`) |
| — | `DEV_BRIDGE_JOBS_DIR` | Persistent jobs ledger dir (default: `~/.dev-bridge-mcp/jobs`) |
| — | `DEV_BRIDGE_CDP_PORT` | Chrome/Edge CDP port (default: `9222`) |
| — | `DEV_BRIDGE_CDP_PROFILE_DIR` | Isolated Chrome/Edge CDP profile dir |
| — | `DEV_BRIDGE_EGO_PORT` | macOS host-bridge port (default: `47891`) |
| — | `DEV_BRIDGE_EGO_AUTO_BOOTSTRAP` | Set to `0` to disable automatic host-bridge bootstrap |
| `--host <addr>` | `DEV_BRIDGE_HTTP_HOST` | Remote HTTP bind address (default: `127.0.0.1`) |
| `--port <num>` | `DEV_BRIDGE_HTTP_PORT` | Remote HTTP port (default: `47892`) |
| `--client-id <id>` | `DEV_BRIDGE_OAUTH_CLIENT_ID` | Remote HTTP OAuth 2.0 Client ID |
| `--client-secret <sec>` | `DEV_BRIDGE_OAUTH_CLIENT_SECRET` | Remote HTTP OAuth 2.0 Client Secret |
| `--auth-token <tok>` | `DEV_BRIDGE_HTTP_TOKEN` | Static Bearer / Secret Path token (auto-generated if OAuth unset) |
| `--no-auth` | `DEV_BRIDGE_HTTP_NO_AUTH` | Set `1` to disable HTTP auth (local-only debug; never use with tunnels) |
