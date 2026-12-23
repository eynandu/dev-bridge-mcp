import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { assertWorkspaceAllowed } from '../config.mjs';
import { callBridge } from '../ego-service.mjs';
import { buildEnhancedEnv, killProcessTree, spawnCrossPlatform } from '../proc.mjs';

const DEFAULT_CDP_PORT = 9222;
const LOOPBACK_HOST = '127.0.0.1';
const DEFAULT_PROFILE_DIR = path.join(os.homedir(), '.dev-bridge-mcp', 'chrome-cdp-profile');

function formatHttpEndpoint(port) {
  return ['http', '://', LOOPBACK_HOST, ':', String(port)].join('');
}

// Track browsers launched by this MCP session (port -> { pid, browser, executable, profileDir })
const launchedBrowsers = new Map();

function getCandidateBrowsers() {
  const platform = process.platform;
  if (platform === 'darwin') {
    return [
      { id: 'chrome', name: 'Google Chrome', paths: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', path.join(os.homedir(), 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome')] },
      { id: 'edge', name: 'Microsoft Edge', paths: ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'] },
      { id: 'brave', name: 'Brave Browser', paths: ['/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'] },
      { id: 'chromium', name: 'Chromium', paths: ['/Applications/Chromium.app/Contents/MacOS/Chromium', '/opt/homebrew/bin/chromium', '/usr/local/bin/chromium'] },
    ];
  }
  if (platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return [
      {
        id: 'chrome',
        name: 'Google Chrome',
        paths: [
          path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
          path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
          path.join(localApp, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        ],
      },
      {
        id: 'edge',
        name: 'Microsoft Edge',
        paths: [
          path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
          path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
          path.join(localApp, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        ],
      },
      {
        id: 'brave',
        name: 'Brave Browser',
        paths: [
          path.join(pf, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
          path.join(localApp, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
        ],
      },
      {
        id: 'chromium',
        name: 'Chromium',
        paths: [
          path.join(localApp, 'Chromium', 'Application', 'chrome.exe'),
          path.join(pf, 'Chromium', 'Application', 'chrome.exe'),
        ],
      },
    ];
  }
  // Linux
  return [
    { id: 'chrome', name: 'Google Chrome', paths: ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/local/bin/google-chrome'] },
    { id: 'chromium', name: 'Chromium', paths: ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium'] },
    { id: 'edge', name: 'Microsoft Edge', paths: ['/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable'] },
    { id: 'brave', name: 'Brave Browser', paths: ['/usr/bin/brave-browser', '/usr/bin/brave'] },
  ];
}

export function detectInstalledBrowsers() {
  const found = [];
  for (const cand of getCandidateBrowsers()) {
    for (const p of cand.paths) {
      try {
        if (fs.existsSync(p)) {
          found.push({ id: cand.id, name: cand.name, executable: p });
          break;
        }
      } catch {
        // ignore
      }
    }
  }
  return found;
}

function httpRequestJson(port, reqPath, { method = 'GET', timeoutMs = 3000 } = {}) {
  return new Promise((resolve) => {
    const req = http.request(
      {
        hostname: LOOPBACK_HOST,
        port,
        path: reqPath,
        method,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
            try {
              resolve({ ok: true, status: res.statusCode, data: JSON.parse(raw), raw });
            } catch {
              resolve({ ok: true, status: res.statusCode, data: null, raw });
            }
          } else {
            resolve({ ok: false, status: res.statusCode, error: raw || `HTTP ${res.statusCode}` });
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('CDP HTTP request timed out')));
    req.on('error', (err) => resolve({ ok: false, error: err.message }));
    req.end();
  });
}

async function probeCdpEndpoint(port, timeoutMs = 2000) {
  const ver = await httpRequestJson(port, '/json/version', { timeoutMs });
  if (!ver.ok || !ver.data) {
    return { running: false, error: ver.error || 'CDP endpoint not reachable' };
  }
  const list = await httpRequestJson(port, '/json/list', { timeoutMs });
  const pages = Array.isArray(list.data)
    ? list.data
        .filter((t) => t.type === 'page')
        .map((t) => ({
          id: t.id,
          title: t.title,
          url: t.url,
          ws_url: t.webSocketDebuggerUrl || null,
        }))
    : [];
  return {
    running: true,
    port,
    http_endpoint: formatHttpEndpoint(port),
    ws_endpoint: ver.data.webSocketDebuggerUrl || null,
    browser_version: ver.data.Browser || null,
    protocol_version: ver.data['Protocol-Version'] || null,
    user_agent: ver.data['User-Agent'] || null,
    page_count: pages.length,
    pages,
  };
}

/**
 * Minimal zero-dependency RFC6455 WebSocket client fallback for Node 18-21
 * (uses native globalThis.WebSocket automatically on Node 22+).
 */
function openCdpSocket(wsUrl, timeoutMs = 10_000) {
  if (typeof globalThis.WebSocket === 'function') {
    return new Promise((resolve, reject) => {
      const ws = new globalThis.WebSocket(wsUrl);
      const timer = setTimeout(() => {
        try {
          ws.close();
        } catch {
          // ignore
        }
        reject(new Error(`WebSocket connect timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      const listeners = new Set();
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve({
          send(text) {
            ws.send(text);
          },
          onMessage(fn) {
            listeners.add(fn);
          },
          close() {
            try {
              ws.close();
            } catch {
              // ignore
            }
          },
        });
      });
      ws.addEventListener('message', (ev) => {
        const text = typeof ev.data === 'string' ? ev.data : String(ev.data);
        for (const fn of listeners) fn(text);
      });
      ws.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error(`Failed to connect to CDP WebSocket: ${wsUrl}`));
      });
    });
  }

  // Fallback RFC6455 client over node:net for Node 18-21
  return new Promise((resolve, reject) => {
    const parsed = new URL(wsUrl);
    const socket = net.createConnection({ host: parsed.hostname, port: Number(parsed.port) || 80 });
    const key = crypto.randomBytes(16).toString('base64');
    const listeners = new Set();
    let handshakeDone = false;
    let buffer = Buffer.alloc(0);

    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`WebSocket connect timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    function sendFrame(text) {
      const payload = Buffer.from(text, 'utf8');
      const mask = crypto.randomBytes(4);
      const len = payload.length;
      let header;
      if (len < 126) {
        header = Buffer.alloc(2);
        header[0] = 0x81;
        header[1] = 0x80 | len;
      } else if (len < 65536) {
        header = Buffer.alloc(4);
        header[0] = 0x81;
        header[1] = 0x80 | 126;
        header.writeUInt16BE(len, 2);
      } else {
        header = Buffer.alloc(10);
        header[0] = 0x81;
        header[1] = 0x80 | 127;
        header.writeBigUInt64BE(BigInt(len), 2);
      }
      const masked = Buffer.alloc(len);
      for (let i = 0; i < len; i++) masked[i] = payload[i] ^ mask[i % 4];
      socket.write(Buffer.concat([header, mask, masked]));
    }

    function drainFrames() {
      while (buffer.length >= 2) {
        const opcode = buffer[0] & 0x0f;
        const masked = (buffer[1] & 0x80) !== 0;
        let payloadLen = buffer[1] & 0x7f;
        let offset = 2;
        if (payloadLen === 126) {
          if (buffer.length < 4) return;
          payloadLen = buffer.readUInt16BE(2);
          offset = 4;
        } else if (payloadLen === 127) {
          if (buffer.length < 10) return;
          payloadLen = Number(buffer.readBigUInt64BE(2));
          offset = 10;
        }
        const maskOffset = masked ? 4 : 0;
        if (buffer.length < offset + maskOffset + payloadLen) return;
        const payload = buffer.subarray(offset + maskOffset, offset + maskOffset + payloadLen);
        buffer = buffer.subarray(offset + maskOffset + payloadLen);
        if (opcode === 0x01) {
          const text = payload.toString('utf8');
          for (const fn of listeners) fn(text);
        } else if (opcode === 0x08) {
          socket.end();
        }
      }
    }

    socket.on('connect', () => {
      const req = [
        `GET ${parsed.pathname}${parsed.search} HTTP/1.1`,
        `Host: ${parsed.host}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${key}`,
        'Sec-WebSocket-Version: 13',
        '',
        '',
      ].join('\r\n');
      socket.write(req);
    });

    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (!handshakeDone) {
        const idx = buffer.indexOf('\r\n\r\n');
        if (idx === -1) return;
        const head = buffer.subarray(0, idx).toString('utf8');
        buffer = buffer.subarray(idx + 4);
        if (!head.startsWith('HTTP/1.1 101')) {
          clearTimeout(timer);
          socket.destroy();
          reject(new Error(`WebSocket upgrade failed: ${head.split('\r\n')[0]}`));
          return;
        }
        handshakeDone = true;
        clearTimeout(timer);
        resolve({
          send: sendFrame,
          onMessage(fn) {
            listeners.add(fn);
          },
          close() {
            socket.destroy();
          },
        });
      }
      if (buffer.length > 0) drainFrames();
    });

    socket.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function withCdpSession(wsUrl, fn, timeoutMs = 30_000) {
  const sock = await openCdpSocket(wsUrl, Math.min(timeoutMs, 10_000));
  let nextId = 1;
  const pending = new Map();
  const eventWaiters = new Map();

  sock.onMessage((raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject, timer } = pending.get(msg.id);
      clearTimeout(timer);
      pending.delete(msg.id);
      if (msg.error) {
        reject(new Error(`CDP ${msg.error.code || ''}: ${msg.error.message || JSON.stringify(msg.error)}`));
      } else {
        resolve(msg.result || {});
      }
    } else if (msg.method && eventWaiters.has(msg.method)) {
      const waiters = eventWaiters.get(msg.method);
      eventWaiters.delete(msg.method);
      for (const w of waiters) {
        clearTimeout(w.timer);
        w.resolve(msg.params || {});
      }
    }
  });

  function send(method, params = {}, cmdTimeoutMs = timeoutMs) {
    return new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP command "${method}" timed out after ${cmdTimeoutMs}ms`));
      }, cmdTimeoutMs);
      pending.set(id, { resolve, reject, timer });
      sock.send(JSON.stringify({ id, method, params }));
    });
  }

  function waitForEvent(method, waitMs = 15_000) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const list = eventWaiters.get(method) || [];
        eventWaiters.set(method, list.filter((w) => w.resolve !== resolve));
        resolve(null);
      }, waitMs);
      const list = eventWaiters.get(method) || [];
      list.push({ resolve, timer });
      eventWaiters.set(method, list);
    });
  }

  try {
    return await fn({ send, waitForEvent });
  } finally {
    for (const { timer } of pending.values()) clearTimeout(timer);
    pending.clear();
    sock.close();
  }
}

export function createCdpModule(config) {
  const defaultPort = config.cdpPort || DEFAULT_CDP_PORT;
  const defaultProfileDir = config.cdpProfileDir || DEFAULT_PROFILE_DIR;

  async function launchCdpBrowser({
    port = defaultPort,
    browser = 'auto',
    executable_path,
    profile_dir = defaultProfileDir,
    headless = false,
    url,
    timeout_ms = 15_000,
    extra_args = [],
  } = {}) {
    const existing = await probeCdpEndpoint(port, 1500);
    if (existing.running) {
      return {
        ok: true,
        already_running: true,
        ...existing,
        tracked_session: launchedBrowsers.get(port) || null,
      };
    }

    const installed = detectInstalledBrowsers();
    let chosen = null;
    if (executable_path) {
      if (!fs.existsSync(executable_path)) {
        return { ok: false, error: `Browser executable not found: ${executable_path}`, installed_browsers: installed };
      }
      chosen = { id: 'custom', name: path.basename(executable_path), executable: executable_path };
    } else if (browser && browser !== 'auto') {
      chosen = installed.find((b) => b.id === browser.toLowerCase());
      if (!chosen) {
        return {
          ok: false,
          error: `Requested browser "${browser}" not found on this machine.`,
          installed_browsers: installed,
        };
      }
    } else {
      chosen = installed[0] || null;
      if (!chosen) {
        return {
          ok: false,
          error: 'No Chromium-based browser (Chrome, Edge, Brave, Chromium) was found. Install Chrome/Edge or pass executable_path.',
          installed_browsers: [],
        };
      }
    }

    const resolvedProfile = path.resolve(profile_dir);
    fs.mkdirSync(resolvedProfile, { recursive: true });

    const launchArgs = [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${resolvedProfile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      ...(headless ? ['--headless=new'] : []),
      ...(Array.isArray(extra_args) ? extra_args.map(String) : []),
      ...(url ? [String(url)] : ['about:blank']),
    ];

    let launchedPid = null;
    let launchedVia = 'direct';
    let spawnError = null;

    // On macOS, prefer host-bridge daemon first so Chrome/Edge launches outside GUI XPC sandboxes
    if (process.platform === 'darwin') {
      const bridgePort = config.egoBridgePort || 47891;
      const bridged = await callBridge(
        bridgePort,
        'POST',
        '/launch-cdp',
        { executable: chosen.executable, args: launchArgs, cdpPort: port, headless: Boolean(headless) },
        8000
      );
      if (bridged.connected && bridged.status === 200 && bridged.data?.ok) {
        launchedPid = bridged.data.pid;
        launchedVia = 'host-bridge';
      }
    }

    if (!launchedPid) {
      try {
        const child = spawnCrossPlatform(chosen.executable, launchArgs, {
          detached: true,
          stdio: 'ignore',
          env: buildEnhancedEnv(config.extraPath),
          windowsHide: Boolean(headless),
        });
        launchedPid = child.pid;
        child.on('error', (err) => {
          spawnError = err;
        });
        child.unref();
      } catch (err) {
        return {
          ok: false,
          error: `Failed to spawn ${chosen.name}: ${err.message}`,
          executable: chosen.executable,
          profile_dir: resolvedProfile,
          hint:
            process.platform === 'darwin'
              ? 'Direct browser launch was blocked by macOS sandbox. Run ego_setup (or host-bridge) so dev-bridge-mcp can launch Chrome outside sandbox, or start Chrome once in Terminal with --remote-debugging-port=9222 --user-data-dir=~/.dev-bridge-mcp/chrome-cdp-profile.'
              : 'Check browser executable permissions or launch Chrome/Edge manually with --remote-debugging-port=9222.',
        };
      }
    }

    const deadline = Date.now() + timeout_ms;
    while (Date.now() < deadline) {
      if (spawnError) {
        return {
          ok: false,
          error: `Browser process failed to start: ${spawnError.message}`,
          executable: chosen.executable,
          profile_dir: resolvedProfile,
        };
      }
      await new Promise((r) => setTimeout(r, 300));
      const probe = await probeCdpEndpoint(port, 1500);
      if (probe.running) {
        const meta = {
          pid: launchedPid,
          via: launchedVia,
          browser: chosen.name,
          browser_id: chosen.id,
          executable: chosen.executable,
          profile_dir: resolvedProfile,
          headless: Boolean(headless),
        };
        launchedBrowsers.set(port, meta);
        return {
          ok: true,
          launched: true,
          ...meta,
          ...probe,
        };
      }
    }

    return {
      ok: false,
      error: `Launched ${chosen.name} (pid=${launchedPid}) but CDP endpoint ${formatHttpEndpoint(port)}/json/version did not become ready within ${timeout_ms}ms.`,
      executable: chosen.executable,
      profile_dir: resolvedProfile,
      hint:
        process.platform === 'darwin'
          ? 'If running inside a strict macOS GUI sandbox, try launching Chrome once from Terminal with --remote-debugging-port=9222 --user-data-dir=~/.dev-bridge-mcp/chrome-cdp-profile, then cdp_status / cdp_exec will attach to it automatically.'
          : 'Check whether another process is occupying the port or if antivirus/policy blocked remote debugging.',
    };
  }

  async function resolvePageTarget(port, targetId) {
    const probe = await probeCdpEndpoint(port, 2000);
    if (!probe.running) {
      return { ok: false, error: `CDP endpoint not running on port ${port}` };
    }
    let pages = probe.pages;
    if (pages.length === 0) {
      const created = await httpRequestJson(port, '/json/new?about:blank', { method: 'PUT', timeoutMs: 3000 });
      if (created.ok && created.data?.webSocketDebuggerUrl) {
        pages = [{ id: created.data.id, title: created.data.title, url: created.data.url, ws_url: created.data.webSocketDebuggerUrl }];
      }
    }
    const target = targetId ? pages.find((p) => p.id === targetId) : pages[0];
    if (!target || !target.ws_url) {
      return { ok: false, error: targetId ? `Target tab "${targetId}" not found.` : 'No inspectable page target available.' };
    }
    return { ok: true, target, pages };
  }

  const tools = [
    {
      name: 'cdp_status',
      description: 'Check whether a Chrome/Edge/Chromium CDP debugging endpoint is running (default port 9222), list open tabs and installed browsers, and expose ws_endpoint for direct use or chrome-devtools-mcp integration. Works without ego-browser on macOS, Windows 11, and Linux.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          port: { type: 'number', description: 'CDP debugging port (default 9222).' },
          auto_launch: { type: 'boolean', description: 'If true and CDP is not running, automatically launch Chrome/Edge with CDP enabled. Default false.' },
          headless: { type: 'boolean', description: 'When auto_launch=true, run browser in headless mode. Default false.' },
        },
      },
    },
    {
      name: 'cdp_launch',
      description: 'Launch (or stop) a standalone Chrome/Edge/Brave/Chromium instance with --remote-debugging-port and an isolated persistent --user-data-dir (Chrome 136+ compatible). Reuses an existing CDP browser if already listening on the port.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['ensure', 'stop'], description: '"ensure" starts/reuses CDP browser (default); "stop" terminates a browser launched by this MCP session on the port.' },
          port: { type: 'number', description: 'CDP port, default 9222.' },
          browser: { type: 'string', enum: ['auto', 'chrome', 'edge', 'brave', 'chromium'], description: 'Browser preference. Default "auto" picks Chrome -> Edge -> Brave -> Chromium.' },
          executable_path: { type: 'string', description: 'Optional explicit path to Chrome/Edge binary.' },
          profile_dir: { type: 'string', description: 'Persistent user-data-dir path (default ~/.dev-bridge-mcp/chrome-cdp-profile).' },
          headless: { type: 'boolean', description: 'Launch in headless mode (--headless=new). Default false.' },
          url: { type: 'string', description: 'Optional initial URL to open.' },
          timeout_ms: { type: 'number', description: 'Startup wait timeout in ms, default 15000.' },
        },
      },
    },
    {
      name: 'cdp_exec',
      description: 'Zero-dependency Chrome DevTools Protocol (CDP) browser automation tool: list/open/close tabs, navigate (goto), evaluate JS, extract text or structured DOM snapshot, click, fill inputs, capture PNG screenshots, or invoke any raw CDP method. Auto-launches Chrome/Edge CDP if not running.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['tabs', 'new_tab', 'close_tab', 'goto', 'eval', 'text', 'snapshot', 'click', 'fill', 'screenshot', 'raw'],
            description: 'Browser action to perform.',
          },
          port: { type: 'number', description: 'CDP debugging port, default 9222.' },
          target_id: { type: 'string', description: 'Optional page target ID (defaults to first open page tab).' },
          url: { type: 'string', description: 'URL for "goto" or "new_tab".' },
          expression: { type: 'string', description: 'JavaScript expression for "eval".' },
          selector: { type: 'string', description: 'CSS selector for "click" or "fill".' },
          value: { type: 'string', description: 'Input value for "fill".' },
          full_page: { type: 'boolean', description: 'Capture full scrollable page for "screenshot". Default false.' },
          save_path: { type: 'string', description: 'Optional file path inside allowed roots to save PNG for "screenshot".' },
          cdp_method: { type: 'string', description: 'Raw CDP protocol method name for action="raw" (e.g. "DOM.getDocument", "Network.getCookies").' },
          cdp_params: { type: 'object', description: 'Optional parameters object for action="raw".' },
          max_chars: { type: 'number', description: 'Max text length for "text" action, default 20000.' },
          auto_launch: { type: 'boolean', description: 'Auto-launch Chrome/Edge CDP if not running. Default true.' },
          headless: { type: 'boolean', description: 'When auto-launching, run headless. Default false.' },
          timeout_ms: { type: 'number', description: 'Operation timeout in ms, default 30000.' },
        },
        required: ['action'],
      },
    },
  ];

  const handlers = {
    async cdp_status({ port = defaultPort, auto_launch = false, headless = false } = {}) {
      let probe = await probeCdpEndpoint(port, 2000);
      let launchInfo = null;
      if (!probe.running && auto_launch) {
        launchInfo = await launchCdpBrowser({ port, headless });
        if (launchInfo.ok) {
          probe = await probeCdpEndpoint(port, 2000);
        }
      }
      const installed = detectInstalledBrowsers();
      return {
        ok: true,
        ...probe,
        port,
        profile_dir: defaultProfileDir,
        installed_browsers: installed,
        tracked_session: launchedBrowsers.get(port) || null,
        ...(launchInfo ? { auto_launch_result: launchInfo } : {}),
        ...(probe.running
          ? { chrome_devtools_mcp_url: formatHttpEndpoint(port) }
          : { hint: 'Call cdp_launch (or cdp_exec with auto_launch=true) to automatically start Chrome/Edge with CDP enabled.' }),
      };
    },

    async cdp_launch({
      action = 'ensure',
      port = defaultPort,
      browser = 'auto',
      executable_path,
      profile_dir = defaultProfileDir,
      headless = false,
      url,
      timeout_ms = 15_000,
    } = {}) {
      if (action === 'stop') {
        const tracked = launchedBrowsers.get(port);
        if (!tracked) {
          return {
            ok: false,
            error: `No browser launched by this MCP session is tracked on port ${port}.`,
          };
        }
        if (tracked.via === 'host-bridge') {
          const bridgePort = config.egoBridgePort || 47891;
          const res = await callBridge(bridgePort, 'POST', '/stop-cdp', { cdpPort: port, pid: tracked.pid }, 5000);
          if (!res.connected || !res.data?.ok) {
            await killProcessTree(tracked.pid);
          } else {
            try {
              process.kill(tracked.pid, 0);
              await killProcessTree(tracked.pid);
            } catch {
              // already exited
            }
          }
        } else {
          await killProcessTree(tracked.pid);
        }
        launchedBrowsers.delete(port);
        return { ok: true, stopped: true, port, pid: tracked.pid, browser: tracked.browser, via: tracked.via || 'direct' };
      }

      return launchCdpBrowser({
        port,
        browser,
        executable_path,
        profile_dir,
        headless,
        url,
        timeout_ms,
      });
    },

    async cdp_exec({
      action,
      port = defaultPort,
      target_id,
      url,
      expression,
      selector,
      value,
      full_page = false,
      save_path,
      cdp_method,
      cdp_params = {},
      max_chars = 20_000,
      auto_launch = true,
      headless = false,
      timeout_ms = 30_000,
    } = {}) {
      let probe = await probeCdpEndpoint(port, 1500);
      if (!probe.running) {
        if (!auto_launch) {
          return {
            ok: false,
            error: `CDP endpoint ${formatHttpEndpoint(port)} is not running. Call cdp_launch first or set auto_launch=true.`,
          };
        }
        const launched = await launchCdpBrowser({ port, headless });
        if (!launched.ok) return launched;
        probe = await probeCdpEndpoint(port, 2000);
      }

      if (action === 'tabs') {
        return { ok: true, port, count: probe.pages.length, pages: probe.pages };
      }

      if (action === 'new_tab') {
        const targetUrl = url ? encodeURIComponent(String(url)) : 'about:blank';
        const res = await httpRequestJson(port, `/json/new?${targetUrl}`, { method: 'PUT', timeoutMs: 5000 });
        if (!res.ok || !res.data) {
          return { ok: false, error: res.error || 'Failed to create new tab' };
        }
        return {
          ok: true,
          tab: {
            id: res.data.id,
            title: res.data.title,
            url: res.data.url,
            ws_url: res.data.webSocketDebuggerUrl,
          },
        };
      }

      if (action === 'close_tab') {
        if (!target_id) return { ok: false, error: 'Missing required target_id for close_tab.' };
        const res = await httpRequestJson(port, `/json/close/${encodeURIComponent(target_id)}`, { method: 'GET', timeoutMs: 5000 });
        return { ok: res.ok, closed: res.ok, target_id, message: res.raw || res.error };
      }

      const resolved = await resolvePageTarget(port, target_id);
      if (!resolved.ok) return resolved;
      const { target } = resolved;

      return withCdpSession(
        target.ws_url,
        async ({ send, waitForEvent }) => {
          if (action === 'goto') {
            if (!url) return { ok: false, error: 'Missing required url for goto.' };
            await send('Page.enable');
            const loadPromise = waitForEvent('Page.loadEventFired', Math.min(timeout_ms, 15_000));
            const nav = await send('Page.navigate', { url: String(url) });
            if (nav.errorText) {
              return { ok: false, error: `Navigation failed: ${nav.errorText}`, url };
            }
            await loadPromise;
            const info = await send('Runtime.evaluate', {
              expression: '({ title: document.title, url: location.href, readyState: document.readyState })',
              returnByValue: true,
            });
            return { ok: true, target_id: target.id, ...(info.result?.value || { url }) };
          }

          if (action === 'eval') {
            if (!expression) return { ok: false, error: 'Missing required expression for eval.' };
            const res = await send('Runtime.evaluate', {
              expression: String(expression),
              awaitPromise: true,
              returnByValue: true,
            });
            if (res.exceptionDetails) {
              return {
                ok: false,
                error: res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'JS evaluation error',
              };
            }
            return { ok: true, target_id: target.id, value: res.result?.value, type: res.result?.type };
          }

          if (action === 'text') {
            const res = await send('Runtime.evaluate', {
              expression: `(() => ({ title: document.title, url: location.href, text: (document.body?.innerText || '').slice(0, ${Number(max_chars) || 20000}) }))()`,
              returnByValue: true,
            });
            return { ok: true, target_id: target.id, ...(res.result?.value || {}) };
          }

          if (action === 'snapshot') {
            const res = await send('Runtime.evaluate', {
              expression: `(() => {
                const pick = (el) => {
                  const tag = el.tagName.toLowerCase();
                  const id = el.id ? '#' + el.id : '';
                  const text = (el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('placeholder') || '').trim().replace(/\\s+/g, ' ').slice(0, 80);
                  return { tag, id: id || undefined, type: el.type || undefined, name: el.name || undefined, href: el.href || undefined, text: text || undefined };
                };
                const headings = [...document.querySelectorAll('h1,h2,h3')].slice(0, 20).map(pick);
                const interactive = [...document.querySelectorAll('a[href],button,input,textarea,select,[role="button"]')].slice(0, 60).map(pick);
                return { title: document.title, url: location.href, headings, interactive };
              })()`,
              returnByValue: true,
            });
            return { ok: true, target_id: target.id, ...(res.result?.value || {}) };
          }

          if (action === 'click') {
            if (!selector) return { ok: false, error: 'Missing required selector for click.' };
            const res = await send('Runtime.evaluate', {
              expression: `(() => {
                const el = document.querySelector(${JSON.stringify(String(selector))});
                if (!el) return { found: false };
                el.scrollIntoView({ block: 'center' });
                el.click();
                return { found: true, tag: el.tagName.toLowerCase(), text: (el.innerText || '').trim().slice(0, 80) };
              })()`,
              returnByValue: true,
            });
            const val = res.result?.value || {};
            if (!val.found) return { ok: false, error: `Element not found for selector: ${selector}` };
            return { ok: true, target_id: target.id, clicked: val };
          }

          if (action === 'fill') {
            if (!selector) return { ok: false, error: 'Missing required selector for fill.' };
            const res = await send('Runtime.evaluate', {
              expression: `(() => {
                const el = document.querySelector(${JSON.stringify(String(selector))});
                if (!el) return { found: false };
                el.focus();
                el.value = ${JSON.stringify(String(value ?? ''))};
                el.dispatchEvent(new Event('input', { bubbles: true }));
                el.dispatchEvent(new Event('change', { bubbles: true }));
                return { found: true, tag: el.tagName.toLowerCase(), value_length: el.value.length };
              })()`,
              returnByValue: true,
            });
            const val = res.result?.value || {};
            if (!val.found) return { ok: false, error: `Element not found for selector: ${selector}` };
            return { ok: true, target_id: target.id, filled: val };
          }

          if (action === 'screenshot') {
            await send('Page.enable');
            const shot = await send('Page.captureScreenshot', {
              format: 'png',
              captureBeyondViewport: Boolean(full_page),
            });
            const buf = Buffer.from(shot.data || '', 'base64');
            if (save_path) {
              const allowedPath = assertWorkspaceAllowed(save_path, config);
              fs.mkdirSync(path.dirname(allowedPath), { recursive: true });
              fs.writeFileSync(allowedPath, buf);
              return { ok: true, target_id: target.id, saved_to: allowedPath, bytes: buf.length };
            }
            return {
              ok: true,
              target_id: target.id,
              bytes: buf.length,
              mime_type: 'image/png',
              base64_preview: (shot.data || '').slice(0, 120) + '...',
              hint: 'Pass save_path (inside allowed roots) to write the full PNG to disk.',
            };
          }

          if (action === 'raw') {
            if (!cdp_method) return { ok: false, error: 'Missing required cdp_method for action="raw".' };
            const result = await send(String(cdp_method), cdp_params || {});
            return { ok: true, target_id: target.id, method: cdp_method, result };
          }

          return { ok: false, error: `Unsupported cdp_exec action: ${action}` };
        },
        timeout_ms
      );
    },
  };

  return { tools, handlers };
}
