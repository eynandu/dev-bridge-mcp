#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { redactSecrets } from '../src/config.mjs';
import { buildEnhancedEnv, runProcess, spawnCrossPlatform } from '../src/proc.mjs';

const MAX_READ_BYTES = 256 * 1024;

function shellQuotePosix(str) {
  return `'${String(str).replace(/'/g, `'\\''`)}'`;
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

function isLocalPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

async function killLocalTree(pid, force = false) {
  if (!Number.isInteger(pid) || pid <= 0) return;
  if (process.platform === 'win32') {
    await runProcess('taskkill', ['/PID', String(pid), '/T', '/F'], { timeoutMs: 5000 });
    return;
  }
  const sig = force ? 'SIGKILL' : 'SIGTERM';
  try {
    process.kill(-pid, sig);
  } catch {
    try {
      process.kill(pid, sig);
    } catch {
      // already exited
    }
  }
}

async function killRemoteTree(host, pid, force = false, extraPath = []) {
  if (!host || !Number.isInteger(pid) || pid <= 0) return;
  const sig = force ? '-9' : '-TERM';
  const cmd = `pkill ${sig} -P ${pid} 2>/dev/null || true; kill ${sig} ${pid} 2>/dev/null || true`;
  await runProcess(
    'ssh',
    ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'StrictHostKeyChecking=accept-new', host, cmd],
    { timeoutMs: 15_000, extraPath }
  );
}

function readLogTail(filePath, maxLines = 40) {
  if (!filePath || !fs.existsSync(filePath)) return [];
  try {
    const stat = fs.statSync(filePath);
    const start = Math.max(0, stat.size - MAX_READ_BYTES);
    const length = stat.size - start;
    if (length <= 0) return [];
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
    return lines.slice(-maxLines).map((l) => redactSecrets(l));
  } catch {
    return [];
  }
}

function compilePattern(pattern) {
  if (!pattern) return null;
  try {
    return new RegExp(pattern);
  } catch {
    const escaped = String(pattern).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(escaped);
  }
}

async function sendOsNotification(title, body) {
  try {
    const safeTitle = String(title || 'dev-bridge-mcp').replace(/["'\\]/g, ' ').slice(0, 120);
    const safeBody = String(body || '').replace(/["'\\\r\n]/g, ' ').slice(0, 240);
    if (process.platform === 'darwin') {
      await runProcess('osascript', ['-e', `display notification "${safeBody}" with title "${safeTitle}"`], {
        timeoutMs: 5000,
      });
      return { channel: 'os', ok: true };
    }
    if (process.platform === 'linux') {
      const res = await runProcess('notify-send', [safeTitle, safeBody], { timeoutMs: 5000 });
      return { channel: 'os', ok: res.code === 0 };
    }
    if (process.platform === 'win32') {
      const ps = [
        'Add-Type -AssemblyName System.Windows.Forms',
        '$n = New-Object System.Windows.Forms.NotifyIcon',
        '$n.Icon = [System.Drawing.SystemIcons]::Information',
        '$n.Visible = $true',
        `$n.ShowBalloonTip(5000, '${safeTitle}', '${safeBody}', [System.Windows.Forms.ToolTipIcon]::Info)`,
        'Start-Sleep -Milliseconds 600',
        '$n.Dispose()',
      ].join('; ');
      const res = await runProcess('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], {
        timeoutMs: 8000,
      });
      return { channel: 'os', ok: res.code === 0 };
    }
    return { channel: 'os', ok: false, skipped: 'unsupported_platform' };
  } catch (err) {
    return { channel: 'os', ok: false, error: err?.message || String(err) };
  }
}

function buildWebhookPayload(url, job) {
  const summary = [
    `[dev-bridge-mcp] Job ${job.name || job.id} ${job.status}`,
    `ID: ${job.id}`,
    job.host ? `Host: ${job.host}` : 'Host: local',
    job.exit_code !== null && job.exit_code !== undefined ? `Exit: ${job.exit_code}` : null,
    `Elapsed: ${job.elapsed_sec}s`,
    job.log_path ? `Log: ${job.log_path}` : null,
    job.tail ? `Tail:\n${job.tail.split('\n').slice(-10).join('\n')}` : null,
  ]
    .filter(Boolean)
    .join('\n');

  let hostname = '';
  try {
    hostname = new URL(url).hostname.toLowerCase();
  } catch {
    hostname = '';
  }

  if (hostname.includes('feishu') || hostname.includes('larksuite')) {
    return { msg_type: 'text', content: { text: summary } };
  }
  if (hostname.includes('discord')) {
    return { content: summary.slice(0, 1900) };
  }
  if (hostname.includes('slack')) {
    return { text: summary };
  }
  return {
    event: 'dev_bridge_job_completed',
    text: summary,
    job_id: job.id,
    name: job.name,
    status: job.status,
    exit_code: job.exit_code,
    elapsed_sec: job.elapsed_sec,
    host: job.host || 'local',
    log_path: job.log_path,
    tail: job.tail || '',
  };
}

async function sendWebhookNotification(url, job) {
  if (!url || !/^https?:\/\//i.test(url)) return null;
  const payload = buildWebhookPayload(url, job);
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 10_000);
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });
    clearTimeout(t);
    return { channel: 'webhook', ok: res.ok, status: res.status };
  } catch (err) {
    return { channel: 'webhook', ok: false, error: err?.message || String(err) };
  }
}

function appendPlannerNote(job) {
  if (!job.plan_file || !job.task_id || !fs.existsSync(job.plan_file)) return false;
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

async function finalizeJob(metaPath, job, updates) {
  let latest = job;
  try {
    if (fs.existsSync(metaPath)) {
      latest = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    }
  } catch {
    // use in-memory copy
  }
  const finishedAt = new Date().toISOString();
  const elapsedSec = Number(((Date.now() - Date.parse(latest.started_at || job.started_at)) / 1000).toFixed(1));
  const finalStatus = latest.status === 'cancelled' ? 'cancelled' : updates.status;

  const updated = {
    ...latest,
    ...updates,
    status: finalStatus,
    finished_at: finishedAt,
    elapsed_sec: elapsedSec,
    watcher_pid: null,
  };

  const notifications = [];
  if (updated.notify_os) {
    notifications.push(
      await sendOsNotification(
        `Job ${updated.status}: ${updated.name || updated.id}`,
        `exit=${updated.exit_code ?? 'n/a'}, ${elapsedSec}s (${updated.host || 'local'})`
      )
    );
  }
  if (updated.webhook_url) {
    const wh = await sendWebhookNotification(updated.webhook_url, updated);
    if (wh) notifications.push(wh);
  }
  updated.notifications = notifications;
  updated.planner_notified = updated.planner_notified || appendPlannerNote(updated);

  atomicWriteJson(metaPath, updated);
}

async function runLocalJob(metaPath, job) {
  const logStream = fs.createWriteStream(job.log_path, { flags: 'a' });
  const env = buildEnhancedEnv(job.extra_path || [], job.env || {});
  const child = spawnCrossPlatform(job.command, job.args || [], {
    cwd: job.cwd,
    env,
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  job.pid = child.pid;
  job.watcher_pid = process.pid;
  atomicWriteJson(metaPath, job);

  const regex = compilePattern(job.pattern);
  let patternMatched = false;
  let timedOut = false;
  let timer = null;

  if (Number(job.max_runtime_sec) > 0) {
    timer = setTimeout(async () => {
      timedOut = true;
      logStream.write(`\n[job-runner] max_runtime_sec (${job.max_runtime_sec}s) exceeded; terminating process tree\n`);
      await killLocalTree(child.pid, false);
      setTimeout(() => void killLocalTree(child.pid, true), 1500);
    }, Math.round(Number(job.max_runtime_sec) * 1000));
  }

  const handleChunk = (chunk) => {
    const text = chunk.toString('utf8');
    logStream.write(text);
    if (regex && !patternMatched && regex.test(text)) {
      patternMatched = true;
      job.pattern_matched_at = new Date().toISOString();
      atomicWriteJson(metaPath, job);
    }
  };

  child.stdout.on('data', handleChunk);
  child.stderr.on('data', handleChunk);

  const result = await new Promise((resolve) => {
    child.on('error', (err) => {
      logStream.write(`\n[job-runner error] ${err.message}\n`);
      logStream.end(() => resolve({ code: 1, signal: null }));
    });
    child.on('close', (code, signal) => {
      logStream.end(() => resolve({ code, signal }));
    });
  });

  if (timer) clearTimeout(timer);
  const tail = readLogTail(job.log_path, 40).join('\n');
  const status = timedOut ? 'timed_out' : result.code === 0 ? 'succeeded' : 'failed';
  await finalizeJob(metaPath, job, {
    status,
    exit_code: result.code,
    signal: result.signal || null,
    tail,
  });
}

async function watchLocalAttachedPid(metaPath, job) {
  job.watcher_pid = process.pid;
  atomicWriteJson(metaPath, job);

  const pollMs = Math.max(Number(job.poll_interval_sec) || 2, 0.5) * 1000;
  const regex = compilePattern(job.pattern);
  const maxRuntimeMs = Number(job.max_runtime_sec) > 0 ? Math.round(Number(job.max_runtime_sec) * 1000) : null;
  const startMs = Date.parse(job.started_at) || Date.now();

  while (true) {
    try {
      const cur = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      if (cur.status === 'cancelled') {
        await finalizeJob(metaPath, cur, { status: 'cancelled' });
        return;
      }
    } catch {
      // continue
    }

    const tailLines = job.log_path ? readLogTail(job.log_path, 40) : [];
    const tail = tailLines.join('\n');
    if (regex && !job.pattern_matched_at && regex.test(tail)) {
      job.pattern_matched_at = new Date().toISOString();
      atomicWriteJson(metaPath, job);
    }

    if (!isLocalPidAlive(job.pid)) {
      await finalizeJob(metaPath, job, {
        status: 'succeeded',
        exit_code: null,
        tail,
      });
      return;
    }

    if (maxRuntimeMs && Date.now() - startMs >= maxRuntimeMs) {
      await killLocalTree(job.pid, false);
      await new Promise((r) => setTimeout(r, 800));
      if (isLocalPidAlive(job.pid)) await killLocalTree(job.pid, true);
      await finalizeJob(metaPath, job, {
        status: 'timed_out',
        exit_code: null,
        tail,
      });
      return;
    }

    await new Promise((r) => setTimeout(r, pollMs));
  }
}

async function runRemoteJob(metaPath, job) {
  job.watcher_pid = process.pid;
  const isAttached = Boolean(job.attached);
  const exitFile = !isAttached && job.log_path ? `${job.log_path}.exit` : null;
  const qLog = job.log_path ? shellQuotePosix(job.log_path) : null;
  const qExit = exitFile ? shellQuotePosix(exitFile) : null;

  if (!isAttached) {
    const inner = `( ${job.command} ) > ${qLog} 2>&1; echo $? > ${qExit}`;
    const launchCmd = `rm -f ${qExit}; nohup sh -c ${shellQuotePosix(inner)} >/dev/null 2>&1 < /dev/null & echo $!`;

    const launch = await runProcess(
      'ssh',
      ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '-o', 'StrictHostKeyChecking=accept-new', job.host, launchCmd],
      { timeoutMs: 30_000, extraPath: job.extra_path || [] }
    );

    if (launch.code !== 0) {
      await finalizeJob(metaPath, job, {
        status: 'failed',
        exit_code: launch.code,
        tail: redactSecrets(launch.stderr || launch.stdout || 'Failed to launch remote SSH job.'),
      });
      return;
    }

    const remotePid = Number((launch.stdout || '').trim().split(/\s+/).pop());
    job.pid = Number.isInteger(remotePid) && remotePid > 0 ? remotePid : null;
  }

  atomicWriteJson(metaPath, job);

  const pollMs = Math.max(Number(job.poll_interval_sec) || 15, 2) * 1000;
  const regex = compilePattern(job.pattern);
  const maxRuntimeMs = Number(job.max_runtime_sec) > 0 ? Math.round(Number(job.max_runtime_sec) * 1000) : null;
  const startMs = Date.parse(job.started_at) || Date.now();

  while (true) {
    await new Promise((r) => setTimeout(r, pollMs));

    try {
      const cur = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      if (cur.status === 'cancelled') {
        await finalizeJob(metaPath, cur, { status: 'cancelled' });
        return;
      }
    } catch {
      // continue
    }

    const checkParts = [];
    if (qExit) {
      checkParts.push(`if [ -f ${qExit} ]; then echo "__EXIT__:$(cat ${qExit})"; else echo "__NO_EXIT__"; fi`);
    }
    checkParts.push(job.pid ? `kill -0 ${job.pid} 2>/dev/null && echo "__ALIVE__" || echo "__DEAD__"` : `echo "__DEAD__"`);
    if (qLog) {
      checkParts.push(`echo "__TAIL__"`);
      checkParts.push(`if [ -f ${qLog} ]; then tail -n 40 -- ${qLog}; fi`);
    }

    const poll = await runProcess(
      'ssh',
      ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'StrictHostKeyChecking=accept-new', job.host, checkParts.join('; ')],
      { timeoutMs: 25_000, extraPath: job.extra_path || [] }
    );

    if (poll.code !== 0 && !poll.stdout) {
      continue;
    }

    const out = (poll.stdout || '').replace(/\r\n/g, '\n');
    const tailIdx = out.indexOf('__TAIL__\n');
    const tail = tailIdx >= 0 ? redactSecrets(out.slice(tailIdx + '__TAIL__\n'.length).trimEnd()) : '';

    if (regex && !job.pattern_matched_at && regex.test(tail)) {
      job.pattern_matched_at = new Date().toISOString();
      atomicWriteJson(metaPath, job);
    }

    const exitMatch = out.match(/__EXIT__:(-?\d+)/);
    const isAlive = out.includes('__ALIVE__');

    if (exitMatch) {
      const exitCode = Number(exitMatch[1]);
      await finalizeJob(metaPath, job, {
        status: exitCode === 0 ? 'succeeded' : 'failed',
        exit_code: exitCode,
        tail,
      });
      return;
    }

    if (!isAlive) {
      await finalizeJob(metaPath, job, {
        status: isAttached ? 'succeeded' : 'failed',
        exit_code: null,
        tail,
      });
      return;
    }

    if (maxRuntimeMs && Date.now() - startMs >= maxRuntimeMs) {
      await killRemoteTree(job.host, job.pid, false, job.extra_path || []);
      await new Promise((r) => setTimeout(r, 1500));
      await killRemoteTree(job.host, job.pid, true, job.extra_path || []);
      await finalizeJob(metaPath, job, {
        status: 'timed_out',
        exit_code: null,
        tail,
      });
      return;
    }
  }
}

async function main() {
  const metaPath = process.argv[2];
  if (!metaPath || !fs.existsSync(metaPath)) {
    process.exit(1);
  }
  const job = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  if (job.host) {
    await runRemoteJob(metaPath, job);
  } else if (job.attached) {
    await watchLocalAttachedPid(metaPath, job);
  } else {
    await runLocalJob(metaPath, job);
  }
}

main().catch((err) => {
  process.stderr.write(`[job-runner] fatal: ${err?.stack || err}\n`);
  process.exit(1);
});
