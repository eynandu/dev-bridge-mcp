import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { redactSecrets } from './config.mjs';

function discoverVersionManagerBins(home) {
  const extra = [
    path.join(home, '.volta', 'bin'),
    path.join(home, '.fnm', 'current', 'bin'),
    path.join(home, '.pyenv', 'shims'),
    path.join(home, '.rbenv', 'shims'),
    path.join(home, 'miniconda3', 'bin'),
    path.join(home, 'anaconda3', 'bin'),
    path.join(home, '.nvm', 'current', 'bin'),
  ];
  // Pick latest nvm node bin if ~/.nvm/versions/node exists
  const nvmVersions = path.join(home, '.nvm', 'versions', 'node');
  try {
    if (fs.existsSync(nvmVersions)) {
      const dirs = fs.readdirSync(nvmVersions).sort().reverse();
      if (dirs[0]) extra.push(path.join(nvmVersions, dirs[0], 'bin'));
    }
  } catch {
    // ignore
  }
  return extra;
}

export function buildEnhancedEnv(extraPath = [], extraEnv = {}) {
  const home = os.homedir();
  const candidates = [
    ...extraPath,
    '/opt/homebrew/bin',
    '/opt/homebrew/sbin',
    '/usr/local/bin',
    path.join(home, '.local', 'bin'),
    path.join(home, '.cargo', 'bin'),
    path.join(home, 'go', 'bin'),
    path.join(home, '.bun', 'bin'),
    ...discoverVersionManagerBins(home),
  ].filter((p) => {
    try {
      return Boolean(p) && fs.existsSync(p);
    } catch {
      return false;
    }
  });

  const existing = (process.env.PATH || '').split(':').filter(Boolean);
  const merged = [...new Set([...candidates, ...existing])].join(':');

  const mergedEnv = {
    ...process.env,
    ...extraEnv,
    PATH: merged,
  };

  // On macOS, Go/CLI binaries (e.g. gh) spawned under GUI apps may fail Keychain x509 verification
  // (OSStatus -26276). Pointing SSL_CERT_FILE to the system PEM bundle avoids Keychain dependency.
  if (!mergedEnv.SSL_CERT_FILE && fs.existsSync('/etc/ssl/cert.pem')) {
    mergedEnv.SSL_CERT_FILE = '/etc/ssl/cert.pem';
  }

  return mergedEnv;
}

export function log(msg) {
  process.stderr.write(`[dev-bridge-mcp] ${msg}\n`);
}

export function runProcess(
  cmd,
  args,
  { cwd, timeoutMs = 120_000, extraPath = [], extraEnv = {}, maxOutputChars = 60_000, secrets = [] } = {}
) {
  return new Promise((resolve) => {
    const start = Date.now();
    const child = spawn(cmd, args, {
      cwd,
      env: buildEnhancedEnv(extraPath, extraEnv),
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }, 3000).unref();
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
      if (stdout.length > maxOutputChars * 2) {
        stdout = `[...truncated...]\n${stdout.slice(-maxOutputChars)}`;
      }
    });

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
      if (stderr.length > maxOutputChars * 2) {
        stderr = `[...truncated...]\n${stderr.slice(-maxOutputChars)}`;
      }
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({
        code: -1,
        stdout: redactSecrets(stdout, secrets),
        stderr: redactSecrets(`${stderr}\n${err.message}`.trim(), secrets),
        elapsedMs: Date.now() - start,
        timedOut,
      });
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      const out = stdout.length > maxOutputChars ? `[...truncated...]\n${stdout.slice(-maxOutputChars)}` : stdout;
      const err = stderr.length > maxOutputChars ? `[...truncated...]\n${stderr.slice(-maxOutputChars)}` : stderr;
      resolve({
        code: code ?? -1,
        stdout: redactSecrets(out, secrets),
        stderr: redactSecrets(err, secrets),
        elapsedMs: Date.now() - start,
        timedOut,
      });
    });
  });
}

export async function resolveSecretRef(ref, extraPath = []) {
  if (!ref || typeof ref !== 'string') return '';
  if (ref.startsWith('env:')) {
    const key = ref.slice('env:'.length).trim();
    const val = process.env[key];
    if (!val) throw new Error(`Environment variable "${key}" is not set.`);
    return val;
  }
  if (ref.startsWith('keychain:')) {
    const spec = ref.slice('keychain:'.length).trim();
    const [service, account] = spec.split('@');
    const args = ['find-generic-password', '-s', service, '-w'];
    if (account) args.splice(3, 0, '-a', account);
    const res = await runProcess('security', args, { timeoutMs: 5000, extraPath });
    if (res.code !== 0) {
      throw new Error(`Keychain lookup failed for "${spec}": ${res.stderr.trim()}`);
    }
    return res.stdout.trim();
  }
  throw new Error(`Unsupported secret reference "${ref}". Use "env:<VAR>" or "keychain:<service>[@account]".`);
}
