#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildEnhancedEnv, killProcessTree, spawnCrossPlatform } from '../src/proc.mjs';

const DEFAULT_PORT = Number(process.env.DEV_BRIDGE_EGO_PORT || 47891);
const STATE_DIR = path.join(os.homedir(), '.dev-bridge-mcp');
const TOKEN_PATH = path.join(STATE_DIR, 'ego-bridge.token');

export const HOST_BRIDGE_ALLOWED_CMDS = ['ego-browser', 'lark-cli', 'cua-driver', 'gh', 'colab'];
const ALLOWED_CMD_SET = new Set(HOST_BRIDGE_ALLOWED_CMDS);
const ALLOWED_CDP_BROWSER_BINS = new Set([
  'google chrome', 'microsoft edge', 'brave browser', 'chromium',
  'chrome.exe', 'msedge.exe', 'brave.exe',
  'google-chrome', 'google-chrome-stable', 'chromium-browser', 'microsoft-edge', 'microsoft-edge-stable', 'brave-browser', 'brave',
]);
const cdpChildren = new Map();

function ensureToken() {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  if (fs.existsSync(TOKEN_PATH)) {
    const existing = fs.readFileSync(TOKEN_PATH, 'utf8').trim();
    if (existing.length >= 32) return existing;
  }
  const token = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(TOKEN_PATH, `${token}\n`, { mode: 0o600 });
  try {
    fs.chmodSync(TOKEN_PATH, 0o600);
  } catch {
    // ignore
  }
  return token;
}

function runHostCommand(cmd, args, { stdinText = '', timeoutMs = 120_000, cwd } = {}) {
  return new Promise((resolve) => {
    const start = Date.now();
    const child = spawnCrossPlatform(cmd, args, {
      cwd: cwd && fs.existsSync(cwd) ? cwd : os.homedir(),
      env: buildEnhancedEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const maxChars = 120_000;

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child, false);
      setTimeout(() => killProcessTree(child, true), 3000).unref();
    }, Math.min(Math.max(Number(timeoutMs) || 120_000, 1000), 600_000));

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
      if (stdout.length > maxChars * 2) stdout = `[...truncated...]\n${stdout.slice(-maxChars)}`;
    });

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
      if (stderr.length > maxChars * 2) stderr = `[...truncated...]\n${stderr.slice(-maxChars)}`;
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ ok: false, code: -1, stdout, stderr: `${stderr}\n${err.message}`.trim(), elapsedMs: Date.now() - start, timedOut });
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({
        ok: code === 0,
        code: code ?? -1,
        stdout: stdout.length > maxChars ? `[...truncated...]\n${stdout.slice(-maxChars)}` : stdout,
        stderr: stderr.length > maxChars ? `[...truncated...]\n${stderr.slice(-maxChars)}` : stderr,
        elapsedMs: Date.now() - start,
        timedOut,
      });
    });

    if (stdinText) {
      child.stdin.write(stdinText);
    }
    child.stdin.end();
  });
}

function readJsonBody(req, limitBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > limitBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(new Error(`Invalid JSON body: ${err.message}`));
      }
    });
    req.on('error', reject);
  });
}

export function startEgoHostBridge({ port = DEFAULT_PORT, host = '127.0.0.1', onRestart } = {}) {
  const token = ensureToken();

  const server = http.createServer(async (req, res) => {
    const send = (status, body) => {
      const payload = JSON.stringify(body);
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(payload);
    };

    const auth = req.headers.authorization || '';
    if (auth !== `Bearer ${token}`) {
      send(401, { ok: false, error: 'Unauthorized' });
      return;
    }

    if (req.method === 'GET' && req.url === '/health') {
      send(200, {
        ok: true,
        pid: process.pid,
        port: server.address()?.port || port,
        uptimeSec: Math.floor(process.uptime()),
        allowed_cmds: HOST_BRIDGE_ALLOWED_CMDS,
      });
      return;
    }

    if (req.method === 'POST' && req.url === '/restart') {
      send(200, { ok: true, restarting: true, old_pid: process.pid });
      setTimeout(() => {
        if (typeof onRestart === 'function') {
          onRestart(server);
          return;
        }
        server.close(() => process.exit(0));
        setTimeout(() => process.exit(0), 1000).unref();
      }, 50).unref();
      return;
    }

    if (req.method === 'POST' && req.url === '/run') {
      try {
        const body = await readJsonBody(req);
        const cmd = typeof body.cmd === 'string' && body.cmd.trim() ? path.basename(body.cmd.trim()) : 'ego-browser';
        if (!ALLOWED_CMD_SET.has(cmd)) {
          send(400, { ok: false, error: `Command "${cmd}" is not allowed on host bridge.` });
          return;
        }
        const args = Array.isArray(body.args) ? body.args.map(String) : [];
        if (args.length === 0) {
          send(400, { ok: false, error: 'Missing args array' });
          return;
        }
        const result = await runHostCommand(cmd, args, {
          stdinText: typeof body.stdin === 'string' ? body.stdin : '',
          timeoutMs: body.timeoutMs,
          cwd: typeof body.cwd === 'string' ? body.cwd : undefined,
        });
        send(200, result);
      } catch (err) {
        send(400, { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    if (req.method === 'POST' && req.url === '/launch-cdp') {
      try {
        const body = await readJsonBody(req);
        const executable = typeof body.executable === 'string' ? body.executable.trim() : '';
        const base = path.basename(executable).toLowerCase();
        if (!executable || !ALLOWED_CDP_BROWSER_BINS.has(base) || !fs.existsSync(executable)) {
          send(400, { ok: false, error: `Unsupported or missing browser executable: ${executable}` });
          return;
        }
        const args = Array.isArray(body.args) ? body.args.map(String) : [];
        const cdpPort = Number(body.cdpPort) || 9222;
        const child = spawnCrossPlatform(executable, args, {
          detached: true,
          stdio: 'ignore',
          env: buildEnhancedEnv(),
          windowsHide: Boolean(body.headless),
        });
        child.unref();
        cdpChildren.set(cdpPort, { pid: child.pid, executable });
        send(200, { ok: true, pid: child.pid, cdpPort });
      } catch (err) {
        send(400, { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    if (req.method === 'POST' && req.url === '/stop-cdp') {
      try {
        const body = await readJsonBody(req);
        const cdpPort = Number(body.cdpPort) || 9222;
        const tracked = cdpChildren.get(cdpPort);
        const targetPid = tracked?.pid || Number(body.pid);
        if (!targetPid) {
          send(404, { ok: false, error: `No tracked CDP browser on port ${cdpPort}` });
          return;
        }
        await killProcessTree(targetPid);
        cdpChildren.delete(cdpPort);
        send(200, { ok: true, stopped: true, pid: targetPid, cdpPort });
      } catch (err) {
        send(400, { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    send(404, { ok: false, error: 'Not found' });
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(port, host, () => {
      const actualPort = server.address().port;
      process.stderr.write(`[ego-host-bridge] listening on ${host}:${actualPort} (pid=${process.pid})\n`);
      resolve({ server, port: actualPort, token });
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  startEgoHostBridge().catch((err) => {
    process.stderr.write(`[ego-host-bridge] failed to start: ${err.message}\n`);
    process.exit(1);
  });
}
