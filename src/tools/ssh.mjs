import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assertWorkspaceAllowed } from '../config.mjs';
import { runProcess } from '../proc.mjs';

const DANGEROUS_REMOTE_PATTERNS = [
  /\brm\s+-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*\s+\/(\s|$|\*)/,
  /\brm\s+-[a-zA-Z]*f[a-zA-Z]*r[a-zA-Z]*\s+\/(\s|$|\*)/,
  /\bmkfs(\.[a-z0-9]+)?\b/i,
  /\bdd\s+if=/i,
  /\b(shutdown|reboot|poweroff|halt)\b/i,
  /\bDROP\s+(DATABASE|SCHEMA)\b/i,
];

function parseSshConfigHosts() {
  const cfgPath = path.join(os.homedir(), '.ssh', 'config');
  if (!fs.existsSync(cfgPath)) return [];
  const raw = fs.readFileSync(cfgPath, 'utf8');
  const hosts = [];
  for (const line of raw.split('\n')) {
    const m = line.match(/^\s*Host\s+(.+)$/i);
    if (!m) continue;
    for (const token of m[1].trim().split(/\s+/)) {
      if (!token || token.includes('*') || token.includes('?') || token.startsWith('!')) continue;
      hosts.push(token);
    }
  }
  return [...new Set(hosts)];
}

export function resolveSshHostAlias(rawHost, configuredHosts = parseSshConfigHosts()) {
  const target = String(rawHost || '').trim();
  if (!target || target.includes('@')) return { host: target, resolvedFrom: null };
  if (configuredHosts.includes(target)) return { host: target, resolvedFrom: null };

  const normalize = (s) => s.toLowerCase().replace(/[-_]/g, '');
  const normTarget = normalize(target);
  const matches = configuredHosts.filter((h) => normalize(h) === normTarget);
  if (matches.length === 1) {
    return { host: matches[0], resolvedFrom: target };
  }
  return { host: target, resolvedFrom: null };
}

function assertHostAllowed(host, config) {
  if (!host || !String(host).trim()) throw new Error('Missing SSH host.');
  const { host: resolved, resolvedFrom } = resolveSshHostAlias(host);
  if (/[\s;|&$`()]/.test(resolved)) throw new Error(`Invalid SSH host: ${resolved}`);
  if (Array.isArray(config.sshHostAllowlist) && config.sshHostAllowlist.length > 0) {
    if (!config.sshHostAllowlist.includes(resolved)) {
      throw new Error(
        `SSH host "${resolved}" is not in sshHostAllowlist ([${config.sshHostAllowlist.join(', ')}]).`
      );
    }
  }
  return { host: resolved, resolvedFrom };
}

function assertRemoteCommandSafe(command) {
  const cmd = String(command || '').trim();
  if (!cmd) throw new Error('Missing remote command.');
  for (const pattern of DANGEROUS_REMOTE_PATTERNS) {
    if (pattern.test(cmd)) {
      throw new Error(`Safety guardrail: remote command matched blocked destructive pattern (${pattern}).`);
    }
  }
  return cmd;
}

export function createSshModule(config) {
  const tools = [
    {
      name: 'ssh_list_hosts',
      description: 'List configured SSH host aliases from ~/.ssh/config and active SSH allowlist (never reads private keys).',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'ssh_exec',
      description: 'Execute a non-interactive command on a remote server via local SSH keys/config (BatchMode=yes, timeout & destructive-command guard, automatic dash/underscore alias matching).',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          host: { type: 'string', description: 'SSH host alias from ~/.ssh/config (or user@host).' },
          command: { type: 'string', description: 'Remote command to execute.' },
          timeout_ms: { type: 'number', description: 'Timeout in ms, default 120000.' },
          connect_timeout_sec: { type: 'number', description: 'SSH ConnectTimeout in seconds, default 10.' },
        },
        required: ['host', 'command'],
      },
    },
    {
      name: 'ssh_sync',
      description: 'Transfer files or directories between an allowed local path and a remote SSH host via rsync.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          host: { type: 'string', description: 'SSH host alias from ~/.ssh/config (or user@host).' },
          direction: { type: 'string', enum: ['push', 'pull'], description: '"push" (local -> remote) or "pull" (remote -> local).' },
          local_path: { type: 'string', description: 'Local file or directory inside allowed roots.' },
          remote_path: { type: 'string', description: 'Remote path on the SSH host.' },
          exclude: { type: 'array', items: { type: 'string' }, description: 'Optional rsync --exclude patterns.' },
          dry_run: { type: 'boolean', description: 'Preview changes without transferring. Default false.' },
          timeout_ms: { type: 'number', description: 'Timeout in ms, default 300000.' },
        },
        required: ['host', 'direction', 'local_path', 'remote_path'],
      },
    },
  ];

  const handlers = {
    async ssh_list_hosts() {
      const configured = parseSshConfigHosts();
      return {
        ok: true,
        ssh_config_hosts: configured,
        allowlist: config.sshHostAllowlist,
      };
    },

    async ssh_exec({ host, command, timeout_ms = 120_000, connect_timeout_sec = 10 }) {
      const { host: targetHost, resolvedFrom } = assertHostAllowed(host, config);
      const remoteCmd = assertRemoteCommandSafe(command);
      const sshArgs = [
        '-o', 'BatchMode=yes',
        '-o', `ConnectTimeout=${Number(connect_timeout_sec) || 10}`,
        '-o', 'StrictHostKeyChecking=accept-new',
        targetHost,
        remoteCmd,
      ];

      const res = await runProcess('ssh', sshArgs, {
        timeoutMs: timeout_ms,
        extraPath: config.extraPath,
      });

      return {
        ok: res.code === 0,
        host: targetHost,
        ...(resolvedFrom ? { alias_resolved_from: resolvedFrom } : {}),
        code: res.code,
        elapsedMs: res.elapsedMs,
        timedOut: res.timedOut,
        stdout: res.stdout,
        stderr: res.stderr,
      };
    },

    async ssh_sync({ host, direction, local_path, remote_path, exclude = [], dry_run = false, timeout_ms = 300_000 }) {
      const { host: targetHost, resolvedFrom } = assertHostAllowed(host, config);
      const localReal = assertWorkspaceAllowed(local_path, config);
      const keepTrailingSlash = String(local_path).endsWith('/') ? '/' : '';
      const localArg = `${localReal}${keepTrailingSlash}`;
      const remoteArg = `${targetHost}:${String(remote_path).trim()}`;

      const args = [
        '-az',
        '-e',
        'ssh -o BatchMode=yes -o ConnectTimeout=10 -o StrictHostKeyChecking=accept-new',
      ];
      if (dry_run) args.push('--dry-run', '-v');
      for (const ex of Array.isArray(exclude) ? exclude : []) {
        args.push('--exclude', String(ex));
      }
      if (direction === 'push') {
        args.push(localArg, remoteArg);
      } else {
        args.push(remoteArg, localArg);
      }

      const res = await runProcess('rsync', args, {
        timeoutMs: timeout_ms,
        extraPath: config.extraPath,
      });

      return {
        ok: res.code === 0,
        host: targetHost,
        ...(resolvedFrom ? { alias_resolved_from: resolvedFrom } : {}),
        direction,
        code: res.code,
        elapsedMs: res.elapsedMs,
        timedOut: res.timedOut,
        stdout: res.stdout,
        stderr: res.stderr,
      };
    },
  };

  return { tools, handlers };
}
