import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assertWorkspaceAllowed } from '../config.mjs';
import { INSTALL_SCRIPT, callBridge } from '../ego-service.mjs';
import { runProcess } from '../proc.mjs';

const HOST_BRIDGE_AUTO_BINS = new Set(['lark-cli', 'ego-browser', 'colab']);

function detectPackageManager(cwd) {
  if (fs.existsSync(path.join(cwd, 'pnpm-lock.yaml'))) return 'pnpm';
  if (fs.existsSync(path.join(cwd, 'yarn.lock'))) return 'yarn';
  if (fs.existsSync(path.join(cwd, 'bun.lockb')) || fs.existsSync(path.join(cwd, 'bun.lock'))) return 'bun';
  return 'npm';
}

function assertSafeCommand(command, args, config) {
  const baseBin = path.basename(String(command || '').trim());
  const normalizedBin = process.platform === 'win32' ? baseBin.replace(/\.(exe|cmd|bat)$/i, '') : baseBin;
  if (!baseBin) throw new Error('Missing command name.');
  if (['sudo', 'su', 'rm', 'dd', 'mkfs', 'format', 'del'].includes(normalizedBin.toLowerCase())) {
    throw new Error(`Safety guardrail: executable "${baseBin}" is blocked.`);
  }
  if (!config.allowedBins.includes(baseBin) && !config.allowedBins.includes(normalizedBin)) {
    throw new Error(
      `Executable "${baseBin}" is not in allowedBins. Pass --allow-bins ${baseBin} or add it to allowBins in ${config.configPath}.`
    );
  }
  const joined = [baseBin, ...(args || []).map(String)].join(' ');
  if (/\bsudo\b/i.test(joined)) {
    throw new Error('Safety guardrail: sudo is blocked.');
  }
  return baseBin;
}

