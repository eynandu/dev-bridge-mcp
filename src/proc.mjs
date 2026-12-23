import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { redactSecrets } from './config.mjs';

const IS_WIN = process.platform === 'win32';

function discoverVersionManagerBins(home) {
  if (IS_WIN) {
    const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
    return [
      path.join(programFiles, 'nodejs'),
      path.join(appData, 'npm'),
      path.join(home, '.local', 'bin'),
      path.join(home, '.cargo', 'bin'),
      path.join(home, 'go', 'bin'),
      path.join(home, '.bun', 'bin'),
      path.join(home, '.volta', 'bin'),
      path.join(home, 'scoop', 'shims'),
      path.join(programFiles, 'Git', 'cmd'),
      path.join(programFiles, 'Git', 'usr', 'bin'),
      path.join(localAppData, 'Microsoft', 'WindowsApps'),
    ];
  }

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
  const baseCandidates = IS_WIN
    ? [...extraPath, ...discoverVersionManagerBins(home)]
    : [
        ...extraPath,
        '/opt/homebrew/bin',
        '/opt/homebrew/sbin',
        '/usr/local/bin',
        path.join(home, '.local', 'bin'),
        path.join(home, '.cargo', 'bin'),
        path.join(home, 'go', 'bin'),
        path.join(home, '.bun', 'bin'),
        ...discoverVersionManagerBins(home),
      ];

  const candidates = baseCandidates.filter((p) => {
    try {
      return Boolean(p) && fs.existsSync(p);
    } catch {
      return false;
    }
  });

  const existingRaw = IS_WIN
    ? process.env.PATH || process.env.Path || ''
    : process.env.PATH || '';
  const existing = existingRaw.split(path.delimiter).filter(Boolean);

  const seen = new Set();
  const mergedList = [];
  for (const dir of [...candidates, ...existing]) {
    const key = IS_WIN ? dir.toLowerCase() : dir;
    if (seen.has(key)) continue;
    seen.add(key);
    mergedList.push(dir);
  }
  const merged = mergedList.join(path.delimiter);

  const mergedEnv = {
    ...process.env,
    ...extraEnv,
    PATH: merged,
  };
  if (IS_WIN && 'Path' in mergedEnv) {
    mergedEnv.Path = merged;
  }

  // On macOS, Go/CLI binaries (e.g. gh) spawned under GUI apps may fail Keychain x509 verification
  // (OSStatus -26276). Pointing SSL_CERT_FILE to the system PEM bundle avoids Keychain dependency.
  if (!IS_WIN && !mergedEnv.SSL_CERT_FILE && fs.existsSync('/etc/ssl/cert.pem')) {
    mergedEnv.SSL_CERT_FILE = '/etc/ssl/cert.pem';
  }

  return mergedEnv;
}

function resolveWindowsBinary(cmd, env) {
  if (!IS_WIN || !cmd) return cmd;
  if (path.isAbsolute(cmd) || cmd.includes('\\') || cmd.includes('/')) {
    if (fs.existsSync(cmd)) return cmd;
    for (const ext of ['.exe', '.cmd', '.bat', '.com']) {
      if (fs.existsSync(cmd + ext)) return cmd + ext;
    }
    return cmd;
  }

  const pathStr = env.PATH || env.Path || '';
  const dirs = pathStr.split(path.delimiter).filter(Boolean);
  const hasExt = /\.[a-z0-9]+$/i.test(cmd);
  const exts = hasExt
    ? ['']
    : (env.PATHEXT || '.EXE;.CMD;.BAT;.COM')
        .split(';')
        .map((e) => e.trim())
        .filter(Boolean);

  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, cmd + ext);
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return candidate;
        }
      } catch {
        // ignore
      }
    }
  }
  return cmd;
}

function escapeWinCmdArg(arg) {
  const s = String(arg);
  if (!s) return '""';
  if (!/[\s"&|<>^()]/.test(s)) return s;
  return `"${s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
}

export function spawnCrossPlatform(cmd, args = [], options = {}) {
  const env = options.env || buildEnhancedEnv();
  if (!IS_WIN) {
    return spawn(cmd, args, { ...options, env, shell: false });
  }

  const resolved = resolveWindowsBinary(cmd, env);
  if (/\.(cmd|bat)$/i.test(resolved)) {
    const comspec = env.ComSpec || 'cmd.exe';
    const cmdLine = [escapeWinCmdArg(resolved), ...args.map(escapeWinCmdArg)].join(' ');
    return spawn(comspec, ['/d', '/s', '/c', `"${cmdLine}"`], {
      ...options,
      env,
      shell: false,
      windowsVerbatimArguments: true,
    });
  }
  return spawn(resolved, args, { ...options, env, shell: false });
}

export function killProcessTree(target, force = false) {
  const isChildObj = Boolean(target && typeof target === 'object');
  const pid = typeof target === 'number' ? target : isChildObj ? target.pid : null;
  if (!pid || !Number.isInteger(pid) || pid <= 0) return;

  if (IS_WIN) {
    try {
      execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
    } catch {
      try {
        if (isChildObj && typeof target.kill === 'function') target.kill();
        else process.kill(pid);
      } catch {
        // ignore
      }
    }
    return;
  }

  const sig = force ? 'SIGKILL' : 'SIGTERM';
  try {
    if (isChildObj && typeof target.kill === 'function') {
      target.kill(sig);
    } else {
      process.kill(pid, sig);
    }
  } catch {
    // ignore
  }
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
    const child = spawnCrossPlatform(cmd, args, {
      cwd,
      env: buildEnhancedEnv(extraPath, extraEnv),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child, false);
      setTimeout(() => killProcessTree(child, true), 3000).unref();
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
    if (process.platform !== 'darwin') {
      throw new Error(`keychain: secret references are only supported on macOS. Use "env:<VAR>" on ${process.platform}.`);
    }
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
