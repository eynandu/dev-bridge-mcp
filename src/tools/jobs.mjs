import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertWorkspaceAllowed, isWithinRoots, redactSecrets, safeRealpath } from '../config.mjs';
import { runProcess } from '../proc.mjs';
import { resolveSshHostAlias } from './ssh.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RUNNER_SCRIPT = path.resolve(__dirname, '../../bin/job-runner.mjs');
const MAX_READ_BYTES = 256 * 1024;

const DANGEROUS_REMOTE_PATTERNS = [
  /\brm\s+-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*\s+\/(\s|$|\*)/,
  /\brm\s+-[a-zA-Z]*f[a-zA-Z]*r[a-zA-Z]*\s+\/(\s|$|\*)/,
  /\bmkfs(\.[a-z0-9]+)?\b/i,
  /\bdd\s+if=/i,
  /\b(shutdown|reboot|poweroff|halt)\b/i,
  /\bDROP\s+(DATABASE|SCHEMA)\b/i,
];

function sanitizeId(raw) {
  return String(raw || '').replace(/[^a-zA-Z0-9_-]/g, '');
}

function shellQuotePosix(str) {
  return `'${String(str).replace(/'/g, `'\\''`)}'`;
}

function isLocalPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function readLocalLogTail(filePath, maxLines = 40) {
  if (!filePath || !fs.existsSync(filePath)) return '';
  try {
    const stat = fs.statSync(filePath);
    const start = Math.max(0, stat.size - MAX_READ_BYTES);
    const length = stat.size - start;
    if (length <= 0) return '';
    const fd = fs.openSync(filePath, 'r');
    let text = '';
    try {
      const buf = Buffer.alloc(length);
      fs.readSync(fd, buf, 0, length, start);
      text = buf.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
    const lines = text.replace(/\r\n/g, '\n').split('\n');
    if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
    return lines.slice(-maxLines).map((l) => redactSecrets(l)).join('\n');
  } catch {
    return '';
  }
}

function atomicWriteJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp_${process.pid}_${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  try {
    fs.renameSync(tmp, filePath);
  } catch {
    fs.copyFileSync(tmp, filePath);
    try {
      fs.unlinkSync(tmp);
    } catch {
      // ignore
    }
  }
}

function appendPlannerNoteSync(job) {
  if (job.planner_notified || !job.plan_file || !job.task_id || !fs.existsSync(job.plan_file)) return false;
  try {
    const plan = JSON.parse(fs.readFileSync(job.plan_file, 'utf8'));
    const task = (plan.tasks || []).find((t) => t.id === job.task_id);
    if (!task) return false;
    if (!Array.isArray(task.notes)) task.notes = [];
    const noteText = `[job:${job.id}] ${job.status} (exit=${job.exit_code ?? 'n/a'}, ${job.elapsed_sec}s, log=${job.log_path || 'n/a'})`;
    task.notes.push({ at: new Date().toISOString(), text: noteText });
    task.updated_at = new Date().toISOString();
    plan.updated_at = new Date().toISOString();
    atomicWriteJson(job.plan_file, plan);
    return true;
  } catch {
    return false;
  }
}

function findPlanFile(plansDir, planId, cwd) {
  if (!planId || !plansDir || !fs.existsSync(plansDir)) return null;
  const clean = String(planId).replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]/g, '');
  if (!clean) return null;
  if (cwd) {
    const real = safeRealpath(cwd);
    const base =
      path
        .basename(real)
        .toLowerCase()
        .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48) || 'plan';
    const hash = crypto.createHash('sha256').update(real).digest('hex').slice(0, 8);
    const exact = path.join(plansDir, `${base}-${hash}`, `${clean}.json`);
    if (fs.existsSync(exact)) return exact;
  }
  const matches = [];
  for (const entry of fs.readdirSync(plansDir, { withFileTypes: true })) {
    const full = path.join(plansDir, entry.name);
    if (entry.isDirectory()) {
      const candidate = path.join(full, `${clean}.json`);
      if (fs.existsSync(candidate)) matches.push(candidate);
    } else if (entry.isFile() && entry.name === `${clean}.json`) {
      matches.push(full);
    }
  }
  return matches.length === 1 ? matches[0] : null;
}

function assertReadableLocalLog(logPath, config) {
  const resolved = path.resolve(String(logPath).trim());
  const extraTemp = process.platform === 'win32' ? [os.tmpdir()] : [os.tmpdir(), '/tmp', '/private/tmp'];
  const allowed = [...(config.allowedRoots || []), ...extraTemp];
  if (!isWithinRoots(resolved, allowed)) {
    throw new Error(`Log path "${resolved}" is outside allowed roots and temp directories.`);
  }
  return resolved;
}

export function createJobsModule(config) {
  const jobsDir = safeRealpath(config.jobsDir);

  function jobMetaPath(jobId) {
    const clean = sanitizeId(jobId);
    if (!clean) throw new Error('Invalid job_id.');
    return path.join(jobsDir, `${clean}.json`);
  }

  function loadJob(jobId) {
    const file = jobMetaPath(jobId);
    if (!fs.existsSync(file)) throw new Error(`Job not found: ${jobId}`);
    return { job: JSON.parse(fs.readFileSync(file, 'utf8')), file };
  }

  function assertHostAllowed(host) {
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

  function resolveWebhookUrl(webhookUrl, webhookName) {
    if (webhookUrl && /^https?:\/\//i.test(String(webhookUrl).trim())) {
      return String(webhookUrl).trim();
    }
    const named = webhookName ? config.notifications?.webhooks?.[webhookName] : null;
    if (named && /^https?:\/\//i.test(String(named).trim())) {
      return String(named).trim();
    }
    const defaultUrl = config.notifications?.webhookUrl;
    if (defaultUrl && /^https?:\/\//i.test(String(defaultUrl).trim())) {
      return String(defaultUrl).trim();
    }
    return null;
  }

  const tools = [
    {
      name: 'job_submit',
      description: 'Submit a detached, persistent long-running job (5 min to multi-hour builds, tests, training, renders, or remote SSH batches) OR attach to an already-running PID (attach_pid) that survives MCP/client restarts and session compaction. Stores ledger under ~/.dev-bridge-mcp/jobs/, supports max_runtime_sec guard, optional planner task linkage, and pluggable OS/Webhook completion notifications.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Optional human-friendly job name (e.g. "full-e2e-suite").' },
          cwd: { type: 'string', description: 'Local working directory inside allowed roots (required for local command jobs).' },
          command: { type: 'string', description: 'Executable from allowedBins (local) OR shell command string (remote SSH when host is set). Omit when using attach_pid.' },
          args: { type: 'array', items: { type: 'string' }, description: 'Explicit argument array for local commands (shell: false).' },
          attach_pid: { type: 'number', description: 'Optional existing local or remote OS PID to adopt into persistent tracking & completion notifications (omit command).' },
          host: { type: 'string', description: 'Optional SSH host alias from ~/.ssh/config (or user@host) to run or watch the job remotely.' },
          log_path: { type: 'string', description: 'Optional local log file path when using attach_pid.' },
          remote_log_path: { type: 'string', description: 'Optional remote log file path when host is set. Defaults to /tmp/dev-bridge-<id>.log for launched remote jobs.' },
          env: { type: 'object', additionalProperties: { type: 'string' }, description: 'Optional extra environment variables for local jobs.' },
          pattern: { type: 'string', description: 'Optional regex to record early pattern match timestamp in job metadata.' },
          max_runtime_sec: { type: 'number', description: 'Optional hard timeout in seconds; terminates the process tree, marks status="timed_out", and fires notifications.' },
          plan_id: { type: 'string', description: 'Optional planner plan_id to auto-append completion note when job finishes.' },
          task_id: { type: 'string', description: 'Optional planner task_id (used with plan_id).' },
          notify_os: { type: 'boolean', description: 'Send native OS desktop notification upon completion (macOS/Windows/Linux; default follows config.notifications.os).' },
          webhook_url: { type: 'string', description: 'Optional HTTP(S) webhook URL (Feishu/Slack/Discord/generic) notified on completion.' },
          webhook_name: { type: 'string', description: 'Optional named webhook key from config.notifications.webhooks.' },
          poll_interval_sec: { type: 'number', description: 'Watcher poll interval in seconds for remote SSH or attach_pid jobs (default 15 for SSH, 2 for local attach).' },
        },
      },
    },
    {
      name: 'job_status',
      description: 'Inspect a persistent long-running job (with live PID/remote check, reboot-safe planner sync, and redacted log tail) or list all saved jobs across sessions and client restarts.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          job_id: { type: 'string', description: 'Specific job ID to inspect. Omit to list jobs.' },
          status: { type: 'string', enum: ['all', 'running', 'succeeded', 'failed', 'cancelled', 'timed_out'], description: 'Filter when listing jobs. Default "all".' },
          cwd: { type: 'string', description: 'Optional project directory filter when listing jobs.' },
          plan_id: { type: 'string', description: 'Optional planner plan_id filter when listing jobs.' },
          tail_lines: { type: 'number', description: 'Number of recent log lines to return for a specific job. Default 40, max 200.' },
          limit: { type: 'number', description: 'Max jobs to list. Default 20.' },
        },
      },
    },
    {
      name: 'job_cancel',
      description: 'Gracefully cancel a running persistent long-running job (kills full local process group/tree or remote SSH process tree) and update its ledger status to "cancelled".',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          job_id: { type: 'string', description: 'Persistent job ID to cancel.' },
          force: { type: 'boolean', description: 'Send SIGKILL / forced termination immediately. Default false.' },
        },
        required: ['job_id'],
      },
    },
  ];

  const handlers = {
    async job_submit({
      name,
      cwd,
      command,
      args = [],
      attach_pid,
      host,
      log_path,
      remote_log_path,
      env = {},
      pattern,
      max_runtime_sec,
      plan_id,
      task_id,
      notify_os,
      webhook_url,
      webhook_name,
      poll_interval_sec,
    } = {}) {
      const isRemote = Boolean(host && String(host).trim());
      const isAttach = attach_pid !== undefined && attach_pid !== null;
      const attachPidNum = isAttach ? Number(attach_pid) : null;
      if (isAttach && (!Number.isInteger(attachPidNum) || attachPidNum <= 0)) {
        return { ok: false, error: 'attach_pid must be a positive integer.' };
      }

      let targetHost = null;
      let resolvedFrom = null;
      let workdir = null;
      let normalizedCommand = String(command || '').trim();

      if (!isAttach && !normalizedCommand) {
        return { ok: false, error: 'Provide either "command" to launch a job or "attach_pid" to monitor an existing process.' };
      }

      if (isRemote) {
        const res = assertHostAllowed(host);
        targetHost = res.host;
        resolvedFrom = res.resolvedFrom;
        if (!isAttach) {
          for (const p of DANGEROUS_REMOTE_PATTERNS) {
            if (p.test(normalizedCommand)) {
              return { ok: false, error: `Safety guardrail: remote command matched blocked destructive pattern (${p}).` };
            }
          }
        }
        if (cwd) workdir = safeRealpath(cwd);
      } else if (!isAttach) {
        workdir = assertWorkspaceAllowed(cwd, config);
        const rawBin = path.basename(normalizedCommand);
        const normBin = process.platform === 'win32' ? rawBin.replace(/\.(exe|cmd|bat)$/i, '') : rawBin;
        if (!config.allowedBins.includes(rawBin) && !config.allowedBins.includes(normBin)) {
          return {
            ok: false,
            error: `Executable "${rawBin}" is not in allowedBins. Pass --allow-bins ${rawBin} to enable it.`,
          };
        }
        normalizedCommand = rawBin;
      } else if (cwd) {
        workdir = assertWorkspaceAllowed(cwd, config);
      }

      const maxRuntime = max_runtime_sec !== undefined && max_runtime_sec !== null ? Number(max_runtime_sec) : null;
      if (maxRuntime !== null && (!Number.isFinite(maxRuntime) || maxRuntime <= 0)) {
        return { ok: false, error: 'max_runtime_sec must be a positive number.' };
      }

      fs.mkdirSync(jobsDir, { recursive: true });
      const jobId = `job_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`;
      const metaPath = jobMetaPath(jobId);

      let logPath = null;
      if (isRemote) {
        logPath = remote_log_path
          ? String(remote_log_path).trim()
          : isAttach
            ? null
            : `/tmp/dev-bridge-${jobId}.log`;
      } else if (isAttach) {
        logPath = log_path ? assertReadableLocalLog(log_path, config) : null;
      } else {
        logPath = path.join(jobsDir, `${jobId}.log`);
      }

      const planFile = plan_id && task_id ? findPlanFile(config.plansDir, plan_id, workdir) : null;
      const effectiveNotifyOs =
        notify_os !== undefined ? Boolean(notify_os) : Boolean(config.notifications?.os);
      const effectiveWebhook = resolveWebhookUrl(webhook_url, webhook_name);
      const defaultPoll = isRemote ? 15 : 2;
      const effectivePoll = Math.min(Math.max(Number(poll_interval_sec) || defaultPoll, 0.5), 120);

      const record = {
        id: jobId,
        name: name ? String(name).trim() : jobId,
        status: 'running',
        attached: isAttach,
        host: targetHost,
        ...(resolvedFrom ? { alias_resolved_from: resolvedFrom } : {}),
        cwd: workdir,
        command: isAttach ? `(attached pid ${attachPidNum})` : normalizedCommand,
        args: isRemote || isAttach ? [] : (Array.isArray(args) ? args.map(String) : []),
        env: isRemote || isAttach ? {} : env,
        log_path: logPath,
        pid: isAttach ? attachPidNum : null,
        watcher_pid: null,
        pattern: pattern ? String(pattern) : null,
        pattern_matched_at: null,
        max_runtime_sec: maxRuntime,
        plan_id: plan_id ? String(plan_id) : null,
        task_id: task_id ? String(task_id) : null,
        plan_file: planFile,
        notify_os: effectiveNotifyOs,
        webhook_url: effectiveWebhook,
        poll_interval_sec: effectivePoll,
        extra_path: config.extraPath || [],
        started_at: new Date().toISOString(),
        finished_at: null,
        elapsed_sec: 0,
        exit_code: null,
        signal: null,
        tail: '',
        notifications: [],
        planner_notified: false,
      };

      atomicWriteJson(metaPath, record);

      const runner = spawn(process.execPath, [RUNNER_SCRIPT, metaPath], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        env: process.env,
      });
      runner.unref();

      await new Promise((r) => setTimeout(r, isRemote ? 400 : 200));
      let current = record;
      try {
        current = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      } catch {
        // use initial record
      }

      return {
        ok: true,
        job_id: current.id,
        name: current.name,
        status: current.status,
        attached: isAttach,
        host: current.host || 'local',
        ...(resolvedFrom ? { alias_resolved_from: resolvedFrom } : {}),
        pid: current.pid,
        log_path: current.log_path,
        max_runtime_sec: maxRuntime,
        plan_linked: Boolean(planFile),
        notify_os: effectiveNotifyOs,
        webhook_configured: Boolean(effectiveWebhook),
        started_at: current.started_at,
      };
    },

    async job_status({ job_id, status = 'all', cwd, plan_id, tail_lines = 40, limit = 20 } = {}) {
      const tailCount = Math.min(Math.max(Number(tail_lines) || 40, 1), 200);

      if (!job_id) {
        if (!fs.existsSync(jobsDir)) return { ok: true, count: 0, jobs: [] };
        const filterCwd = cwd ? safeRealpath(cwd) : null;
        const files = fs.readdirSync(jobsDir).filter((f) => f.endsWith('.json'));
        const jobs = [];
        for (const f of files) {
          try {
            const j = JSON.parse(fs.readFileSync(path.join(jobsDir, f), 'utf8'));
            if (status !== 'all' && j.status !== status) continue;
            if (filterCwd && j.cwd !== filterCwd) continue;
            if (plan_id && j.plan_id !== plan_id) continue;
            jobs.push({
              job_id: j.id,
              name: j.name,
              status: j.status,
              attached: Boolean(j.attached),
              host: j.host || 'local',
              cwd: j.cwd,
              pid: j.pid,
              exit_code: j.exit_code,
              plan_id: j.plan_id,
              task_id: j.task_id,
              started_at: j.started_at,
              finished_at: j.finished_at,
              elapsed_sec: j.finished_at
                ? j.elapsed_sec
                : Number(((Date.now() - Date.parse(j.started_at)) / 1000).toFixed(1)),
              log_path: j.log_path,
            });
          } catch {
            // skip malformed file
          }
        }
        jobs.sort((a, b) => String(b.started_at).localeCompare(String(a.started_at)));
        const sliced = jobs.slice(0, Math.min(Math.max(Number(limit) || 20, 1), 100));
        return { ok: true, count: sliced.length, total: jobs.length, jobs: sliced };
      }

      const { job, file } = loadJob(job_id);
      let liveTail = job.tail || '';

      if (!job.host) {
        if (job.log_path) liveTail = readLocalLogTail(job.log_path, tailCount) || liveTail;
        if (job.status === 'running' && job.pid && !isLocalPidAlive(job.pid) && (!job.watcher_pid || !isLocalPidAlive(job.watcher_pid))) {
          job.status = job.attached ? 'succeeded' : 'failed';
          job.finished_at = new Date().toISOString();
          job.elapsed_sec = Number(((Date.now() - Date.parse(job.started_at)) / 1000).toFixed(1));
          job.tail = liveTail;
          job.planner_notified = job.planner_notified || appendPlannerNoteSync(job);
          atomicWriteJson(file, job);
        }
      } else if (job.status === 'running') {
        const qLog = job.log_path ? shellQuotePosix(job.log_path) : null;
        const qExit = !job.attached && job.log_path ? shellQuotePosix(`${job.log_path}.exit`) : null;
        const cmd = [
          qExit ? `if [ -f ${qExit} ]; then echo "__EXIT__:$(cat ${qExit})"; fi` : '',
          job.pid ? `kill -0 ${job.pid} 2>/dev/null && echo "__ALIVE__" || echo "__DEAD__"` : '',
          qLog ? `echo "__TAIL__"` : '',
          qLog ? `if [ -f ${qLog} ]; then tail -n ${tailCount} -- ${qLog}; fi` : '',
        ]
          .filter(Boolean)
          .join('; ');
        const poll = await runProcess(
          'ssh',
          ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'StrictHostKeyChecking=accept-new', job.host, cmd],
          { timeoutMs: 20_000, extraPath: config.extraPath }
        );
        if (poll.stdout) {
          const out = poll.stdout.replace(/\r\n/g, '\n');
          const idx = out.indexOf('__TAIL__\n');
          if (idx >= 0) liveTail = redactSecrets(out.slice(idx + '__TAIL__\n'.length).trimEnd());
          const exitMatch = out.match(/__EXIT__:(-?\d+)/);
          const isDead = out.includes('__DEAD__');
          if (exitMatch) {
            job.exit_code = Number(exitMatch[1]);
            job.status = job.exit_code === 0 ? 'succeeded' : 'failed';
            job.finished_at = new Date().toISOString();
            job.elapsed_sec = Number(((Date.now() - Date.parse(job.started_at)) / 1000).toFixed(1));
            job.tail = liveTail;
            job.planner_notified = job.planner_notified || appendPlannerNoteSync(job);
            atomicWriteJson(file, job);
          } else if (isDead && (!job.watcher_pid || !isLocalPidAlive(job.watcher_pid))) {
            job.status = job.attached ? 'succeeded' : 'failed';
            job.finished_at = new Date().toISOString();
            job.elapsed_sec = Number(((Date.now() - Date.parse(job.started_at)) / 1000).toFixed(1));
            job.tail = liveTail;
            job.planner_notified = job.planner_notified || appendPlannerNoteSync(job);
            atomicWriteJson(file, job);
          }
        }
      }

      return {
        ok: true,
        job_id: job.id,
        name: job.name,
        status: job.status,
        attached: Boolean(job.attached),
        host: job.host || 'local',
        cwd: job.cwd,
        command: [job.command, ...(job.args || [])].join(' '),
        pid: job.pid,
        exit_code: job.exit_code,
        max_runtime_sec: job.max_runtime_sec ?? null,
        started_at: job.started_at,
        finished_at: job.finished_at,
        elapsed_sec: job.finished_at
          ? job.elapsed_sec
          : Number(((Date.now() - Date.parse(job.started_at)) / 1000).toFixed(1)),
        log_path: job.log_path,
        pattern_matched_at: job.pattern_matched_at,
        plan_id: job.plan_id,
        task_id: job.task_id,
        planner_notified: job.planner_notified,
        notifications: job.notifications,
        tail: liveTail,
      };
    },

    async job_cancel({ job_id, force = false }) {
      const { job, file } = loadJob(job_id);
      if (job.status !== 'running') {
        return { ok: true, job_id: job.id, status: job.status, already_finished: true };
      }

      job.status = 'cancelled';
      job.finished_at = new Date().toISOString();
      job.elapsed_sec = Number(((Date.now() - Date.parse(job.started_at)) / 1000).toFixed(1));
      atomicWriteJson(file, job);

      if (job.host) {
        if (job.pid) {
          const sig = force ? '-9' : '-TERM';
          const cmd = `pkill ${sig} -P ${job.pid} 2>/dev/null || true; kill ${sig} ${job.pid} 2>/dev/null || true`;
          await runProcess(
            'ssh',
            ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'StrictHostKeyChecking=accept-new', job.host, cmd],
            { timeoutMs: 15_000, extraPath: config.extraPath }
          );
        }
      } else if (job.pid) {
        if (process.platform === 'win32') {
          await runProcess('taskkill', ['/PID', String(job.pid), '/T', '/F'], { timeoutMs: 5000 });
        } else {
          const sig = force ? 'SIGKILL' : 'SIGTERM';
          try {
            process.kill(-job.pid, sig);
          } catch {
            try {
              process.kill(job.pid, sig);
            } catch {
              // already exited
            }
          }
        }
      }

      return {
        ok: true,
        job_id: job.id,
        name: job.name,
        status: 'cancelled',
        host: job.host || 'local',
        pid: job.pid,
      };
    },
  };

  return { tools, handlers };
}
