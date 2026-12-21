import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const ALL_MODULES = ['git', 'runner', 'process', 'jobs', 'ssh', 'http', 'db', 'docker', 'planner', 'skills', 'ego', 'cdp'];

export const DEFAULT_ALLOWED_BINS = [
  'node', 'npm', 'npx', 'pnpm', 'yarn', 'bun', 'tsx',
  'python', 'python3', 'pip', 'pip3', 'uv', 'pytest', 'poetry',
  'go', 'cargo', 'rustc', 'make', 'cmake', 'gradle', 'mvn',
  'git', 'gh', 'glab', 'docker', 'docker-compose', 'kubectl', 'helm',
  'curl', 'lsof', 'rsync', 'scp', 'ssh', 'swift', 'xcodebuild', 'brew',
  'sqlite3', 'psql', 'mysql', 'redis-cli', 'ego-browser', 'lark-cli', 'cua-driver', 'colab',
];

export const DEFAULT_PROTECTED_BRANCHES = ['main', 'master', 'production', 'prod', 'release'];

export const DEFAULT_SKILLS_DIRS = [
  '~/.agents/skills',
  '~/.codex/skills',
  '~/.claude/skills',
  '~/.gemini/skills',
  '~/.grok/skills',
];

const REDACT_PATTERNS = [
  /(Bearer\s+)[A-Za-z0-9._~+/-]{12,}/gi,
  /(Authorization["']?\s*[:=]\s*["']?(?:Bearer|Basic|Token)\s+)[^\s"',}]+/gi,
  /\b(ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{16,})\b/g,
  /([A-Za-z0-9_]*(?:TOKEN|SECRET|PASSWORD|API_KEY|PRIVATE_KEY)[A-Za-z0-9_]*\s*=\s*)([^\s"'`]{6,})/gi,
];

function splitList(val) {
  if (!val) return [];
  if (Array.isArray(val)) return val.map((s) => String(s).trim()).filter(Boolean);
  return String(val)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function expandHome(p) {
  if (!p) return p;
  if (p === '~') return os.homedir();
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  return p;
}

export function safeRealpath(targetPath) {
  const resolved = path.resolve(expandHome(targetPath));
  try {
    return fs.realpathSync(resolved);
  } catch {
    const dir = path.dirname(resolved);
    if (dir === resolved) return resolved;
    return path.join(safeRealpath(dir), path.basename(resolved));
  }
}

function getFileMtimeMs(filePath) {
  try {
    return fs.statSync(filePath).mtimeMs;
  } catch {
    return 0;
  }
}

function loadJsonConfig(configPath) {
  if (!configPath) return {};
  const resolved = safeRealpath(configPath);
  if (!fs.existsSync(resolved)) return {};
  try {
    const raw = fs.readFileSync(resolved, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (err) {
    process.stderr.write(`[dev-bridge-mcp] Failed to parse config ${resolved}: ${err.message}\n`);
    return {};
  }
}

export function parseConfig(argv = process.argv.slice(2), env = process.env) {
  const home = os.homedir();
  const cliRoots = [];
  let cliModules = null;
  let cliConfigPath = null;
  let cliSshHosts = null;
  let cliAllowBins = null;
  let cliAuditLog = null;
  let cliSkillsDir = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--roots' || arg === '--root') {
      cliRoots.push(...splitList(argv[++i]));
    } else if (arg.startsWith('--roots=')) {
      cliRoots.push(...splitList(arg.slice('--roots='.length)));
    } else if (arg.startsWith('--root=')) {
      cliRoots.push(...splitList(arg.slice('--root='.length)));
    } else if (arg === '--modules') {
      cliModules = splitList(argv[++i]);
    } else if (arg.startsWith('--modules=')) {
      cliModules = splitList(arg.slice('--modules='.length));
    } else if (arg === '--config') {
      cliConfigPath = argv[++i];
    } else if (arg.startsWith('--config=')) {
      cliConfigPath = arg.slice('--config='.length);
    } else if (arg === '--ssh-hosts') {
      cliSshHosts = splitList(argv[++i]);
    } else if (arg.startsWith('--ssh-hosts=')) {
      cliSshHosts = splitList(arg.slice('--ssh-hosts='.length));
    } else if (arg === '--allow-bins') {
      cliAllowBins = splitList(argv[++i]);
    } else if (arg.startsWith('--allow-bins=')) {
      cliAllowBins = splitList(arg.slice('--allow-bins='.length));
    } else if (arg === '--audit-log') {
      cliAuditLog = argv[++i];
    } else if (arg.startsWith('--audit-log=')) {
      cliAuditLog = arg.slice('--audit-log='.length);
    } else if (arg === '--skills-dir' || arg === '--skills-dirs') {
      cliSkillsDir = cliSkillsDir ? `${cliSkillsDir},${argv[++i]}` : argv[++i];
    } else if (arg.startsWith('--skills-dir=')) {
      const v = arg.slice('--skills-dir='.length);
      cliSkillsDir = cliSkillsDir ? `${cliSkillsDir},${v}` : v;
    } else if (arg.startsWith('--skills-dirs=')) {
      const v = arg.slice('--skills-dirs='.length);
      cliSkillsDir = cliSkillsDir ? `${cliSkillsDir},${v}` : v;
    }
  }

  const defaultConfigPath = path.join(home, '.dev-bridge-mcp', 'config.json');
  const configPath = safeRealpath(cliConfigPath || env.DEV_BRIDGE_CONFIG || defaultConfigPath);
  const configMtimeMs = getFileMtimeMs(configPath);
  const fileConfig = loadJsonConfig(configPath);

  const envRoots = splitList(env.DEV_BRIDGE_ROOTS);
  const fileRoots = splitList(fileConfig.allowedRoots);

  const tmpRoots = process.platform === 'win32' ? [os.tmpdir()] : [os.tmpdir(), '/tmp'];
  const fallbackRoots = [
    process.cwd(),
    path.join(home, 'Code'),
    path.join(home, 'Projects'),
    ...tmpRoots,
  ].filter((p) => {
    try {
      return fs.existsSync(p);
    } catch {
      return false;
    }
  });

  const rawRoots =
    cliRoots.length > 0
      ? [...cliRoots, ...tmpRoots]
      : envRoots.length > 0
        ? [...envRoots, ...tmpRoots]
        : fileRoots.length > 0
          ? [...fileRoots, ...tmpRoots]
          : fallbackRoots;

  const allowedRoots = [...new Set(rawRoots.map(safeRealpath))];

  const envModules = env.DEV_BRIDGE_MODULES ? splitList(env.DEV_BRIDGE_MODULES) : null;
  const fileModules = Array.isArray(fileConfig.enabledModules) ? splitList(fileConfig.enabledModules) : null;
  const requestedModules = cliModules || envModules || fileModules || ALL_MODULES;
  const enabledModules = requestedModules.filter((m) => ALL_MODULES.includes(m));

  const envSshHosts = env.DEV_BRIDGE_SSH_HOSTS ? splitList(env.DEV_BRIDGE_SSH_HOSTS) : null;
  const fileSshHosts = Array.isArray(fileConfig.sshHosts)
    ? splitList(fileConfig.sshHosts)
    : fileConfig.sshHosts && typeof fileConfig.sshHosts === 'object'
      ? Object.keys(fileConfig.sshHosts)
      : null;
  const sshHostAllowlist = cliSshHosts || envSshHosts || fileSshHosts || null;

  const extraBins = [
    ...splitList(cliAllowBins),
    ...splitList(env.DEV_BRIDGE_ALLOW_BINS),
    ...splitList(fileConfig.allowBins),
  ];
  const allowedBins = [...new Set([...DEFAULT_ALLOWED_BINS, ...extraBins])];

  const protectedBranches = Array.isArray(fileConfig.git?.protectedBranches)
    ? splitList(fileConfig.git.protectedBranches)
    : DEFAULT_PROTECTED_BRANCHES;

  const services =
    fileConfig.services && typeof fileConfig.services === 'object' ? fileConfig.services : {};

  const databases =
    fileConfig.databases && typeof fileConfig.databases === 'object' ? fileConfig.databases : {};

  const auditLogPath = safeRealpath(
    cliAuditLog || env.DEV_BRIDGE_AUDIT_LOG || fileConfig.auditLogPath || path.join(home, '.dev-bridge-mcp', 'audit.jsonl')
  );

  const plansDir = safeRealpath(
    env.DEV_BRIDGE_PLANS_DIR || fileConfig.plansDir || path.join(home, '.dev-bridge-mcp', 'plans')
  );

  const jobsDir = safeRealpath(
    env.DEV_BRIDGE_JOBS_DIR || fileConfig.jobsDir || path.join(home, '.dev-bridge-mcp', 'jobs')
  );

  const notifications =
    fileConfig.notifications && typeof fileConfig.notifications === 'object'
      ? fileConfig.notifications
      : { os: false, webhookUrl: '', webhooks: {} };

  const cliSkillsList = splitList(cliSkillsDir);
  const envSkillsList = [
    ...splitList(env.DEV_BRIDGE_SKILLS_DIRS),
    ...splitList(env.DEV_BRIDGE_SKILLS_DIR),
  ];
  const fileSkillsList = [
    ...splitList(fileConfig.skillsDirs),
    ...splitList(fileConfig.skillsDir),
  ];
  const rawSkillsDirs =
    cliSkillsList.length > 0
      ? cliSkillsList
      : envSkillsList.length > 0
        ? envSkillsList
        : fileSkillsList.length > 0
          ? fileSkillsList
          : DEFAULT_SKILLS_DIRS;
  const skillsDirs = [...new Set(rawSkillsDirs.map(safeRealpath))];
  const skillsDir = skillsDirs[0];

  const egoBridgePort = Number(env.DEV_BRIDGE_EGO_PORT || fileConfig.egoBridgePort || 47891);
  const cdpPort = Number(env.DEV_BRIDGE_CDP_PORT || fileConfig.cdpPort || 9222);
  const cdpProfileDir = safeRealpath(
    env.DEV_BRIDGE_CDP_PROFILE_DIR || fileConfig.cdpProfileDir || path.join(home, '.dev-bridge-mcp', 'chrome-cdp-profile')
  );

  return {
    _argv: argv,
    _env: env,
    _configMtimeMs: configMtimeMs,
    configPath,
    allowedRoots,
    enabledModules: enabledModules.length > 0 ? enabledModules : ALL_MODULES,
    sshHostAllowlist,
    sshHostRules:
      fileConfig.sshHosts && !Array.isArray(fileConfig.sshHosts) && typeof fileConfig.sshHosts === 'object'
        ? fileConfig.sshHosts
        : {},
    allowedBins,
    protectedBranches,
    services,
    databases,
    auditLogPath,
    plansDir,
    jobsDir,
    notifications,
    skillsDir,
    skillsDirs,
    egoBridgePort,
    cdpPort,
    cdpProfileDir,
    extraPath: splitList(fileConfig.envPathPrefix),
  };
}

/**
 * Hot-reloads mutable fields in-place when ~/.dev-bridge-mcp/config.json changes on disk,
 * so adding a new service, SSH host, database, or root needs no MCP restart.
 */
export function reloadConfigIfChanged(config) {
  const currentMtime = getFileMtimeMs(config.configPath);
  if (currentMtime === config._configMtimeMs) return false;
  const next = parseConfig(config._argv, config._env);
  Object.assign(config, next);
  return true;
}

export function isWithinRoots(targetPath, roots) {
  const realTarget = safeRealpath(targetPath);
  const normTarget = process.platform === 'win32' ? realTarget.toLowerCase() : realTarget;
  return roots.some((root) => {
    const normRoot = process.platform === 'win32' ? root.toLowerCase() : root;
    return normTarget === normRoot || normTarget.startsWith(normRoot + path.sep);
  });
}

export function assertWorkspaceAllowed(targetPath, config) {
  if (!targetPath) throw new Error('Missing required workspace/cwd path.');
  const realTarget = safeRealpath(targetPath);
  if (!isWithinRoots(realTarget, config.allowedRoots)) {
    throw new Error(
      `Path outside allowed roots: ${targetPath}. Pass --roots <dir> or configure allowedRoots in ${config.configPath}.`
    );
  }
  return realTarget;
}

export function redactSecrets(text, extraSecrets = []) {
  if (typeof text !== 'string' || !text) return text;
  let out = text;
  for (const secret of extraSecrets) {
    if (typeof secret === 'string' && secret.length >= 6) {
      out = out.split(secret).join('[REDACTED]');
    }
  }
  for (const pattern of REDACT_PATTERNS) {
    out = out.replace(pattern, (match, p1) => {
      if (p1 && match.startsWith(p1) && match.length > p1.length) {
        return `${p1}[REDACTED]`;
      }
      return '[REDACTED]';
    });
  }
  return out;
}

export function writeAudit(config, entry) {
  try {
    const dir = path.dirname(config.auditLogPath);
    fs.mkdirSync(dir, { recursive: true });
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      ...entry,
    });
    fs.appendFileSync(config.auditLogPath, `${line}\n`, 'utf8');
  } catch {
    // Never fail a tool call because audit logging failed
  }
}