function readEnvKeyNames(filePath) {
  if (!fs.existsSync(filePath)) return [];
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return raw
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#') && line.includes('='))
      .map((line) => line.split('=')[0].replace(/^export\s+/, '').trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

export function createRunnerModule(config) {
  const tools = [
    {
      name: 'env_doctor',
      description: 'Inspect local Node, npm/pnpm/yarn, Python/uv, Git, SSH, Docker, SQLite availability, allowed roots, and configured services/databases.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'workspace_discover',
      description: 'Auto-detect a project tech stack, package manager, package.json scripts/workspaces, Makefile targets, Docker Compose, and .env variable NAMES (never values).',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          cwd: { type: 'string', description: 'Project root directory inside allowed roots.' },
        },
        required: ['cwd'],
      },
    },
    {
      name: 'project_run_script',
      description: 'Run a project build/test/lint/typecheck/custom script with full local PATH and loopback/network access (auto-detects npm/pnpm/yarn/bun, Makefile, or pytest/uv).',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          cwd: { type: 'string', description: 'Project root directory inside allowed roots.' },
          runner: {
            type: 'string',
            enum: ['auto', 'npm', 'pnpm', 'yarn', 'bun', 'make', 'pytest', 'uv', 'cargo', 'go'],
            description: 'Runner to use. Default "auto" detects from lockfiles / package.json.',
          },
          script: { type: 'string', description: 'Script/target name (e.g. "build", "test:spec", "lint").' },
          workspace: { type: 'string', description: 'Optional npm/pnpm workspace name (e.g. "@myorg/server").' },
          args: { type: 'array', items: { type: 'string' }, description: 'Extra arguments passed to the script.' },
          env: { type: 'object', additionalProperties: { type: 'string' }, description: 'Optional extra environment variables.' },
          timeout_ms: { type: 'number', description: 'Timeout in ms, default 300000.' },
        },
        required: ['cwd', 'script'],
      },
    },
    {
      name: 'package_install',
      description: 'Install or add dependencies in an allowed project directory (supports npm, pnpm, yarn, bun, pip3, uv).',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          cwd: { type: 'string', description: 'Project root directory inside allowed roots.' },
          manager: {
            type: 'string',
            enum: ['auto', 'npm', 'pnpm', 'yarn', 'bun', 'pip3', 'uv'],
            description: 'Package manager. Default "auto".',
          },
          packages: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional package names to add. Omit to install from lockfile/manifest.',
          },
          dev: { type: 'boolean', description: 'Install as devDependency (for JS/TS or uv). Default false.' },
          workspace: { type: 'string', description: 'Optional workspace flag.' },
          timeout_ms: { type: 'number', description: 'Timeout in ms, default 300000.' },
        },
        required: ['cwd'],
      },
    },
    {
      name: 'cmd_exec',
      description: 'Run an allowlisted binary with explicit argument array (shell: false) inside an allowed workspace with full network/loopback access.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          cwd: { type: 'string', description: 'Working directory inside allowed roots.' },
          command: { type: 'string', description: 'Executable name from allowlist (e.g. "node", "npx", "python3", "docker", "gh").' },
          args: { type: 'array', items: { type: 'string' }, description: 'Explicit argument array (never shell-interpolated).' },
          env: { type: 'object', additionalProperties: { type: 'string' }, description: 'Optional extra environment variables.' },
          timeout_ms: { type: 'number', description: 'Timeout in ms, default 180000.' },
        },
        required: ['cwd', 'command'],
      },
    },
  ];

  const handlers = {
    async env_doctor() {
      const checks = [
        ['node', ['--version']],
        ['npm', ['--version']],
        ['pnpm', ['--version']],
        ['python3', ['--version']],
        ['uv', ['--version']],
        ['git', ['--version']],
        ['gh', ['--version']],
        ['ssh', ['-V']],
        ['docker', ['--version']],
        ['sqlite3', ['--version']],
        ['lark-cli', ['--version']],
        ['cua-driver', ['--version']],
        ['colab', ['version']],
      ];
      const results = await Promise.all(
        checks.map(async ([bin, args]) => {
          const r = await runProcess(bin, args, { timeoutMs: 5000, extraPath: config.extraPath });
          const version = (r.stdout || r.stderr).split('\n')[0]?.trim() || null;
          return [bin, { available: r.code === 0, version: r.code === 0 ? version : null }];
        })
      );

      return {
        ok: true,
        platform: `${os.platform()} ${os.arch()}`,
        config_path: config.configPath,
        config_exists: fs.existsSync(config.configPath),
        audit_log_path: config.auditLogPath,
        skills_dir: config.skillsDir,
        skills_dir_exists: fs.existsSync(config.skillsDir),
        skills_dirs: (config.skillsDirs || [config.skillsDir]).map((dir) => ({
          path: dir,
          exists: fs.existsSync(dir),
        })),
        allowed_roots: config.allowedRoots,
        enabled_modules: config.enabledModules,
        ssh_host_allowlist: config.sshHostAllowlist,
        registered_services: Object.keys(config.services),
        registered_databases: Object.keys(config.databases || {}),
        toolchains: Object.fromEntries(results),
      };
    },

    async workspace_discover({ cwd }) {
      const workdir = assertWorkspaceAllowed(cwd, config);
      if (!fs.existsSync(workdir)) return { ok: false, error: `Directory not found: ${workdir}` };

      const stack = [];
      let packageManager = null;
      let scripts = {};
      let workspaces = null;

      const pkgPath = path.join(workdir, 'package.json');
      if (fs.existsSync(pkgPath)) {
        stack.push('node');
        packageManager = detectPackageManager(workdir);
        try {
          const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
          scripts = pkg.scripts || {};
          workspaces = pkg.workspaces || null;
          const allDeps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
          if (allDeps.typescript) stack.push('typescript');
          if (allDeps.react) stack.push('react');
          if (allDeps.vue) stack.push('vue');
          if (allDeps.next) stack.push('nextjs');
          if (allDeps.vite) stack.push('vite');
          if (allDeps.electron) stack.push('electron');
          if (allDeps.express || allDeps.fastify || allDeps['@nestjs/core']) stack.push('node-backend');
        } catch {
          // ignore malformed package.json
        }
      }

      if (fs.existsSync(path.join(workdir, 'pyproject.toml')) || fs.existsSync(path.join(workdir, 'requirements.txt'))) {
        stack.push('python');
      }
      if (fs.existsSync(path.join(workdir, 'go.mod'))) stack.push('go');
      if (fs.existsSync(path.join(workdir, 'Cargo.toml'))) stack.push('rust');

      const hasCompose =
        fs.existsSync(path.join(workdir, 'docker-compose.yml')) ||
        fs.existsSync(path.join(workdir, 'docker-compose.yaml')) ||
        fs.existsSync(path.join(workdir, 'compose.yaml')) ||
        fs.existsSync(path.join(workdir, 'compose.yml'));
      if (hasCompose) stack.push('docker-compose');

      let makeTargets = [];
      const makefilePath = path.join(workdir, 'Makefile');
      if (fs.existsSync(makefilePath)) {
        try {
          const raw = fs.readFileSync(makefilePath, 'utf8');
          makeTargets = [...raw.matchAll(/^([a-zA-Z0-9_.-]+)\s*:/gm)]
            .map((m) => m[1])
            .filter((t) => !t.startsWith('.'));
        } catch {
          // ignore
        }
      }

      const envFiles = ['.env', '.env.local', '.env.example']
        .filter((name) => fs.existsSync(path.join(workdir, name)))
        .map((name) => ({ file: name, keys: readEnvKeyNames(path.join(workdir, name)) }));

      return {
        ok: true,
        cwd: workdir,
        is_git_repo: fs.existsSync(path.join(workdir, '.git')),
        stack: [...new Set(stack)],
        package_manager: packageManager,
        scripts,
        workspaces,
        make_targets: makeTargets,
        has_docker_compose: hasCompose,
        env_files: envFiles,
      };
    },

    async project_run_script({ cwd, runner = 'auto', script, workspace, args = [], env = {}, timeout_ms = 300_000 }) {
      const workdir = assertWorkspaceAllowed(cwd, config);
      const extraArgs = Array.isArray(args) ? args.map(String) : [];
      let resolvedRunner = runner;
      if (resolvedRunner === 'auto') {
        if (fs.existsSync(path.join(workdir, 'package.json'))) {
          resolvedRunner = detectPackageManager(workdir);
        } else if (fs.existsSync(path.join(workdir, 'Makefile'))) {
          resolvedRunner = 'make';
        } else if (fs.existsSync(path.join(workdir, 'pyproject.toml'))) {
          resolvedRunner = 'uv';
        } else {
          resolvedRunner = 'npm';
        }
      }

      let cmd = resolvedRunner;
      let cmdArgs = [];
      if (resolvedRunner === 'npm') {
        cmdArgs = ['run', script];
        if (workspace) cmdArgs.push('-w', workspace);
        if (extraArgs.length) cmdArgs.push('--', ...extraArgs);
      } else if (resolvedRunner === 'pnpm') {
        if (workspace) cmdArgs.push('--filter', workspace);
        cmdArgs.push('run', script, ...extraArgs);
      } else if (resolvedRunner === 'yarn') {
        if (workspace) cmdArgs.push('workspace', workspace);
        cmdArgs.push(script, ...extraArgs);
      } else if (resolvedRunner === 'bun') {
        cmdArgs = ['run', script, ...extraArgs];
      } else if (resolvedRunner === 'make') {
        cmdArgs = [script, ...extraArgs];
      } else if (resolvedRunner === 'uv') {
        cmdArgs = ['run', script, ...extraArgs];
      } else if (resolvedRunner === 'pytest') {
        cmdArgs = [script, ...extraArgs].filter(Boolean);
      } else {
        cmdArgs = [script, ...extraArgs];
      }

      const res = await runProcess(cmd, cmdArgs, {
        cwd: workdir,
        timeoutMs: timeout_ms,
        extraPath: config.extraPath,
        extraEnv: env,
      });

      return {
        ok: res.code === 0,
        runner: resolvedRunner,
        command: [cmd, ...cmdArgs].join(' '),
        code: res.code,
        elapsedMs: res.elapsedMs,
        timedOut: res.timedOut,
        stdout: res.stdout,
        stderr: res.stderr,
      };
    },

    async package_install({ cwd, manager = 'auto', packages = [], dev = false, workspace, timeout_ms = 300_000 }) {
      const workdir = assertWorkspaceAllowed(cwd, config);
      const pkgs = Array.isArray(packages) ? packages.map(String).filter(Boolean) : [];
      let resolved = manager;
      if (resolved === 'auto') {
        if (fs.existsSync(path.join(workdir, 'package.json'))) {
          resolved = detectPackageManager(workdir);
        } else if (fs.existsSync(path.join(workdir, 'uv.lock')) || fs.existsSync(path.join(workdir, 'pyproject.toml'))) {
          resolved = 'uv';
        } else {
          resolved = 'npm';
        }
      }

      let cmd = resolved;
      let args = [];
      if (resolved === 'npm') {
        args = pkgs.length ? ['install', ...(dev ? ['-D'] : []), ...pkgs] : ['install'];
        if (workspace) args.push('-w', workspace);
      } else if (resolved === 'pnpm') {
        if (workspace) args.push('--filter', workspace);
        args.push(...(pkgs.length ? ['add', ...(dev ? ['-D'] : []), ...pkgs] : ['install']));
      } else if (resolved === 'yarn') {
        if (workspace) args.push('workspace', workspace);
        args.push(...(pkgs.length ? ['add', ...(dev ? ['-D'] : []), ...pkgs] : ['install']));
      } else if (resolved === 'bun') {
        args = pkgs.length ? ['add', ...(dev ? ['-d'] : []), ...pkgs] : ['install'];
      } else if (resolved === 'uv') {
        args = pkgs.length ? ['add', ...(dev ? ['--dev'] : []), ...pkgs] : ['sync'];
      } else if (resolved === 'pip3') {
        args = pkgs.length ? ['install', ...pkgs] : ['install', '-r', 'requirements.txt'];
      }

      const res = await runProcess(cmd, args, {
        cwd: workdir,
        timeoutMs: timeout_ms,
        extraPath: config.extraPath,
      });

      return {
        ok: res.code === 0,
        manager: resolved,
        command: [cmd, ...args].join(' '),
        code: res.code,
        elapsedMs: res.elapsedMs,
        timedOut: res.timedOut,
        stdout: res.stdout,
        stderr: res.stderr,
      };
    },

    async cmd_exec({ cwd, command, args = [], env = {}, timeout_ms = 180_000 }) {
      const workdir = assertWorkspaceAllowed(cwd, config);
      const argList = Array.isArray(args) ? args.map(String) : [];
      const bin = assertSafeCommand(command, argList, config);

      // Route macOS Keychain/XPC-dependent CLIs (lark-cli, ego-browser, colab) through host-bridge when available
      if (process.platform === 'darwin' && HOST_BRIDGE_AUTO_BINS.has(bin) && argList.length > 0) {
        const port = config.egoBridgePort || 47891;
        const health = await callBridge(port, 'GET', '/health', null, 1500);
        const allowedOnBridge = Array.isArray(health.data?.allowed_cmds) && health.data.allowed_cmds.includes(bin);
        if (health.connected && health.status === 200 && allowedOnBridge) {
          const bridged = await callBridge(
            port,
            'POST',
            '/run',
            { cmd: bin, args: argList, cwd: workdir, timeoutMs: timeout_ms },
            timeout_ms + 5000
          );
          if (bridged.connected && bridged.status === 200 && bridged.data) {
            return {
              ...bridged.data,
              command: [bin, ...argList].join(' '),
              via: 'host-bridge',
            };
          }
        }
      }

      const res = await runProcess(bin, argList, {
        cwd: workdir,
        timeoutMs: timeout_ms,
        extraPath: config.extraPath,
        extraEnv: env,
      });

      const keychainBlocked = /keychain Get failed|keychain not initialized|NoKeyringError|keyring/i.test(res.stderr);
      const OPTIONAL_CLI_HINTS = {
        'lark-cli': 'lark-cli is an optional Feishu/Lark CLI integration and is not installed on this machine.',
        'cua-driver': 'cua-driver is an optional desktop UI automation CLI and is not installed on this machine.',
        colab: 'colab (google-colab-cli) is an optional Google Colab CLI integration (Linux/macOS or WSL2) and is not installed on this machine.',
        'ego-browser': 'ego-browser is optional and not installed. Use built-in cdp_launch / cdp_exec for Chrome/Edge CDP automation instead.',
      };
      const notInstalledOptional =
        res.code !== 0 &&
        OPTIONAL_CLI_HINTS[bin] &&
        /ENOENT|not found|not recognized/i.test(res.stderr);

      return {
        ok: res.code === 0,
        command: [bin, ...argList].join(' '),
        code: res.code,
        elapsedMs: res.elapsedMs,
        timedOut: res.timedOut,
        stdout: res.stdout,
        stderr: res.stderr,
        ...(notInstalledOptional
          ? {
              optional_integration: true,
              hint: OPTIONAL_CLI_HINTS[bin],
            }
          : keychainBlocked
            ? {
                hint: `${bin} cannot access macOS Keychain inside sandbox. Refresh the host bridge once in Terminal: ${process.execPath} ${INSTALL_SCRIPT}`,
              }
            : {}),
      };
    },
  };

  return { tools, handlers };
}
