import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const BRIDGE_SCRIPT = path.resolve(__dirname, '../bin/ego-host-bridge.mjs');
export const INSTALL_SCRIPT = path.resolve(__dirname, '../bin/install-ego-bridge.mjs');
export const SERVICE_LABEL = 'io.dev-bridge-mcp.host-bridge';
const LEGACY_SERVICE_LABEL = 'com.wuji.dev-bridge-ego';
export const STATE_DIR = path.join(os.homedir(), '.dev-bridge-mcp');
export const TOKEN_PATH = path.join(STATE_DIR, 'ego-bridge.token');
export const LAUNCH_AGENTS_DIR = path.join(os.homedir(), 'Library', 'LaunchAgents');
export const PLIST_PATH = path.join(LAUNCH_AGENTS_DIR, `${SERVICE_LABEL}.plist`);
export const CLICKABLE_INSTALLER_PATH = path.join(STATE_DIR, 'Install-Ego-Bridge.command');

let inflightBootstrap = null;
let lastFailedAt = 0;
const FAILURE_COOLDOWN_MS = 10_000;

function execFileAsync(bin, args, timeoutMs = 15_000) {
  return new Promise((resolve) => {
    execFile(bin, args, { timeout: timeoutMs, encoding: 'utf8' }, (err, stdout = '', stderr = '') => {
      if (!err) {
        resolve({ ok: true, code: 0, stdout: stdout.trim(), stderr: stderr.trim() });
        return;
      }
      resolve({
        ok: false,
        code: typeof err.code === 'number' ? err.code : -1,
        stdout: stdout.trim(),
        stderr: (stderr || err.message || '').trim(),
      });
    });
  });
}

export function readBridgeToken() {
  try {
    if (!fs.existsSync(TOKEN_PATH)) return null;
    return fs.readFileSync(TOKEN_PATH, 'utf8').trim() || null;
  } catch {
    return null;
  }
}

export function callBridge(port, method, reqPath, payload = null, timeoutMs = 120_000) {
  return new Promise((resolve) => {
    const token = readBridgeToken();
    if (!token) {
      resolve({ connected: false, error: 'Bridge token not found (host bridge not installed/running).' });
      return;
    }

    const bodyStr = payload ? JSON.stringify(payload) : null;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method,
        timeout: timeoutMs,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(bodyStr ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(bodyStr) } : {}),
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            resolve({ connected: true, status: res.statusCode, data: parsed });
          } catch (err) {
            resolve({ connected: false, error: `Invalid bridge response: ${err.message}` });
          }
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('Bridge request timed out'));
    });
    req.on('error', (err) => {
      resolve({ connected: false, error: err.message });
    });

    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

export async function checkBridgeHealth(port, timeoutMs = 2500) {
  const res = await callBridge(port, 'GET', '/health', null, timeoutMs);
  if (res.connected && res.status === 200 && res.data?.ok) {
    return { healthy: true, pid: res.data.pid, port: res.data.port || port, uptimeSec: res.data.uptimeSec };
  }
  return { healthy: false, error: res.error || `HTTP ${res.status}` };
}

