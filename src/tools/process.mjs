import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { assertWorkspaceAllowed, isWithinRoots, redactSecrets } from '../config.mjs';
import { buildEnhancedEnv, killProcessTree, runProcess, spawnCrossPlatform } from '../proc.mjs';
import { resolveSshHostAlias } from './ssh.mjs';

const MAX_LOG_LINES = 500;
const MAX_LOCAL_READ_BYTES = 256 * 1024;

function shellQuotePosix(str) {
  return `'${String(str).replace(/'/g, `'\\''`)}'`;
}

function assertReadableLogPath(logPath, config) {
  const raw = String(logPath || '').trim();
  if (!raw) throw new Error('Missing log_path.');
  const resolved = path.resolve(raw);
  const extraTempRoots = [os.tmpdir()];
  if (process.platform !== 'win32') {
    extraTempRoots.push('/tmp', '/private/tmp');
  }
  const allowed = [...(config.allowedRoots || []), ...extraTempRoots];
  if (!isWithinRoots(resolved, allowed)) {
    throw new Error(`Log path "${resolved}" is outside allowed roots and temp directories.`);
  }
  return resolved;
}

function readLocalLogTail(filePath, maxLines = 200) {
  if (!fs.existsSync(filePath)) return { exists: false, lines: [] };
  const stat = fs.statSync(filePath);
  const start = Math.max(0, stat.size - MAX_LOCAL_READ_BYTES);
  const length = stat.size - start;
  let text = '';
  if (length > 0) {
    const fd = fs.openSync(filePath, 'r');
    try {
      const buf = Buffer.alloc(length);
      fs.readSync(fd, buf, 0, length, start);
      text = buf.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  }
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return { exists: true, lines: lines.slice(-maxLines) };
}

function isLocalPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function compilePattern(pattern, caseInsensitive = false) {
  if (!pattern) return null;
  const flags = caseInsensitive ? 'i' : '';
  try {
    return new RegExp(pattern, flags);
  } catch {
    const escaped = String(pattern).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(escaped, flags);
  }
}

function assertWaitSshHost(host, config) {
  const { host: resolved, resolvedFrom } = resolveSshHostAlias(host);
  if (!resolved || /[\s;|&$`()]/.test(resolved)) {
    throw new Error(`Invalid SSH host: ${host}`);
  }
  if (Array.isArray(config.sshHostAllowlist) && config.sshHostAllowlist.length > 0) {
    if (!config.sshHostAllowlist.includes(resolved)) {
      throw new Error(
        `SSH host "${resolved}" is not in sshHostAllowlist ([${config.sshHostAllowlist.join(', ')}]).`
      );
    }
  }
  return { host: resolved, resolvedFrom };
}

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
        killProcessTree(entry.child, false);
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
      description: 'Check which local process is listening on a TCP port (macOS/Linux lsof, Windows netstat).',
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
    {
      name: 'proc_wait',
      description: 'Wait in-turn for a short-running local or remote SSH task (log file pattern match, PID/managed-process exit, or fixed sleep) without ending the conversation turn. Capped at 50s per call (safely under 60s MCP client timeout); returns ok=true with status="pending" and latest log tail if not yet finished so the caller can call proc_wait again.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          host: { type: 'string', description: 'Optional SSH host alias from ~/.ssh/config (or user@host) for remote log/PID polling. Omit for local machine.' },
          log_path: { type: 'string', description: 'Optional local or remote log file path to poll (local allows allowedRoots and temp/tmp dirs).' },
          pattern: { type: 'string', description: 'Optional regex (or literal substring) to match in log_path or managed proc_id logs; returns immediately on match.' },
          case_insensitive: { type: 'boolean', description: 'Case-insensitive pattern matching. Default false.' },
          pid: { type: 'number', description: 'Optional local or remote OS process ID to watch until exit (can be combined with log_path/pattern).' },
          proc_id: { type: 'string', description: 'Optional managed process ID or name from proc_start (local only).' },
          job_id: { type: 'string', description: 'Optional persistent job ID from job_submit; auto-resolves host, pid, log_path, and pattern.' },
          max_wait_sec: { type: 'number', description: 'Max seconds to wait in this call (default 35, capped at 50).' },
          interval_sec: { type: 'number', description: 'Polling interval in seconds (default 5 for SSH, 2 for local; min 0.5, max 30).' },
          tail_lines: { type: 'number', description: 'Number of recent log lines to return (default 40, max 200).' },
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
      const rawBin = path.basename(String(command || '').trim());
      const normalizedBin = process.platform === 'win32' ? rawBin.replace(/\.(exe|cmd|bat)$/i, '') : rawBin;
      if (!config.allowedBins.includes(rawBin) && !config.allowedBins.includes(normalizedBin)) {
        return {
          ok: false,
          error: `Executable "${rawBin}" is not in allowedBins. Pass --allow-bins ${rawBin} to enable it.`,
        };
      }
      const argList = Array.isArray(args) ? args.map(String) : [];
      const id = `proc_${seq++}`;
      const child = spawnCrossPlatform(rawBin, argList, {
        cwd: workdir,
        env: buildEnhancedEnv(config.extraPath, env),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });

      const entry = {
        id,
        name: name || id,
        pid: child.pid,
        cwd: workdir,
        command: [rawBin, ...argList].join(' '),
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
      killProcessTree(entry.child, false);
      await new Promise((r) => setTimeout(r, 800));
      if (entry.status === 'running') {
        killProcessTree(entry.child, true);
      }
      return { ok: true, id: entry.id, name: entry.name, status: entry.status, exitCode: entry.exitCode };
    },

    async port_check({ port }) {
      const p = Number(port);
      if (!Number.isInteger(p) || p < 1 || p > 65535) {
        return { ok: false, error: 'Port must be an integer between 1 and 65535.' };
      }
      if (process.platform === 'win32') {
        const res = await runProcess('netstat', ['-ano', '-p', 'TCP'], {
          timeoutMs: 5000,
          extraPath: config.extraPath,
        });
        const lines = (res.stdout || '')
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l.includes(`:${p}`) && /LISTENING/i.test(l));
        return {
          ok: true,
          port: p,
          in_use: lines.length > 0,
          listeners: lines.join('\n'),
        };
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

    async proc_wait({
      host,
      log_path,
      pattern,
      case_insensitive = false,
      pid,
      proc_id,
      job_id,
      max_wait_sec = 35,
      interval_sec,
      tail_lines = 40,
    } = {}) {
      const start = Date.now();
      const waitSec = Math.min(Math.max(Number(max_wait_sec) || 35, 0.5), 50);

      if (job_id) {
        const cleanJobId = String(job_id).replace(/[^a-zA-Z0-9_-]/g, '');
        const jobFile = path.join(config.jobsDir, `${cleanJobId}.json`);
        if (!fs.existsSync(jobFile)) {
          return { ok: false, error: `Job not found: ${job_id}` };
        }
        const job = JSON.parse(fs.readFileSync(jobFile, 'utf8'));
        if (job.status !== 'running') {
          return {
            ok: true,
            status: job.status === 'succeeded' ? 'exited' : job.status,
            job_id: job.id,
            job_status: job.status,
            exit_code: job.exit_code,
            matched: Boolean(job.pattern_matched_at),
            host: job.host || 'local',
            log_path: job.log_path,
            tail: job.tail || (job.log_path && !job.host ? readLocalLogTail(job.log_path, tail_lines).lines.join('\n') : ''),
            polls: 1,
            elapsed_sec: 0,
          };
        }
        if (!host && job.host) host = job.host;
        if (!log_path && job.log_path) log_path = job.log_path;
        if ((pid === undefined || pid === null) && job.pid) pid = job.pid;
        if (!pattern && job.pattern) pattern = job.pattern;
      }

      const isRemote = Boolean(host && String(host).trim());
      const defaultInterval = isRemote ? 5 : 2;
      const stepMs = Math.round(Math.min(Math.max(Number(interval_sec) || defaultInterval, 0.2), 30) * 1000);
      const tailCount = Math.min(Math.max(Number(tail_lines) || 40, 1), 200);
      const scanLines = Math.max(tailCount, 200);
      const regex = compilePattern(pattern, Boolean(case_insensitive));
      const targetPid = pid !== undefined && pid !== null ? Number(pid) : null;
      if (targetPid !== null && (!Number.isInteger(targetPid) || targetPid <= 0)) {
        return { ok: false, error: 'pid must be a positive integer.' };
      }
      if (proc_id && isRemote) {
        return { ok: false, error: 'proc_id is only supported for local managed processes (omit host).' };
      }

      if (!log_path && targetPid === null && !proc_id) {
        await new Promise((r) => setTimeout(r, Math.round(waitSec * 1000)));
        const elapsedSec = Number(((Date.now() - start) / 1000).toFixed(1));
        return {
          ok: true,
          status: 'slept',
          matched: false,
          waited_sec: waitSec,
          elapsed_sec: elapsedSec,
        };
      }

      let resolvedLocalLog = null;
      let sshTarget = null;
      let sshResolvedFrom = null;
      if (isRemote) {
        const resolved = assertWaitSshHost(host, config);
        sshTarget = resolved.host;
        sshResolvedFrom = resolved.resolvedFrom;
      } else if (log_path) {
        resolvedLocalLog = assertReadableLogPath(log_path, config);
      }

      const deadline = start + Math.round(waitSec * 1000);
      let polls = 0;
      let lastTail = [];
      let logExists = false;

      while (true) {
        polls += 1;
        let lines = [];
        let pidAlive = null;
        let managedExitCode = null;

        if (proc_id) {
          const entry = findEntry(proc_id);
          if (!entry) return { ok: false, error: `Managed process not found: ${proc_id}` };
          lines = entry.logs.slice(-scanLines);
          logExists = true;
          pidAlive = entry.status === 'running';
          managedExitCode = entry.exitCode;
        } else if (isRemote) {
          const parts = [];
          if (targetPid !== null) {
            parts.push(`kill -0 ${targetPid} 2>/dev/null && echo "__PID_ALIVE__" || echo "__PID_EXITED__"`);
          }
          if (log_path) {
            const qPath = shellQuotePosix(String(log_path).trim());
            parts.push(`echo "__LOG_SEP__"`);
            parts.push(`if [ -f ${qPath} ]; then tail -n ${scanLines} -- ${qPath}; else echo "__LOG_MISSING__"; fi`);
          }
          const res = await runProcess(
            'ssh',
            ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'StrictHostKeyChecking=accept-new', sshTarget, parts.join('; ')],
            { timeoutMs: 20_000, extraPath: config.extraPath }
          );
          if (res.code !== 0 && !res.stdout) {
            return {
              ok: false,
              host: sshTarget,
              ...(sshResolvedFrom ? { alias_resolved_from: sshResolvedFrom } : {}),
              error: res.stderr?.trim() || `SSH poll failed with code ${res.code}`,
              elapsed_sec: Number(((Date.now() - start) / 1000).toFixed(1)),
              polls,
            };
          }
          const rawOut = (res.stdout || '').replace(/\r\n/g, '\n');
          if (targetPid !== null) {
            pidAlive = rawOut.includes('__PID_ALIVE__');
          }
          if (log_path) {
            const sepIdx = rawOut.indexOf('__LOG_SEP__\n');
            const logPart = sepIdx >= 0 ? rawOut.slice(sepIdx + '__LOG_SEP__\n'.length) : rawOut;
            if (logPart.trim() === '__LOG_MISSING__') {
              logExists = false;
              lines = [];
            } else {
              logExists = true;
              lines = logPart.split('\n').filter((l, i, arr) => !(i === arr.length - 1 && l === ''));
            }
          }
        } else {
          if (targetPid !== null) {
            pidAlive = isLocalPidAlive(targetPid);
          }
          if (resolvedLocalLog) {
            const read = readLocalLogTail(resolvedLocalLog, scanLines);
            logExists = read.exists;
            lines = read.lines;
          }
        }

        const redactedLines = lines.map((l) => redactSecrets(l));
        lastTail = redactedLines.slice(-tailCount);

        if (regex && redactedLines.length > 0) {
          const matchedLines = redactedLines.filter((l) => regex.test(l));
          if (matchedLines.length > 0) {
            return {
              ok: true,
              status: 'matched',
              matched: true,
              ...(sshTarget ? { host: sshTarget } : {}),
              ...(sshResolvedFrom ? { alias_resolved_from: sshResolvedFrom } : {}),
              ...(log_path ? { log_path: resolvedLocalLog || log_path, log_exists: logExists } : {}),
              ...(targetPid !== null ? { pid: targetPid, pid_alive: pidAlive } : {}),
              ...(proc_id ? { proc_id, pid_alive: pidAlive, exitCode: managedExitCode } : {}),
              pattern,
              matched_lines: matchedLines.slice(-10),
              tail: lastTail.join('\n'),
              polls,
              elapsed_sec: Number(((Date.now() - start) / 1000).toFixed(1)),
            };
          }
        }

        if (pidAlive === false) {
          return {
            ok: true,
            status: 'exited',
            matched: false,
            ...(sshTarget ? { host: sshTarget } : {}),
            ...(sshResolvedFrom ? { alias_resolved_from: sshResolvedFrom } : {}),
            ...(log_path ? { log_path: resolvedLocalLog || log_path, log_exists: logExists } : {}),
            ...(targetPid !== null ? { pid: targetPid, pid_alive: false } : {}),
            ...(proc_id ? { proc_id, pid_alive: false, exitCode: managedExitCode } : {}),
            tail: lastTail.join('\n'),
            polls,
            elapsed_sec: Number(((Date.now() - start) / 1000).toFixed(1)),
          };
        }

        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        await new Promise((r) => setTimeout(r, Math.min(stepMs, remaining)));
      }

      const elapsedSec = Number(((Date.now() - start) / 1000).toFixed(1));
      return {
        ok: true,
        status: 'pending',
        matched: false,
        ...(sshTarget ? { host: sshTarget } : {}),
        ...(sshResolvedFrom ? { alias_resolved_from: sshResolvedFrom } : {}),
        ...(log_path ? { log_path: resolvedLocalLog || log_path, log_exists: logExists } : {}),
        ...(targetPid !== null ? { pid: targetPid, pid_alive: true } : {}),
        ...(proc_id ? { proc_id, pid_alive: true } : {}),
        ...(pattern ? { pattern } : {}),
        tail: lastTail.join('\n'),
        polls,
        elapsed_sec: elapsedSec,
        hint: `Condition not yet met within ${waitSec}s. Call proc_wait again to continue waiting in the same turn instead of ending the turn.`,
      };
    },
  };

  return { tools, handlers, cleanup };
}
