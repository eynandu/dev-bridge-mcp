# Best Practices & Troubleshooting

## 1. Scheduling Long-Running Tasks (Short Wait vs. Async Jobs)

| Expected Duration | Recommended Tool | Why & How |
| --- | --- | --- |
| **1–5 minutes** | `proc_wait` | Polls local or SSH logs / PIDs in-turn (default `35s`, capped at `50s` to stay safely below 60s MCP client timeouts). Returns `ok: true, status: "pending"` with latest log tail so the model can keep polling without ending the turn. |
| **5 min – hours** | `job_submit` / `job_status` / `job_cancel` | Runs detached from the MCP server and chat session; persists state to `~/.dev-bridge-mcp/jobs/`. Supports local & SSH jobs, `max_runtime_sec`, `attach_pid`, `planner` auto-notes, and OS/Webhook completion alerts (Feishu, Slack, Discord, generic JSON). |
| **Uncertain** | `job_submit` + `proc_wait(job_id=...)` | Submit persistently first, then watch for 35–45s; if it finishes quickly you verify immediately, otherwise hand off to background completion notifications. |

## 2. Preventing False "Disconnected" Assumptions Across Context Compaction

In AI clients with deferred tool loading (such as Gemini App), context compaction clears previously expanded tool schemas. Adding a short rule to your client instructions/memory prevents models from falling back to sandboxed prompts:

```text
After context compaction or across turns, always probe dev-bridge-mcp live first before assuming it is unavailable; never fall back to a prompted local shell if dev-bridge-mcp is online.
```

## 3. Troubleshooting

| Symptom | Root Cause | Fix |
| --- | --- | --- |
| **New tools or parameters don't appear after upgrading** | Some clients cache `tools/list` schema at connector creation time | Delete and re-add the connector when tool names/parameters change (restarting is enough for internal bug fixes). |
| **macOS sandbox blocks `ego-browser` / `lark-cli` / `colab` (XPC or Keychain errors)** | GUI app child processes are isolated by macOS Seatbelt | Run `npm run install:ego-bridge` once in Terminal (or pass `--with-ego` to `npm run setup:remote`). |
| **macOS `gh` reports `x509: OSStatus -26276` or HTTP 401** | Keychain inaccessible inside sandboxed child | System CA bundle is auto-injected; for 401 run `gh auth login -h github.com --insecure-storage`. |
| **Windows 11 SSH multi-command fails with `&&`** | Default Windows OpenSSH remote shell is often PowerShell 5.1 | Use `;` as statement separator for remote PowerShell 5.1 commands. |
| **Windows 11 `ssh_sync` or `colab`** | Windows lacks `rsync` by default; `colab` CLI targets Linux/macOS | Install Git Bash/MSYS2 `rsync` or use `scp`; run `colab` via WSL2. |
| **OAuth authorize returns `invalid_client` (`Unknown client_id`)** | An old manual `dev-bridge-http` process is still bound to port `47892` | Stop the foreground process (`pkill -f dev-bridge-http.mjs` or close the terminal), then run `npm run setup:remote -- restart`. |
| **`cloudflared` logs `TCP Connectivity ... port 7844 FAIL`** | Local firewall blocks outbound TCP 7844, while UDP QUIC succeeds | Ensure `protocol: quic` is set in `~/.cloudflared/config.yml` (set automatically by `npm run setup:remote`). |
| **Old chat session doesn't see newly re-authorized Remote MCP** | Clients bind connector tokens at session creation time | Mention `@Dev-Bridge-Mcp` in the chat to re-attach, or start a new chat. With v1.13.0 stateless HMAC tokens, restarts no longer invalidate authorization. |
