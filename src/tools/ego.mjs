import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runProcess } from '../proc.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const INSTALL_SCRIPT = path.resolve(__dirname, '../../bin/install-ego-bridge.mjs');
const TOKEN_PATH = path.join(os.homedir(), '.dev-bridge-mcp', 'ego-bridge.token');

function readBridgeToken() {
  try {
    if (!fs.existsSync(TOKEN_PATH)) return null;
    return fs.readFileSync(TOKEN_PATH, 'utf8').trim() || null;
  } catch {
    return null;
  }
}

function callBridge(port, method, reqPath, payload = null, timeoutMs = 120_000) {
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

export function createEgoModule(config) {
  const tools = [
    {
      name: 'ego_status',
      description: 'Check ego-browser CLI and macOS host-bridge daemon availability (required when running inside sandboxed GUI apps like Gemini App so ego-browser can reach ego lite via macOS XPC).',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'ego_exec',
      description: 'Execute ego-browser commands or multi-line JavaScript automation scripts (TaskSpace, goto, snapshot, click, fill, screenshot, mouse, keyboard, evaluate, fetch, cdp) via the host-bridge daemon (with direct CLI fallback).',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          script: {
            type: 'string',
            description: 'JavaScript code to run in "ego-browser nodejs" (supports multi-line ESM, TaskSpace APIs, etc.). Mutually optional with args.',
          },
          args: {
            type: 'array',
            items: { type: 'string' },
            description: 'Explicit ego-browser CLI arguments (e.g. ["skill"], ["import", "list"], ["--version"]). Defaults to ["nodejs"] when script is provided.',
          },
          timeout_ms: {
            type: 'number',
            description: 'Execution timeout in ms, default 120000.',
          },
        },
      },
    },
  ];

  const handlers = {
    async ego_status() {
      const port = config.egoBridgePort || 47891;
      const health = await callBridge(port, 'GET', '/health', null, 3000);
      const installCmd = `${process.execPath} ${INSTALL_SCRIPT}`;

      if (health.connected && health.status === 200 && health.data?.ok) {
        const ver = await callBridge(port, 'POST', '/run', { args: ['--version'], timeoutMs: 5000 }, 8000);
        return {
          ok: true,
          mode: 'host-bridge',
          bridge_port: port,
          bridge_pid: health.data.pid,
          ego_version: (ver.data?.stdout || ver.data?.stderr || '').trim(),
          install_command: installCmd,
        };
      }

      const directVer = await runProcess('ego-browser', ['--version'], { timeoutMs: 5000, extraPath: config.extraPath });
      return {
        ok: true,
        mode: 'direct-only',
        bridge_running: false,
        bridge_port: port,
        bridge_error: health.error,
        ego_cli_available: directVer.code === 0,
        ego_version: (directVer.stdout || directVer.stderr).trim() || null,
        hint: 'When running inside Gemini App, run install_command once in your Mac terminal to enable full XPC access to ego lite.',
        install_command: installCmd,
      };
    },

    async ego_exec({ script, args, timeout_ms = 120_000 } = {}) {
      const port = config.egoBridgePort || 47891;
      let finalArgs = Array.isArray(args) && args.length > 0 ? args.map(String) : null;
      let stdinText = '';

      if (typeof script === 'string' && script.trim()) {
        if (!finalArgs) finalArgs = ['nodejs'];
        stdinText = script;
      } else if (!finalArgs) {
        return { ok: false, error: 'Provide either "script" (for ego-browser nodejs) or "args" (for ego-browser CLI).' };
      }

      // 1. Prefer host-side LaunchAgent bridge (outside Gemini App XPC sandbox)
      const bridgeRes = await callBridge(
        port,
        'POST',
        '/run',
        { args: finalArgs, stdin: stdinText, timeoutMs: timeout_ms },
        timeout_ms + 5000
      );

      if (bridgeRes.connected && bridgeRes.status === 200 && bridgeRes.data) {
        return {
          ...bridgeRes.data,
          via: 'host-bridge',
        };
      }

      // 2. Fallback to direct CLI execution (works in unsandboxed hosts like Claude Code / Codex)
      const directArgs = stdinText && finalArgs.length === 1 && finalArgs[0] === 'nodejs'
        ? ['nodejs', '-e', stdinText]
        : finalArgs;

      const direct = await runProcess('ego-browser', directArgs, {
        timeoutMs: timeout_ms,
        extraPath: config.extraPath,
      });

      const xpcBlocked = /hiservices-xpcservice|Failed to start ego lite/i.test(direct.stderr);
      return {
        ok: direct.code === 0,
        via: 'direct',
        code: direct.code,
        elapsedMs: direct.elapsedMs,
        timedOut: direct.timedOut,
        stdout: direct.stdout,
        stderr: direct.stderr,
        ...(xpcBlocked
          ? {
              hint: `ego-browser was blocked by macOS XPC sandbox inside GUI app. Run once in Terminal: ${process.execPath} ${INSTALL_SCRIPT}`,
            }
          : {}),
      };
    },
  };

  return { tools, handlers };
}
