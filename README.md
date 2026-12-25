# dev-bridge-mcp

[![CI](https://github.com/eynandu/dev-bridge-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/eynandu/dev-bridge-mcp/actions/workflows/ci.yml)
[![Follow @eynandu on X](./docs/assets/follow-x.svg)](https://x.com/eynandu)

**English** | [简体中文](./README.zh-CN.md)

A zero-dependency, cross-platform (**macOS / Windows 11 / Linux**) local engineering & ops MCP server (v1.13.0) built specifically for **Gemini App**. Supports both **Cloud MCP** (Streamable HTTP + Stateless OAuth 2.0) and **Local MCP** (Stdio), shipping **12 modules / 47 tools** (Git, SSH, Docker, read-only SQL, Chrome/Edge CDP & `ego-browser`/ego-lite, `cua-driver`, multi-directory global skills, cross-project workspace access, DAG planning, and background command tracking) — all with `destructiveHint: false`.

---

## Why dev-bridge-mcp? (Built for Gemini App)

Gemini App's built-in local environment is heavily sandboxed by design, which creates seven practical friction points for real engineering workflows:

| Gemini App Limitation | What `dev-bridge-mcp` Unlocks |
| --- | --- |
| **Network & loopback blocked by default** (repeated approval prompts for `git push`, `ssh`, `docker`, `curl`, package installs) | Runs allowlisted dev tools directly on your host with full network/loopback access and zero repetitive popups |
| **Isolated sandbox `$HOME`** (cannot read `~/.ssh/config`, SSH keys, Git/`gh` auth, or global skills) | Reuses your real local SSH keys, Git credentials, `gh`/`glab` auth, local databases, and `~/.agents` / `.claude` / `.codex` skills |
| **Connected folders are scoped per-folder** | **Cross-project workspace access**: `--roots` applies recursively to all subdirectories — point it to your parent workspace folder (e.g. `~/Code`) so working in `project-a` can seamlessly access sibling projects like `project-b` (while still blocking everything outside the root) |
| **Browser automation via visual Computer Use is slow & fragile** | Built-in Chrome/Edge **CDP** and optional **ego-browser (ego-lite)** operate directly at the protocol/DOM layer and reuse sessions — far faster and more reliable than screenshot-based Computer Use |
| **Built-in Computer Use cannot drive built-in OS apps & has high latency** | Native **`cua-driver`** allowlist support drives both installed third-party software and **built-in OS apps** directly, with significantly higher efficiency than visual Computer Use |
| **Long-running commands time out in a single turn** | Background process & async job helpers (`proc_wait`, `job_submit`, `job_status`) let you detach heavy commands and poll logs/exit status on demand |
| **Local MCP only works on the current desktop** | **Cloud MCP** mode exposes your **powered-on, online** machine via Cloudflare Tunnel + stateless OAuth 2.0 so Gemini Desktop, Web, Mobile, and Scheduled Actions can call it (auto-recovers after reboot with zero re-auth) |

All 47 tools enforce five built-in guardrails (`shell: false`, symlink-safe workspace confinement, protected-branch & destructive-command blocking, secret redaction, `audit.jsonl` — see [`SECURITY.md`](./SECURITY.md)).

## Highlights

- **Zero External Dependencies**: Pure Node.js >= 18 ESM — no `npm install` required.
- **Built for Gemini App Dual Mode**: Supports both **Cloud MCP** (Desktop, Web, Mobile, Scheduled Actions) and **Local MCP** (offline desktop).
- **High-Efficiency Browser & OS App Automation**: Built-in Chrome/Edge CDP, optional **ego-browser (ego-lite)** host-bridge, and native **`cua-driver`** allowlist support — much faster than visual Computer Use and capable of driving built-in OS apps.
- **Cross-Directory Workspace Access**: Seamlessly access multiple project/data roots configured via `--roots` or hot-reloaded `~/.dev-bridge-mcp/config.json`.
- **Stateless HMAC-SHA256 OAuth 2.0 & 1–2 Command Setup**: Access/refresh tokens survive restarts and reboots; `npm run setup:remote` configures Cloudflare Named Tunnel (`protocol: quic`) and OS auto-start daemons.

---

## Quick Install

```bash
git clone https://github.com/eynandu/dev-bridge-mcp.git
cd dev-bridge-mcp
npm test
```

---

## Architecture

```mermaid
flowchart LR
  subgraph Cloud["Cloud AI Clients"]
    G1["Gemini Desktop / Web / Mobile"]
    G2["Scheduled Actions"]
  end

  subgraph CF["Cloudflare Global Edge"]
    EDGE["Cloudflare Edge POP (Auto HTTPS / TLS 1.3)"]
  end

  subgraph Local["Your Machine (macOS / Windows 11 / Linux · Zero Public Ports)"]
    CFD["cloudflared Daemon (Outbound QUIC Tunnel)"]
    HTTP["dev-bridge-http.mjs (127.0.0.1:47892 only)"]
    GUARD["Stateless OAuth 2.0 + 5 Security Guardrails"]
    TOOLS["12 Modules / 47 Tools"]
  end

  G1 -->|"HTTPS POST /mcp"| EDGE
  G2 -->|"HTTPS POST /mcp"| EDGE
  EDGE <-->|"Outbound Encrypted QUIC"| CFD
  CFD -->|"Loopback Forward"| HTTP
  HTTP --> GUARD
  GUARD --> TOOLS
```

<details>
<summary>View OAuth 2.0 + Streamable HTTP Handshake Sequence</summary>

```mermaid
sequenceDiagram
  autonumber
  participant C as AI Client
  participant CF as Cloudflare Tunnel
  participant S as dev-bridge-http.mjs (127.0.0.1:47892)

  C->>CF: POST /mcp (unauthenticated)
  CF->>S: Forward request
  S-->>C: 401 Unauthorized + WWW-Authenticate (OAuth discovery metadata)
  C->>S: GET /.well-known/oauth-authorization-server
  S-->>C: /oauth/authorize & /oauth/token endpoints
  C->>S: GET /oauth/authorize (client_id + PKCE)
  S-->>C: 302 Redirect with one-time code
  C->>S: POST /oauth/token (code + client_id + client_secret + code_verifier)
  Note over S: timingSafeEqual verify + sign stateless HMAC-SHA256 token (30d)
  S-->>C: 200 OK (access_token + refresh_token)
  C->>S: POST /mcp (Bearer Token: initialize / tools/list / tools/call)
  S-->>C: Structured JSON response + audit.jsonl entry
```

</details>

---

## Gemini App Integration (Cloud MCP & Local MCP Dual Mode)

In Gemini App **Settings → Connectors → `+ Custom`**, the dialog **`Connect to an MCP server`** offers two tabs: **`Cloud MCP`** and **`Local MCP`**. Pick **one** (**do not enable both connectors for `dev-bridge-mcp` at the same time**, as duplicate tool names will conflict):

| Dimension | Mode 1: Cloud MCP (Recommended) | Mode 2: Local MCP (Stdio) |
| --- | --- | --- |
| **Best for** | Desktop + Web + Mobile + Scheduled Actions (requires host PC powered on & online) | Single-machine offline desktop usage |
| **Requirements** | Node.js 18+ & `cloudflared` | Node.js 18+ only |
| **Persistence** | Auto-start OS daemons + stateless OAuth tokens (survives reboots) | Managed by desktop app lifecycle |

### Mode 1: Cloud MCP One-Click Setup (macOS / Windows 11 / Linux)

> **Prerequisite**: `--domain` requires a domain whose DNS is managed by Cloudflare (no domain? See the **Quick Tunnel** option below). Re-running `setup:remote` automatically reuses your existing OAuth `client_secret` so Gemini stays authorized.

1. **Install `cloudflared` and run the one-click setup**:
   - **macOS**:
     ```bash
     brew install cloudflared
     npm run setup:remote -- -y --roots ~/Code --domain <your-domain> --with-ego
     ```
   - **Windows 11 (PowerShell / Terminal)**:
     ```powershell
     winget install --id Cloudflare.cloudflared
     npm run setup:remote -- -y --roots C:\Users\<you>\Code --domain <your-domain>
     ```
     > Automatically creates windowless auto-restarting `.vbs` + `.cmd` launchers in `%USERPROFILE%\.dev-bridge-mcp\` and registers `ONLOGON` Scheduled Tasks (`DevBridgeMcpHttp` & `DevBridgeMcpCloudflared`). Windows has no macOS XPC sandbox, so `--with-ego` is not needed.
   - **Linux**: Install `cloudflared`, then run:
     ```bash
     npm run setup:remote -- -y --roots ~/code --domain <your-domain>
     ```
     > Automatically installs and enables `systemd --user` services.

2. **Complete first-time Cloudflare browser authorization (automatic)**:
   - If `~/.cloudflared/cert.pem` does not exist yet, `setup:remote` automatically runs `cloudflared tunnel login` and opens your browser.
   - Sign in to Cloudflare, select the domain zone matching `--domain`, and click **Authorize**.
   - Return to the terminal — the script automatically creates/reuses the Named Tunnel, binds the DNS CNAME record (`<your-domain>`), writes `~/.cloudflared/dev-bridge-<os>.yml`, and starts both background daemons.

3. **Connect in Gemini App (`Cloud MCP`)**:
   - Open **Settings → Connectors → `+ Custom` → `Cloud MCP`**.
   - Copy the three values **printed at the end of `setup:remote`** (no external OAuth app registration needed — `dev-bridge-http.mjs` is its own self-hosted OAuth 2.0 server):
     - **Server URL**: `https://<your-domain>/mcp` (built from your `--domain`)
     - **Client ID**: e.g. `dev-bridge-mac` / `dev-bridge-win` (auto-assigned or from `--client-id`)
     - **Client secret**: e.g. `dbm_...` (randomly generated by `setup:remote` or from `--client-secret`)
   - Click **Next** and complete the one-time OAuth confirmation.

**Interactive Wizard & Unified Lifecycle Commands (All Platforms)**:
```bash
npm run setup:remote                # Interactive guided setup
npm run setup:remote -- status      # Inspect running daemons & /health
npm run setup:remote -- restart     # Restart cleanly (stateless OAuth stays valid)
npm run setup:remote -- uninstall   # Stop and remove all auto-start services
npm run setup:remote -- --dry-run   # Preview generated configs without modifying OS
```

> **No custom domain? Quick Tunnel**: Run `node ./bin/dev-bridge-http.mjs --port 47892 --roots /path/to/workspace` in terminal 1 (auto-generates a random `/mcp/<token>` secret path) and `cloudflared tunnel --url` targeting local port `47892` in terminal 2.

### Mode 2: Local MCP (Stdio, Zero-Config Offline)

1. Open Gemini **Settings → Connectors → `+ Custom` → `Local MCP`** and fill in all four fields in the dialog:
   - **Name**: `Dev-Bridge-Mcp` (or any display name you prefer)
   - **Description**: `Local engineering & ops bridge (Git, SSH, Docker, DB, CDP, Jobs)`
   - **Command**: Use your absolute `node` path (run `which node` on macOS/Linux or `where.exe node` on Windows if using `nvm`/`fnm`):
     - **macOS (Apple Silicon)**: `/opt/homebrew/bin/node /path/to/dev-bridge-mcp/bin/dev-bridge-mcp.mjs --roots /path/to/workspace` (use `/usr/local/bin/node` on Intel Mac)
     - **Windows 11**: `"C:\Program Files\nodejs\node.exe" C:\path\to\dev-bridge-mcp\bin\dev-bridge-mcp.mjs --roots C:\Users\<you>\Code`
     - **Linux**: `/usr/bin/node /path/to/dev-bridge-mcp/bin/dev-bridge-mcp.mjs --roots /home/<you>/code`
   - **Allow full file access**: Check this box so the server can access paths beyond connected folders (scoped by `--roots`).
2. Click **Next**, then set the connector's Write/Delete permission group to **Always allow** for prompt-free daily use. (macOS only: run `npm run install:ego-bridge` once if using optional sandboxed CLIs like `ego-browser`/`lark-cli`/`colab`.)

---

## Core Parameters

Both `npm run setup:remote -- <flags>` (note the `--` required by `npm`) and local Stdio (`dev-bridge-mcp.mjs`) share these core flags:

| Parameter | Applies To | Default | Purpose |
| --- | --- | --- | --- |
| `--roots <dir1,dir2>` | Remote & Local | `~` (setup) / `cwd`, `~/Code`, `~/Projects` | Allowed workspace root directories (comma-separated, **recursive to all subdirectories**); paths outside are blocked |
| `--domain <hostname>` | `setup:remote` | None (local-only) | Cloudflare custom domain; auto-creates/reuses Named Tunnel & DNS route |
| `--port <num>` | Remote | `47892` | Local loopback HTTP port (`127.0.0.1` only) |
| `--client-id` / `--client-secret` | Remote | `dev-bridge-<os>` / auto `dbm_...` | OAuth 2.0 credentials & stateless HMAC-SHA256 token signing key |
| `--ssh-hosts <h1,h2>` | Remote & Local | Unrestricted | Optional SSH Host allowlist (matches `~/.ssh/config`) |
| `--modules <m1,m2>` | Remote & Local | All 12 modules | Enable only a subset of modules (e.g. `git,runner,ssh,cdp`) |
| `--config <path>` | Remote & Local | `~/.dev-bridge-mcp/config.json` | Hot-reloaded JSON config (edit without restarting MCP) |
| `--with-ego` | `setup:remote` (macOS) | `false` | Also install `ego-host-bridge` LaunchAgent for sandboxed CLIs |

> **Recommended `--roots` layout**: Keep your repositories under one parent directory (e.g. `~/Code` containing `project-a/`, `project-b/`, `shared-data/`) and pass `--roots ~/Code`. Because authorization is recursive, all sibling and nested projects can access each other through MCP even when Gemini App is only focused on a single project folder.

Precedence: `CLI flags > Environment variables > ~/.dev-bridge-mcp/config.json > Defaults`. See [`docs/TOOLS.md`](./docs/TOOLS.md) for the complete list of all flags and environment variables.

---

## Documentation

- [Tools & CLI Reference (12 Modules · 47 Tools)](./docs/TOOLS.md)
- [Best Practices & Troubleshooting](./docs/BEST_PRACTICES.md)
- [Security Model & Vulnerability Reporting](./SECURITY.md)
- [Changelog](./CHANGELOG.md)
- [Contributing Guide](./CONTRIBUTING.md)

## Author

Built by **Eynan Du** — follow updates & AI engineering notes on X (Twitter):

[![Follow @eynandu on X](./docs/assets/follow-x.svg)](https://x.com/eynandu)


