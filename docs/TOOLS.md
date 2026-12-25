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

## 1. One-Click Remote Setup CLI (`setup:remote` / `dev-bridge-setup`)

Usage: `npm run setup:remote -- [install|status|restart|uninstall|help] [options]`

> Note: The `--` separator is required when invoking via `npm run` so npm forwards flags (such as `--port` and `--roots`) to the setup script instead of consuming them itself. Running `npm run setup:remote` with no flags launches the interactive wizard.

### Subcommands

- `install` (default): Configures OS auto-start daemons (macOS `LaunchAgent`, Windows 11 Scheduled Task, Linux `systemd --user`) and optional Cloudflare Named Tunnel.
- `status`: Checks running daemon status and queries local `/health`.
- `restart`: Restarts HTTP server and tunnel daemons cleanly (stateless OAuth tokens remain valid).
- `uninstall`: Stops and removes all generated auto-start services and launcher scripts.
- `help`: Prints CLI usage.

### Setup Options

| CLI Flag | Default | Description |
| --- | --- | --- |
| `--roots <dir1,dir2>` | User home (`~`) | Comma-separated allowed workspace root directories |
| `--port <num>` | `47892` | Local loopback HTTP port |
| `--host <addr>` | `127.0.0.1` | Bind address (loopback only by default) |
| `--ssh-hosts <h1,h2>` | None (unrestricted) | Optional comma-separated SSH Host allowlist from `~/.ssh/config` |
| `--client-id <id>` | `dev-bridge-<os>` | OAuth 2.0 Client ID (e.g. `dev-bridge-mac`, `dev-bridge-win`) |
| `--client-secret <sec>` | Auto-generated `dbm_...` | OAuth 2.0 Client Secret & stateless HMAC-SHA256 signing key |
| `--domain <hostname>` | None (local-only) | Optional Cloudflare custom domain (auto-creates/reuses Named Tunnel + DNS route) |
| `--tunnel <name>` | `dev-bridge-<os>` | Cloudflare Named Tunnel name (used when `--domain` is set) |
| `--with-ego` | `false` | (macOS only) Also install `ego-host-bridge` LaunchAgent |
| `--dry-run` | `false` | Preview generated service/tunnel files without modifying the OS |
| `-y`, `--yes` | `false` | Non-interactive mode; accept CLI flags and defaults without prompting |
| `-h`, `--help` | `false` | Show CLI help |

## 2. Local Stdio (`dev-bridge-mcp`) & Shared Core Parameters

Applies to both **Local Stdio** (`bin/dev-bridge-mcp.mjs`) and **Remote HTTP** (`bin/dev-bridge-http.mjs`). Both `--flag value` and `--flag=value` syntax are supported.

| CLI Flag | Environment Variable | Default | Description |
| --- | --- | --- | --- |
| `--roots` / `--root <d1,d2>` | `DEV_BRIDGE_ROOTS` | `cwd`, `~/Code`, `~/Projects`, OS tmpdir | Comma-separated allowed workspace roots (OS tmpdir is always appended) |
| `--modules <m1,m2>` | `DEV_BRIDGE_MODULES` | All 12 modules | Restrict enabled modules (`git,runner,process,jobs,ssh,http,db,docker,planner,skills,ego,cdp`) |
| `--config <path>` | `DEV_BRIDGE_CONFIG` | `~/.dev-bridge-mcp/config.json` | JSON config file path (**hot-reloaded** on disk change without restarting MCP) |
| `--ssh-hosts <h1,h2>` | `DEV_BRIDGE_SSH_HOSTS` | Unrestricted | Optional SSH Host alias allowlist for `ssh_exec` / `ssh_sync` |
| `--allow-bins <b1,b2>` | `DEV_BRIDGE_ALLOW_BINS` | 40+ built-in dev CLIs | Extra executable names added to the `cmd_exec` allowlist |
| `--skills-dirs` / `--skills-dir <d1,d2>` | `DEV_BRIDGE_SKILLS_DIRS` | `~/.agents`, `.codex`, `.claude`, `.gemini`, `.grok` `skills` | Priority-ordered global skills directories (first wins on duplicate names) |
| `--audit-log <path>` | `DEV_BRIDGE_AUDIT_LOG` | `~/.dev-bridge-mcp/audit.jsonl` | Structured JSONL audit log path |
| — | `DEV_BRIDGE_PLANS_DIR` | `~/.dev-bridge-mcp/plans` | Persistent DAG planner storage directory |
| — | `DEV_BRIDGE_JOBS_DIR` | `~/.dev-bridge-mcp/jobs` | Detached async jobs ledger and log directory |
| — | `DEV_BRIDGE_CDP_PORT` | `9222` | Chrome/Edge CDP debugging port |
| — | `DEV_BRIDGE_CDP_PROFILE_DIR` | `~/.dev-bridge-mcp/chrome-cdp-profile` | Isolated persistent Chrome/Edge CDP profile directory |
| — | `DEV_BRIDGE_EGO_PORT` | `47891` | macOS `ego-host-bridge` local daemon port |
| — | `DEV_BRIDGE_EGO_AUTO_BOOTSTRAP` | `1` (enabled) | Set to `0` to disable automatic `ego-host-bridge` bootstrap |

## 3. Remote HTTP Server Parameters (`dev-bridge-http`)

In addition to all shared core parameters above, `bin/dev-bridge-http.mjs` accepts:

| CLI Flag | Environment Variable | Default | Description |
| --- | --- | --- | --- |
| `--host <addr>` | `DEV_BRIDGE_HTTP_HOST` | `127.0.0.1` | Local HTTP bind address |
| `--port <num>` | `DEV_BRIDGE_HTTP_PORT` | `47892` | Local HTTP port |
| `--client-id <id>` | `DEV_BRIDGE_OAUTH_CLIENT_ID` | Empty | OAuth 2.0 Client ID (enables stateless HMAC-SHA256 OAuth mode; 30d access / 180d refresh) |
| `--client-secret <sec>` | `DEV_BRIDGE_OAUTH_CLIENT_SECRET` | Empty | OAuth 2.0 Client Secret |
| `--auth-token <tok>` | `DEV_BRIDGE_HTTP_TOKEN` | Random token if OAuth unset | Static Bearer / URL path token (`/mcp/<token>`) |
| `--no-auth` | `DEV_BRIDGE_HTTP_NO_AUTH=1` | `false` | Disable HTTP auth (loopback debugging only; never expose via tunnels) |

### Configuration Precedence

`CLI flags` > `Environment variables` > `~/.dev-bridge-mcp/config.json` > `Built-in defaults`.

For day-to-day updates (adding workspace roots, SSH allowlists, HTTP services, or DB aliases), editing `~/.dev-bridge-mcp/config.json` is recommended because changes hot-reload automatically on the next tool call.
