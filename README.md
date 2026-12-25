# dev-bridge-mcp

[![CI](https://github.com/eynandu/dev-bridge-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/eynandu/dev-bridge-mcp/actions/workflows/ci.yml)
[![Follow @eynandu on X](./docs/assets/follow-x.svg)](https://x.com/eynandu)

**English** | [简体中文](./README.zh-CN.md)

**Give Gemini App real access to your local dev environment — without sandbox walls or constant approval popups.**

Connect your Mac, Windows 11, or Linux machine so Gemini can directly use your Git, SSH, Docker, local databases, global Skills, multi-project folders, and fast browser/desktop automation. Zero external dependencies, works offline (**Local MCP**) or remotely (**Cloud MCP** — callable from Web, Mobile, and Scheduled Actions while your PC is online), with five built-in safety guardrails ([`SECURITY.md`](./SECURITY.md)).

---

## Why dev-bridge-mcp?

Gemini App's built-in local environment is heavily sandboxed by design. `dev-bridge-mcp` bridges eight real-world engineering gaps:

| Scenario | Gemini App Built-In | With `dev-bridge-mcp` |
| --- | --- | --- |
| **Network & Dev CLIs** | Blocks network/loopback by default; prompts on every `git push`, `ssh`, `docker`, `curl`, or package install | Runs allowlisted host CLIs with full network/loopback access and zero repetitive popups |
| **Local Dev Environment** | Isolated sandbox `$HOME` cannot see your local Git/`gh` setup, SSH host aliases, or local DBs | Seamlessly reuses your existing local Git/`gh`/`glab`, SSH host config, and local database queries (read-only so data cannot be altered or deleted; never reads private keys and auto-redacts sensitive output) |
| **Global Skills** | Cannot read user-installed global skills outside the sandbox | Scans & loads skills across `~/.agents`, `~/.codex`, `~/.claude`, `~/.gemini`, and `~/.grok` |
| **Cross-Project Access** | Connected folders are isolated per folder | `--roots` applies recursively — point it to a parent folder (e.g. `~/Code`) so sibling projects can access each other |
| **Browser Automation** | Built-in browser control is limited to Gemini's own Chrome channel | Use any local browser automation tool (built-in zero-dependency Chrome/Edge **CDP**, etc.), **especially recommended with `ego-browser` (ego-lite)** *(user-installed)* for fast session reuse |
| **Desktop Apps (Computer Use)** | Built-in Computer Use is limited to third-party apps (cannot drive built-in OS apps) and relies on slower visual clicking | **Recommended with `cua-driver`** *(user-installed, natively allowlisted)* to drive both third-party and **built-in OS apps** cleanly and at much higher speed than built-in Computer Use |
| **Long Commands** | Heavy commands time out in a single turn | Background process & async job polling (`proc_wait`, `job_submit`, `job_status`) detach long tasks and read logs/exit codes on demand |
| **Multi-Device & Schedules** | Local MCP only works on the current desktop | **Cloud MCP** bridges your **powered-on, online** machine to Desktop, Web, Mobile (and other devices signed in with the same account), and Scheduled Actions via Cloudflare Tunnel + stateless OAuth 2.0 |

> **Note on optional integrations**: Built-in Chrome/Edge **CDP** works out of the box with zero extra installs. Optional tools like **`ego-browser` (ego-lite)** and **`cua-driver`** (along with their skills) are installed separately by the user — `dev-bridge-mcp` detects and bridges them automatically once installed.

---

## Quick Start

### Step 1: Clone & Verify (Zero `npm install`)

Requires **Node.js >= 18**:

```bash
git clone https://github.com/eynandu/dev-bridge-mcp.git
cd dev-bridge-mcp
npm test
```

### Step 2: Choose ONE Mode in Gemini App

Open Gemini App **Settings → Personal Intelligence → Connected Apps → `+ Custom`** (`Connect to an MCP server`). Pick **one** tab (**do not enable both Cloud MCP and Local MCP for `dev-bridge-mcp` at the same time**, as duplicate tool names will conflict):

> **Client version note**: Available modes vary by Gemini App version — **some builds only offer `Local MCP`, some only offer `Cloud MCP` (remote server mode), and some offer both**. Simply pick whichever option actually appears in your client dialog.
>
> **Windows quirk**: On both Windows and macOS, always enter via **`Settings → Personal Intelligence → Connected Apps`**. On **Windows**, the custom option (`+ Custom`) may not appear the first time you open `Connected Apps` — click the **Back button in the bottom-left corner** and re-enter `Connected Apps` to make it show up.

| Dimension | Mode 1: Cloud MCP (Recommended) | Mode 2: Local MCP (Offline) |
| --- | --- | --- |
| **Best for** | Desktop + Web + Mobile + Scheduled Actions *(host PC must be powered on & online)* | Single-machine offline desktop usage |
| **Requirements** | Node.js 18+ & `cloudflared` | Node.js 18+ only |
| **Reboot behavior** | Auto-start OS daemons + stateless OAuth tokens *(auto-recovers after reboot, zero re-auth)* | Managed by desktop app lifecycle |

---

### Mode 1: Cloud MCP One-Click Setup (macOS / Windows 11 / Linux)

> **Read before running**:
> 1. **Domain requirement**: `--domain` requires a domain whose DNS is managed by **Cloudflare**. *(No domain? Skip directly to [Quick Tunnel (No Domain)](#quick-tunnel-no-domain) below.)*
> 2. **First-time Cloudflare login (automatic)**: If you have never logged into `cloudflared` on this machine (no `~/.cloudflared/cert.pem`), `setup:remote` will **automatically open your browser** (`cloudflared tunnel login`). Simply sign in to Cloudflare, select the matching domain zone, click **Authorize**, and return to the terminal — the script will automatically create/reuse the Named Tunnel, bind DNS CNAME, write `~/.cloudflared/dev-bridge-<os>.yml`, and start both auto-start daemons.
> 3. **Safe to re-run**: Re-running `setup:remote` automatically reuses your existing OAuth `client_secret`, so active Gemini authorizations stay valid.

#### 1. Install `cloudflared` & Run Setup

> **Quick flag guide**: `--roots` is the workspace root folder Gemini can access (applies recursively to all subdirectories, e.g. `~/Code` holding multiple projects); `--domain` is your custom domain managed by Cloudflare DNS (e.g. `mcp.example.com`; see Quick Tunnel below if you don't have one).

**macOS**:
```bash
brew install cloudflared
npm run setup:remote -- -y --roots ~/Code --domain <your-domain> --with-ego
```

**Windows 11 (PowerShell / Terminal)**:
```powershell
winget install --id Cloudflare.cloudflared
npm run setup:remote -- -y --roots C:\Users\<you>\Code --domain <your-domain>
```
> Creates windowless auto-restarting `.vbs` + `.cmd` launchers in `%USERPROFILE%\.dev-bridge-mcp\` and registers `ONLOGON` Scheduled Tasks (`DevBridgeMcpHttp` & `DevBridgeMcpCloudflared`). Windows does not need `--with-ego`.

**Linux**: Install `cloudflared`, then run:
```bash
npm run setup:remote -- -y --roots ~/code --domain <your-domain>
```
> Installs and enables `systemd --user` services automatically.

#### 2. Connect in Gemini App (`Cloud MCP` Tab)

Open **Settings → Personal Intelligence → Connected Apps → `+ Custom` → `Cloud MCP`** and paste the three values **automatically generated and printed at the end of `setup:remote`** *(no third-party OAuth app registration needed — `dev-bridge-http.mjs` is its own self-hosted OAuth 2.0 server)*:

- **Server URL**: `https://<your-domain>/mcp` *(built from `--domain`)*
- **Client ID**: e.g. `dev-bridge-mac` / `dev-bridge-win` *(auto-assigned or from `--client-id`)*
- **Client secret**: e.g. `dbm_...` *(48-char random key generated by the script or from `--client-secret`)*

Click **Next** and approve the one-time OAuth prompt.

#### Lifecycle Commands (All Platforms)

```bash
npm run setup:remote                # Interactive guided wizard
npm run setup:remote -- status      # Inspect running daemons & /health
npm run setup:remote -- restart     # Smooth restart (OAuth stays valid)
npm run setup:remote -- uninstall   # Stop & remove all auto-start services
npm run setup:remote -- --dry-run   # Preview generated configs without modifying OS
```

#### Quick Tunnel (No Domain)

No Cloudflare domain? Test in 1 minute with two terminals:
1. Terminal 1: `node ./bin/dev-bridge-http.mjs --port 47892 --roots /path/to/workspace` *(prints a random `/mcp/<token>` path)*
2. Terminal 2: `cloudflared tunnel --url` pointing to local port `47892`, then append the printed `/mcp/<token>` to the temporary URL.

---

### Mode 2: Local MCP (Zero-Config Offline)

> **No background daemon or `cloudflared` needed** — just fill in the form below once, and Gemini App will automatically start and stop the local process for you.

1. Open Gemini **Settings → Personal Intelligence → Connected Apps → `+ Custom` → `Local MCP`** and fill in all four fields:
   - **Name**: `Dev-Bridge-MCP` *(or any name you prefer)*
   - **Description**: `Local engineering & ops bridge (Git, SSH, Docker, DB, CDP, Skills)`
   - **Command**: Use your absolute `node` path *(run `which node` on macOS/Linux or `where.exe node` on Windows if using `nvm`/`fnm`)*:
     - **macOS (Apple Silicon)**: `/opt/homebrew/bin/node /path/to/dev-bridge-mcp/bin/dev-bridge-mcp.mjs --roots /path/to/workspace` *(Intel Mac: `/usr/local/bin/node`)*
     - **Windows 11**: `"C:\Program Files\nodejs\node.exe" C:\path\to\dev-bridge-mcp\bin\dev-bridge-mcp.mjs --roots C:\Users\<you>\Code`
     - **Linux**: `/usr/bin/node /path/to/dev-bridge-mcp/bin/dev-bridge-mcp.mjs --roots /home/<you>/code`
   - **Allow full file access**: Check this box so the server can access paths beyond connected folders *(still scoped by `--roots`)*.
2. Click **Next**, then set the connector's Write/Delete group to **Always allow** for prompt-free daily use. *(macOS only: run `npm run install:ego-bridge` once if using optional sandboxed CLIs like `ego-browser`/`lark-cli`/`colab`.)*

---

### Step 3: Recommended — Add a Routing Rule in `Instructions for Gemini`

To make Gemini consistently prefer `dev-bridge-mcp` instead of falling back to the sandboxed terminal, open **Settings → Personal Intelligence → Instructions for Gemini → Manage** and add:

```text
For local engineering & ops tasks (Git, SSH, Docker, local terminals/ports, read-only DB queries, global Skills, Chrome/Edge CDP or ego-browser automation, and background task tracking), always route directly to the Dev-Bridge-MCP connector first. (If cua-driver is installed, use it for desktop/OS app automation instead of visual Computer Use.) Across turns or after context compaction, always check live connector availability rather than assuming it is offline; if the connector is temporarily detached, ask me to re-attach it with @Dev-Bridge-MCP instead of falling back to the sandboxed terminal.
```

> **Tip**: If a brand-new chat does not automatically trigger the connector, simply type **`@Dev-Bridge-MCP`** (or whatever custom name you gave it) in your message to attach and wake it immediately.

---

## Core Parameters

Both `npm run setup:remote -- <flags>` *(the `--` separator is required by `npm`)* and Local MCP (`dev-bridge-mcp.mjs`) share these core flags:

| Parameter | Applies To | Default | Purpose |
| --- | --- | --- | --- |
| `--roots <dir1,dir2>` | Cloud & Local | `~` (setup) / `cwd`, `~/Code`, `~/Projects` | Allowed workspace roots (comma-separated, **recursive to all subdirectories**) |
| `--domain <hostname>` | `setup:remote` | None (local-only) | Cloudflare custom domain; auto-creates/reuses Named Tunnel & DNS route |
| `--port <num>` | Cloud | `47892` | Local loopback HTTP port (`127.0.0.1` only) |
| `--client-id` / `--client-secret` | Cloud | `dev-bridge-<os>` / auto `dbm_...` | OAuth 2.0 credentials & stateless HMAC-SHA256 signing key |
| `--ssh-hosts <h1,h2>` | Cloud & Local | Unrestricted | Optional SSH Host allowlist (matches `~/.ssh/config`) |
| `--modules <m1,m2>` | Cloud & Local | All 12 modules | Enable only a subset of modules (e.g. `git,runner,ssh,cdp`) |
| `--config <path>` | Cloud & Local | `~/.dev-bridge-mcp/config.json` | Hot-reloaded JSON config (edit without restarting MCP) |
| `--with-ego` | `setup:remote` (macOS) | `false` | Also install `ego-host-bridge` LaunchAgent for optional sandboxed CLIs |

> **Recommended `--roots` layout**: Keep your projects under one parent folder (e.g. `~/Code` containing `project-a/`, `project-b/`, `shared-data/`) and pass `--roots ~/Code`. Because authorization is recursive, sibling and nested projects can access each other through MCP even when Gemini App is focused on a single folder.

Precedence: `CLI flags > Environment variables > ~/.dev-bridge-mcp/config.json > Defaults`. Full flag & env reference: [`docs/TOOLS.md`](./docs/TOOLS.md).

---

## Verified Entry Points & Use Cases

- **Sidebar Agent**: Verified working in the **Agent** entry provided in the Gemini App sidebar.
- **Chat & Task Modes**: Works in both **Chat** and **Task** modes inside the main composer.
- **Cross-Device & Remote Access**: As long as the host PC is powered on with MCP configured, you can invoke your local environment not only on the host machine, but also on **Mobile** and **other devices signed in with the same account**.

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

## Documentation

- [Tools & CLI Reference (12 Modules · 47 Tools)](./docs/TOOLS.md)
- [Best Practices & Troubleshooting](./docs/BEST_PRACTICES.md)
- [Security Model & Vulnerability Reporting](./SECURITY.md)
- [Changelog](./CHANGELOG.md)
- [Contributing Guide](./CONTRIBUTING.md)

## Author

Built by **Eynan** — follow updates & AI engineering notes on X (Twitter):

[![Follow @eynandu on X](./docs/assets/follow-x.svg)](https://x.com/eynandu)