export async function waitForBridgeHealthy(port, maxWaitMs = 5000, intervalMs = 250) {
  const deadline = Date.now() + maxWaitMs;
  let last = { healthy: false, error: 'timeout' };
  while (Date.now() < deadline) {
    last = await checkBridgeHealth(port, 1200);
    if (last.healthy) return last;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return last;
}

export function buildPlistContent(port, nodePath = process.execPath) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${SERVICE_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${nodePath}</string>
    <string>${BRIDGE_SCRIPT}</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>DEV_BRIDGE_EGO_PORT</key>
    <string>${port}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>3</integer>
  <key>StandardOutPath</key>
  <string>${path.join(STATE_DIR, 'ego-bridge.log')}</string>
  <key>StandardErrorPath</key>
  <string>${path.join(STATE_DIR, 'ego-bridge.err.log')}</string>
</dict>
</plist>
`;
}

export function writeLaunchAgentPlist(port, nodePath = process.execPath) {
  fs.mkdirSync(LAUNCH_AGENTS_DIR, { recursive: true });
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const content = buildPlistContent(port, nodePath);
  fs.writeFileSync(PLIST_PATH, content, 'utf8');
  return PLIST_PATH;
}

export function writeClickableInstaller(port, nodePath = process.execPath) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const script = `#!/bin/bash
set -e
export DEV_BRIDGE_EGO_PORT="${port}"
echo "正在安装并启动 dev-bridge-ego 宿主机桥接服务 (端口 ${port})..."
"${nodePath}" "${INSTALL_SCRIPT}"
echo ""
echo "已完成！现在可以关闭此窗口，直接回到 Gemini App 使用 ego-browser。"
`;
  fs.writeFileSync(CLICKABLE_INSTALLER_PATH, script, { mode: 0o755 });
  try {
    fs.chmodSync(CLICKABLE_INSTALLER_PATH, 0o755);
  } catch {
    // ignore
  }
  return CLICKABLE_INSTALLER_PATH;
}

async function tryLaunchctlBootstrap(port, { forceRestart = false } = {}) {
  if (process.platform !== 'darwin') {
    return { ok: false, error: 'LaunchAgent auto-bootstrap is only supported on macOS.' };
  }

  writeLaunchAgentPlist(port);
  const uid = process.getuid();
  const serviceTarget = `gui/${uid}/${SERVICE_LABEL}`;

  if (forceRestart) {
    const kick = await execFileAsync('/bin/launchctl', ['kickstart', '-k', serviceTarget], 8000);
    if (kick.ok) {
      const health = await waitForBridgeHealthy(port, 4500);
      if (health.healthy) {
        return { ok: true, tier: 'launchctl', action: 'restarted', pid: health.pid, port: health.port };
      }
    }
  }

  // Try unloading any stale or legacy definition first, then bootstrap fresh
  await execFileAsync('/bin/launchctl', ['bootout', `gui/${uid}/${LEGACY_SERVICE_LABEL}`], 4000);
  await execFileAsync('/bin/launchctl', ['bootout', serviceTarget], 5000);
  const boot = await execFileAsync('/bin/launchctl', ['bootstrap', `gui/${uid}`, PLIST_PATH], 10_000);
  if (!boot.ok) {
    // Fallback: service may already be loaded; try kickstart
    const kick = await execFileAsync('/bin/launchctl', ['kickstart', '-k', serviceTarget], 8000);
    if (!kick.ok) {
      return { ok: false, error: boot.stderr || kick.stderr || 'launchctl bootstrap failed' };
    }
  }

  const health = await waitForBridgeHealthy(port, 5000);
  if (health.healthy) {
    return {
      ok: true,
      tier: 'launchctl',
      action: forceRestart ? 'restarted' : 'installed',
      pid: health.pid,
      port: health.port,
    };
  }
  return { ok: false, error: `launchctl succeeded but bridge health check failed: ${health.error}` };
}

function escapeAppleScriptString(str) {
  return String(str).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

async function tryOsascriptPopupBootstrap(port) {
  if (process.platform !== 'darwin') {
    return { ok: false, error: 'osascript popup is only supported on macOS.' };
  }

  const shellCmd = `DEV_BRIDGE_EGO_PORT=${port} "${process.execPath}" "${INSTALL_SCRIPT}"`;
  const appleScript = [
    'set btn to button returned of (display dialog "dev-bridge-mcp 需要安装/重启本地 Ego 浏览器桥接服务（LaunchAgent），以便在沙盒内正常连接 ego lite。是否立即授权并启动？" with title "dev-bridge-mcp 服务授权" buttons {"取消", "允许并启动"} default button "允许并启动")',
    'if btn is "允许并启动" then',
    `  do shell script "${escapeAppleScriptString(shellCmd)}"`,
    '  return "AUTHORIZED"',
    'end if',
    'return "CANCELLED"',
  ].join('\n');

  const res = await execFileAsync('/usr/bin/osascript', ['-e', appleScript], 60_000);
  if (!res.ok) {
    return { ok: false, error: res.stderr || 'osascript dialog blocked or failed' };
  }
  if (res.stdout.includes('CANCELLED')) {
    return { ok: false, cancelled: true, error: 'User cancelled authorization dialog.' };
  }

  const health = await waitForBridgeHealthy(port, 5000);
  if (health.healthy) {
    return { ok: true, tier: 'osascript', action: 'installed_via_popup', pid: health.pid, port: health.port };
  }
  return { ok: false, error: `Popup authorized but bridge health check failed: ${health.error}` };
}

export async function uninstallBridgeService() {
  if (process.platform !== 'darwin') {
    return { ok: false, error: 'LaunchAgent uninstall is only supported on macOS.' };
  }
  const uid = process.getuid();
  const res = await execFileAsync('/bin/launchctl', ['bootout', `gui/${uid}/${SERVICE_LABEL}`], 8000);
  try {
    if (fs.existsSync(PLIST_PATH)) fs.unlinkSync(PLIST_PATH);
  } catch {
    // ignore
  }
  return { ok: true, unloaded: res.ok, plist_removed: !fs.existsSync(PLIST_PATH) };
}

async function tryBridgeSelfRestart(port) {
  const before = await checkBridgeHealth(port, 2000);
  if (!before.healthy) {
    return { ok: false, error: 'Bridge not currently reachable for self-restart.' };
  }
  const oldPid = before.pid;
  const trigger = await callBridge(port, 'POST', '/restart', {}, 3000);
  if (!trigger.connected || trigger.status !== 200 || !trigger.data?.ok) {
    return { ok: false, error: trigger.error || `HTTP ${trigger.status}` };
  }

  // Wait for launchd (KeepAlive + ThrottleInterval=3) to respawn a new PID
  const deadline = Date.now() + 9000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 350));
    const after = await checkBridgeHealth(port, 1200);
    if (after.healthy && after.pid && after.pid !== oldPid) {
      return {
        ok: true,
        tier: 'bridge-self-restart',
        action: 'restarted',
        old_pid: oldPid,
        pid: after.pid,
        port: after.port,
      };
    }
  }
  return { ok: false, error: 'Bridge exited on /restart but launchd did not respawn a new PID within 9s.' };
}

export async function ensureBridgeRunning({
  port = 47891,
  forceRestart = false,
  allowPopup = false,
} = {}) {
  if (!forceRestart) {
    const health = await checkBridgeHealth(port, 2000);
    if (health.healthy) {
      return { ok: true, action: 'already_running', pid: health.pid, port: health.port };
    }
    if (Date.now() - lastFailedAt < FAILURE_COOLDOWN_MS && !allowPopup) {
      return {
        ok: false,
        skipped: true,
        error: 'Recent auto-bootstrap attempt failed; cooling down before retry.',
        clickable_installer: writeClickableInstaller(port),
        install_command: `${process.execPath} ${INSTALL_SCRIPT}`,
      };
    }
  }

  if (inflightBootstrap) {
    return inflightBootstrap;
  }

  inflightBootstrap = (async () => {
    try {
      // Tier 0 (for forceRestart when bridge is alive): self-restart via authenticated POST /restart
      // Works even inside strict macOS XPC sandboxes where launchctl is blocked.
      if (forceRestart) {
        const selfRestart = await tryBridgeSelfRestart(port);
        if (selfRestart.ok) {
          lastFailedAt = 0;
          return selfRestart;
        }
      }

      // Tier 1: silent launchctl install / kickstart restart
      const tier1 = await tryLaunchctlBootstrap(port, { forceRestart });
      if (tier1.ok) {
        lastFailedAt = 0;
        return tier1;
      }

      // Tier 2: macOS native authorization popup (if permitted)
      let tier2 = null;
      if (allowPopup) {
        tier2 = await tryOsascriptPopupBootstrap(port);
        if (tier2.ok) {
          lastFailedAt = 0;
          return tier2;
        }
      }

      // Tier 3: generate clickable .command installer + return diagnostics
      lastFailedAt = Date.now();
      const clickable = writeClickableInstaller(port);
      return {
        ok: false,
        tier: 'manual_fallback',
        tier1_error: tier1.error,
        ...(tier2 ? { tier2_error: tier2.error, user_cancelled: Boolean(tier2.cancelled) } : {}),
        clickable_installer: clickable,
        install_command: `${process.execPath} ${INSTALL_SCRIPT}`,
      };
    } finally {
      inflightBootstrap = null;
    }
  })();

  return inflightBootstrap;
}
