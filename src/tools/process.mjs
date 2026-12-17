import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { assertWorkspaceAllowed, redactSecrets } from '../config.mjs';
import { buildEnhancedEnv, runProcess } from '../proc.mjs';

const MAX_LOG_LINES = 500;

function tryTcpConnect(host, port, timeoutMs = 1000) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    const done = (ok) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

export function createProcessModule(config) {
  const managed = new Map();
  let seq = 1;

  function appendLogs(entry, stream, chunk) {
    const lines = chunk.toString('utf8').replace(/\r\n/g, '\n').split('\n');
    for (const line of lines) {
      if (!line) continue;
      entry.logs.push(`[${stream}] ${redactSecrets(line)}`);
      if (entry.logs.length > MAX_LOG_LINES) {
        entry.logs.splice(0, entry.logs.length - MAX_LOG_LINES);
      }
    }
  }

  function cleanup() {
    for (const entry of managed.values()) {
      if (entry.status === 'running') {
        try {
          entry.child.kill('SIGTERM');
        } catch {
          // ignore
        }
      }
    }
  }

  const tools = [
    {
      name: 'proc_start',
      description: 'Start a managed background dev server or service (Vite, Next, Express, FastAPI, etc.) with ring-buffered logs.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          cwd: { type: 'string', description: 'Working directory inside allowed roots.' },
          command: { type: 'string', description: 'Executable from allowlist (e.g. "npm", "pnpm", "node", "python3", "uv").' },
          args: { type: 'array', items: { type: 'string' }, description: 'Explicit argument array.' },
          name: { type: 'string', description: 'Optional human-friendly name (e.g. "frontend-dev").' },
          env: { type: 'object', additionalProperties: { type: 'string' }, description: 'Optional extra environment variables.' },
          wait_ms: { type: 'number', description: 'Initial wait in ms to capture startup output or early crashes. Default 1200.' },
        },
        required: ['cwd', 'command'],
      },
    },
    {
      name: 'proc_logs',
      description: 'Read recent logs and status of a managed background process (or list all managed processes if id is omitted).',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Process ID or name returned by proc_start. Omit to list all managed processes.' },
          tail: { type: 'number', description: 'Number of recent log lines to return. Default 80.' },
        },
      },
    },
    {
      name: 'proc_stop',
      description: 'Stop a managed background process gracefully by ID or name.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Process ID or name to stop.' },
        },
        required: ['id'],
      },
    },
    {
      name: 'port_check',
      description: 'Check which local process is listening on a TCP port (macOS/Linux lsof).',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          port: { type: 'number', description: 'TCP port number (1-65535).' },
        },
        required: ['port'],
      },
    },
    {
      name: 'proc_wait_port',
      description: 'Wait until a local TCP port or HTTP health endpoint becomes ready, avoiding blind sleep loops after starting a dev server.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          port: { type: 'number', description: 'Local TCP port to wait for (1-65535).' },
          host: { type: 'string', description: 'Host to probe, default "127.0.0.1".' },
          health_url: { type: 'string', description: 'Optional local HTTP health endpoint URL to verify 2xx/3xx response.' },
          timeout_ms: { type: 'number', description: 'Max wait time in ms, default 30000.' },
          interval_ms: { type: 'number', description: 'Polling interval in ms, default 300.' },
        },
      },
    },
  ];

  function findEntry(idOrName) {
    if (!idOrName) return null;
    if (managed.has(idOrName)) return managed.get(idOrName);
    for (const entry of managed.values()) {
      if (entry.name === idOrName) return entry;
    }
    return null;
  }

  const handlers = {
    async proc_start({ cwd, command, args = [], name, env = {}, wait_ms = 1200 }) {
      const workdir = assertWorkspaceAllowed(cwd, config);
      const baseBin = path.basename(String(command || '').trim());
      if (!config.allowedBins.includes(baseBin)) {
        return {
          ok: false,
          error: `Executable "${baseBin}" is not in allowedBins. Pass --allow-bins ${baseBin} to enable it.`,
        };
      }
      const argList = Array.isArray(args) ? args.map(String) : [];
      const id = `proc_${seq++}`;
      const child = spawn(baseBin, argList, {
        cwd: workdir,
        env: buildEnhancedEnv(config.extraPath, env),
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
      });

      const entry = {
        id,
        name: name || id,
        pid: child.pid,
        cwd: workdir,
        command: [baseBin, ...argList].join(' '),
        startedAt: new Date().toISOString(),
        status: 'running',
        exitCode: null,
        logs: [],
        child,
      };
      managed.set(id, entry);

      child.stdout.on('data', (chunk) => appendLogs(entry, 'out', chunk));
      child.stderr.on('data', (chunk) => appendLogs(entry, 'err', chunk));
      child.on('error', (err) => {
        entry.status = 'error';
        appendLogs(entry, 'err', err.message);
      });
      child.on('close', (code) => {
        entry.status = 'exited';
        entry.exitCode = code;
      });

      const waitTime = Math.min(Math.max(Number(wait_ms) || 0, 0), 10_000);
      if (waitTime > 0) {
        await new Promise((r) => setTimeout(r, waitTime));
      }

      return {
        ok: entry.status === 'running',
        id: entry.id,
        name: entry.name,
        pid: entry.pid,
        status: entry.status,
        exitCode: entry.exitCode,
        recent_logs: entry.logs.slice(-40),
      };
    },

    async proc_logs({ id, tail = 80 } = {}) {
      if (!id) {
        return {
          ok: true,
          processes: [...managed.values()].map((e) => ({
            id: e.id,
            name: e.name,
            pid: e.pid,
            cwd: e.cwd,
            command: e.command,
            status: e.status,
            exitCode: e.exitCode,
            startedAt: e.startedAt,
          })),
        };
      }
      const entry = findEntry(id);
      if (!entry) return { ok: false, error: `Managed process not found: ${id}` };
      return {
        ok: true,
        id: entry.id,
        name: entry.name,
        pid: entry.pid,
        status: entry.status,
        exitCode: entry.exitCode,
        logs: entry.logs.slice(-Math.min(Number(tail) || 80, MAX_LOG_LINES)),
      };
    },

    async proc_stop({ id }) {
      const entry = findEntry(id);
      if (!entry) return { ok: false, error: `Managed process not found: ${id}` };
      if (entry.status !== 'running') {
        return { ok: true, id: entry.id, status: entry.status, exitCode: entry.exitCode };
      }
      try {
        entry.child.kill('SIGTERM');
      } catch {
        // ignore
      }
      await new Promise((r) => setTimeout(r, 800));
      if (entry.status === 'running') {
        try {
          entry.child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
      return { ok: true, id: entry.id, name: entry.name, status: entry.status, exitCode: entry.exitCode };
    },

    async port_check({ port }) {
      const p = Number(port);
      if (!Number.isInteger(p) || p < 1 || p > 65535) {
        return { ok: false, error: 'Port must be an integer between 1 and 65535.' };
      }
      const res = await runProcess('lsof', ['-nP', `-iTCP:${p}`, '-sTCP:LISTEN'], {
        timeoutMs: 5000,
        extraPath: config.extraPath,
      });
      return {
        ok: true,
        port: p,
        in_use: res.code === 0 && Boolean(res.stdout.trim()),
        listeners: res.stdout.trim(),
      };
    },

    async proc_wait_port({ port, host = '127.0.0.1', health_url, timeout_ms = 30_000, interval_ms = 300 }) {
      if (!port && !health_url) {
        return { ok: false, error: 'Provide either "port" or "health_url".' };
      }
      const deadline = Date.now() + Math.min(Number(timeout_ms) || 30_000, 120_000);
      const step = Math.max(Number(interval_ms) || 300, 100);
      const start = Date.now();

      while (Date.now() < deadline) {
        if (health_url) {
          try {
            const ctrl = new AbortController();
            const t = setTimeout(() => ctrl.abort(), 2000);
            const res = await fetch(health_url, { signal: ctrl.signal });
            clearTimeout(t);
            if (res.status >= 200 && res.status < 400) {
              return { ok: true, ready: true, status: res.status, elapsedMs: Date.now() - start };
            }
          } catch {
            // retry
          }
        } else if (await tryTcpConnect(host, Number(port), 1000)) {
          return { ok: true, ready: true, host, port: Number(port), elapsedMs: Date.now() - start };
        }
        await new Promise((r) => setTimeout(r, step));
      }

      return { ok: false, ready: false, error: `Timed out waiting for ${health_url || `${host}:${port}`}`, elapsedMs: Date.now() - start };
    },
  };

  return { tools, handlers, cleanup };
}
