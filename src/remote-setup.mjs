import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '..');
export const HTTP_BIN_PATH = path.join(REPO_ROOT, 'bin', 'dev-bridge-http.mjs');
export const EGO_INSTALL_BIN_PATH = path.join(REPO_ROOT, 'bin', 'install-ego-bridge.mjs');

export const MAC_HTTP_LABEL = 'io.dev-bridge-mcp.http';
export const MAC_CFD_LABEL = 'io.dev-bridge-mcp.cloudflared';
export const WIN_HTTP_TASK = 'DevBridgeMcpHttp';
export const WIN_CFD_TASK = 'DevBridgeMcpCloudflared';
export const LINUX_HTTP_UNIT = 'dev-bridge-http.service';
export const LINUX_CFD_UNIT = 'dev-bridge-cloudflared.service';

function xmlEscape(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function cmdQuote(arg) {
  const s = String(arg);
  if (!/[\s"&|<>^()]/.test(s)) return s;
  return `"${s.replace(/"/g, '""')}"`;
}

export function generateClientSecret() {
  return `dbm_${crypto.randomBytes(24).toString('hex')}`;
}

export function defaultPlatformSlug(platform = process.platform) {
  if (platform === 'darwin') return 'mac';
  if (platform === 'win32') return 'win';
  return 'linux';
}

export function parseSetupArgs(argv = [], platform = process.platform) {
  const slug = defaultPlatformSlug(platform);
  const opts = {
    action: 'install',
    roots: '',
    port: 47892,
    host: '127.0.0.1',
    sshHosts: '',
    clientId: `dev-bridge-${slug}`,
    clientSecret: '',
    domain: '',
    tunnel: `dev-bridge-${slug}`,
    withEgo: false,
    dryRun: false,
    yes: false,
    help: false,
  };

  let i = 0;
  if (argv[0] && !argv[0].startsWith('-')) {
    const sub = argv[0].toLowerCase();
    if (['install', 'status', 'restart', 'uninstall', 'help'].includes(sub)) {
      opts.action = sub;
      if (sub === 'help') opts.help = true;
      i = 1;
    }
  }

  for (; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') opts.help = true;
    else if (a === '-y' || a === '--yes') opts.yes = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--with-ego') opts.withEgo = true;
    else if (a === '--roots') opts.roots = argv[++i] || '';
    else if (a.startsWith('--roots=')) opts.roots = a.slice('--roots='.length);
    else if (a === '--port') opts.port = Number(argv[++i] || 47892);
    else if (a.startsWith('--port=')) opts.port = Number(a.slice('--port='.length));
    else if (a === '--host') opts.host = argv[++i] || '127.0.0.1';
    else if (a.startsWith('--host=')) opts.host = a.slice('--host='.length);
    else if (a === '--ssh-hosts') opts.sshHosts = argv[++i] || '';
    else if (a.startsWith('--ssh-hosts=')) opts.sshHosts = a.slice('--ssh-hosts='.length);
    else if (a === '--client-id') opts.clientId = argv[++i] || opts.clientId;
    else if (a.startsWith('--client-id=')) opts.clientId = a.slice('--client-id='.length);
    else if (a === '--client-secret') opts.clientSecret = argv[++i] || '';
    else if (a.startsWith('--client-secret=')) opts.clientSecret = a.slice('--client-secret='.length);
    else if (a === '--domain') opts.domain = (argv[++i] || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
    else if (a.startsWith('--domain=')) opts.domain = a.slice('--domain='.length).trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
    else if (a === '--tunnel') opts.tunnel = argv[++i] || opts.tunnel;
    else if (a.startsWith('--tunnel=')) opts.tunnel = a.slice('--tunnel='.length);
  }

  return opts;
}

export function buildHttpServerArgs({ binPath = HTTP_BIN_PATH, port = 47892, host = '127.0.0.1', roots = '', sshHosts = '', clientId, clientSecret }) {
  const args = [binPath, '--host', String(host), '--port', String(port)];
  if (roots) args.push('--roots', roots);
  if (sshHosts) args.push('--ssh-hosts', sshHosts);
  if (clientId) args.push('--client-id', clientId);
  if (clientSecret) args.push('--client-secret', clientSecret);
  return args;
}

export function buildCloudflaredConfigYaml({ tunnelId, credentialsFile, domain, port = 47892, host = '127.0.0.1' }) {
  const serviceUrl = ['http', '://', host, ':', port].join('');
  return [
    `tunnel: ${tunnelId}`,
    `credentials-file: ${credentialsFile}`,
    'protocol: quic',
    'ingress:',
    `  - hostname: ${domain}`,
    `    service: ${serviceUrl}`,
    '  - service: http_status:404',
    '',
  ].join('\n');
}

export function buildMacHttpPlist({
  label = MAC_HTTP_LABEL,
  nodePath,
  binPath = HTTP_BIN_PATH,
  port = 47892,
  host = '127.0.0.1',
  roots = '',
  sshHosts = '',
  clientId,
  clientSecret,
  homeDir,
  logPath,
}) {
  const programArgs = [nodePath, ...buildHttpServerArgs({ binPath, port, host, roots, sshHosts, clientId, clientSecret })];
  const envPath = `/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${path.posix.join(homeDir, '.local/bin')}`;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    `  <key>Label</key><string>${xmlEscape(label)}</string>`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    ...programArgs.map((a) => `    <string>${xmlEscape(a)}</string>`),
    '  </array>',
    '  <key>EnvironmentVariables</key>',
    '  <dict>',
    `    <key>PATH</key><string>${xmlEscape(envPath)}</string>`,
    `    <key>HOME</key><string>${xmlEscape(homeDir)}</string>`,
    '  </dict>',
    '  <key>RunAtLoad</key><true/>',
    '  <key>KeepAlive</key><true/>',
    `  <key>StandardOutPath</key><string>${xmlEscape(logPath)}</string>`,
    `  <key>StandardErrorPath</key><string>${xmlEscape(logPath)}</string>`,
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

export function buildMacCloudflaredPlist({
  label = MAC_CFD_LABEL,
  cloudflaredPath,
  configPath,
  tunnelName,
  logPath,
}) {
  const programArgs = [cloudflaredPath, 'tunnel', '--config', configPath, '--protocol', 'quic', 'run', tunnelName];
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    `  <key>Label</key><string>${xmlEscape(label)}</string>`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    ...programArgs.map((a) => `    <string>${xmlEscape(a)}</string>`),
    '  </array>',
    '  <key>RunAtLoad</key><true/>',
    '  <key>KeepAlive</key><true/>',
    `  <key>StandardOutPath</key><string>${xmlEscape(logPath)}</string>`,
    `  <key>StandardErrorPath</key><string>${xmlEscape(logPath)}</string>`,
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

export function buildWindowsLaunchScripts({ exePath, args = [], logPath, cmdPath }) {
  const commandLine = [cmdQuote(exePath), ...args.map(cmdQuote)].join(' ');
  const cmdContent = [
    '@echo off',
    'setlocal',
    ':loop',
    `${commandLine} >> ${cmdQuote(logPath)} 2>&1`,
    'timeout /t 3 /nobreak >nul',
    'goto loop',
    '',
  ].join('\r\n');

  const escapedCmdPath = String(cmdPath).replace(/"/g, '""');
  const vbsContent = [
    'Set WshShell = CreateObject("WScript.Shell")',
    `WshShell.Run """${escapedCmdPath}""", 0, False`,
    '',
  ].join('\r\n');

  return { cmdContent, vbsContent };
}

export function getWindowsStartupDir(homeDir = os.homedir()) {
  const appData =
    process.platform === 'win32' && process.env.APPDATA
      ? process.env.APPDATA
      : path.win32.join(homeDir, 'AppData', 'Roaming');
  return path.win32.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
}

export function extractExistingClientSecret(homeDir = os.homedir(), platform = process.platform) {
  try {
    if (platform === 'darwin') {
      const plist = path.join(homeDir, 'Library', 'LaunchAgents', `${MAC_HTTP_LABEL}.plist`);
      if (!fs.existsSync(plist)) return '';
      const raw = fs.readFileSync(plist, 'utf8');
      const m = raw.match(/<string>--client-secret<\/string>\s*<string>([^<]+)<\/string>/);
      return m ? m[1].trim() : '';
    }
    if (platform === 'win32') {
      const cmd = path.join(homeDir, '.dev-bridge-mcp', 'start-http.cmd');
      if (!fs.existsSync(cmd)) return '';
      const raw = fs.readFileSync(cmd, 'utf8');
      const m = raw.match(/--client-secret\s+"?([^"\s\r\n]+)"?/);
      return m ? m[1].trim() : '';
    }
    const unit = path.join(homeDir, '.config', 'systemd', 'user', LINUX_HTTP_UNIT);
    if (!fs.existsSync(unit)) return '';
    const raw = fs.readFileSync(unit, 'utf8');
    const m = raw.match(/--client-secret\s+"?([^"\s\r\n]+)"?/);
    return m ? m[1].trim() : '';
  } catch {
    return '';
  }
}

function stopWindowsProcessesByMarkers(markers = []) {
  const valid = markers.filter(Boolean);
  if (valid.length === 0) return;
  const conditions = valid.map((m) => `$_.CommandLine -like '*${String(m).replace(/'/g, "''")}*'`).join(' -or ');
  const psScript = `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and (${conditions}) } | ForEach-Object { & taskkill.exe /PID $_.ProcessId /T /F 2>$null | Out-Null }`;
  spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], { windowsHide: true });
}

export function buildLinuxSystemdUnit({ description, exePath, args = [], homeDir, logPath }) {
  const execStart = [exePath, ...args]
    .map((a) => (/[\s"'\\]/.test(String(a)) ? `"${String(a).replace(/(["\\])/g, '\\$1')}"` : String(a)))
    .join(' ');
  return [
    '[Unit]',
    `Description=${description}`,
    'After=network-online.target',
    '',
    '[Service]',
    'Type=simple',
    `Environment=HOME=${homeDir}`,
    `ExecStart=${execStart}`,
    'Restart=always',
    'RestartSec=3',
    `StandardOutput=append:${logPath}`,
    `StandardError=append:${logPath}`,
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n');
}

function findBinary(name, candidates = []) {
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  const locator = process.platform === 'win32' ? 'where' : 'which';
  const res = spawnSync(locator, [name], { encoding: 'utf8', windowsHide: true });
  if (res.status === 0 && res.stdout) {
    const first = res.stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    if (first && fs.existsSync(first)) return first;
  }
  return null;
}

function getStatePath(homeDir = os.homedir()) {
  return path.join(homeDir, '.dev-bridge-mcp', 'remote-state.json');
}

function readState(homeDir = os.homedir()) {
  try {
    return JSON.parse(fs.readFileSync(getStatePath(homeDir), 'utf8'));
  } catch {
    return {};
  }
}

function writeState(state, homeDir = os.homedir()) {
  const dir = path.join(homeDir, '.dev-bridge-mcp');
  fs.mkdirSync(dir, { recursive: true });
  const p = getStatePath(homeDir);
  fs.writeFileSync(p, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
}

function writePrivateFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(filePath, 0o600);
    } catch {
      // ignore
    }
  }
}

function promptLine(rl, question, defaultVal = '') {
  return new Promise((resolve) => {
    const suffix = defaultVal ? ` [${defaultVal}]` : '';
    rl.question(`${question}${suffix}: `, (answer) => {
      const trimmed = answer.trim();
      resolve(trimmed || defaultVal);
    });
  });
}

async function collectInteractiveOptions(opts) {
  if (opts.yes || opts.dryRun || !process.stdin.isTTY) {
    if (!opts.roots) opts.roots = os.homedir();
    if (!opts.clientSecret) opts.clientSecret = generateClientSecret();
    return opts;
  }

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    console.log('\n=== dev-bridge-mcp Remote MCP One-Click Setup ===\n');
    opts.roots = await promptLine(rl, 'Workspace root(s) to allow (comma-separated)', opts.roots || os.homedir());
    opts.port = Number(await promptLine(rl, 'Local HTTP port (bound to 127.0.0.1 only)', String(opts.port)));
    opts.sshHosts = await promptLine(rl, 'Optional SSH host allowlist (comma-separated, leave blank for none)', opts.sshHosts);
    opts.clientId = await promptLine(rl, 'OAuth 2.0 Client ID', opts.clientId);
    if (!opts.clientSecret) {
      opts.clientSecret = generateClientSecret();
    }
    opts.domain = (await promptLine(
      rl,
      'Optional Cloudflare custom domain (e.g. mcp-mac.example.com; leave blank for local-only)',
      opts.domain
    ))
      .trim()
      .replace(/^https?:\/\//i, '')
      .replace(/\/.*$/, '');
    if (opts.domain) {
      opts.tunnel = await promptLine(rl, 'Cloudflare Named Tunnel name', opts.tunnel);
    }
    if (process.platform === 'darwin' && !opts.withEgo) {
      const ans = await promptLine(rl, 'Also install macOS ego-host-bridge LaunchAgent? (y/N)', 'N');
      opts.withEgo = /^y(es)?$/i.test(ans);
    }
  } finally {
    rl.close();
  }
  return opts;
}

function ensureCloudflaredTunnel({ cloudflaredPath, tunnelName, domain, port, host, homeDir, dryRun, platform = process.platform }) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const cfDir = p.join(homeDir, '.cloudflared');
  const certPath = p.join(cfDir, 'cert.pem');
  const configPath = p.join(cfDir, `dev-bridge-${defaultPlatformSlug(platform)}.yml`);

  if (dryRun) {
    const fakeUuid = '<your-tunnel-uuid>';
    const credPath = p.join(cfDir, `${fakeUuid}.json`);
    return {
      tunnelId: fakeUuid,
      configPath,
      configYaml: buildCloudflaredConfigYaml({ tunnelId: fakeUuid, credentialsFile: credPath, domain, port, host }),
    };
  }

  if (!fs.existsSync(certPath)) {
    console.log('\n[cloudflared] No Cloudflare origin certificate found (~/.cloudflared/cert.pem).');
    console.log('[cloudflared] Launching browser login (`cloudflared tunnel login`)...');
    const loginRes = spawnSync(cloudflaredPath, ['tunnel', 'login'], { stdio: 'inherit' });
    if (loginRes.status !== 0 || !fs.existsSync(certPath)) {
      throw new Error('Cloudflare login was not completed. Run `cloudflared tunnel login` and re-run setup.');
    }
  }

  // Check if tunnel already exists
  let tunnelId = '';
  const listRes = spawnSync(cloudflaredPath, ['tunnel', 'list', '--output', 'json'], { encoding: 'utf8', windowsHide: true });
  if (listRes.status === 0 && listRes.stdout) {
    try {
      const list = JSON.parse(listRes.stdout);
      const found = Array.isArray(list) ? list.find((t) => t.name === tunnelName && !t.deleted_at) : null;
      if (found?.id) tunnelId = found.id;
    } catch {
      // ignore parse errors
    }
  }

  if (!tunnelId) {
    console.log(`[cloudflared] Creating Named Tunnel "${tunnelName}"...`);
    const createRes = spawnSync(cloudflaredPath, ['tunnel', 'create', tunnelName], { encoding: 'utf8', windowsHide: true });
    if (createRes.status !== 0) {
      throw new Error(`Failed to create Cloudflare tunnel "${tunnelName}": ${createRes.stderr || createRes.stdout}`);
    }
    const match = `${createRes.stdout}\n${createRes.stderr}`.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    if (!match) {
      throw new Error(`Created tunnel "${tunnelName}" but could not parse Tunnel UUID from output.`);
    }
    tunnelId = match[0];
  } else {
    console.log(`[cloudflared] Reusing existing Named Tunnel "${tunnelName}" (${tunnelId}).`);
  }

  console.log(`[cloudflared] Binding DNS route ${domain} -> ${tunnelName}...`);
  const routeRes = spawnSync(cloudflaredPath, ['tunnel', 'route', 'dns', '--overwrite-dns', tunnelName, domain], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (routeRes.status !== 0) {
    // Fallback without --overwrite-dns for older cloudflared versions
    const routeFallback = spawnSync(cloudflaredPath, ['tunnel', 'route', 'dns', tunnelName, domain], {
      encoding: 'utf8',
      windowsHide: true,
    });
    if (routeFallback.status !== 0 && !/already exists/i.test(`${routeFallback.stderr}${routeFallback.stdout}`)) {
      throw new Error(`Failed to route DNS for ${domain}: ${routeFallback.stderr || routeFallback.stdout}`);
    }
  }

  const credentialsFile = path.join(cfDir, `${tunnelId}.json`);
  const configYaml = buildCloudflaredConfigYaml({ tunnelId, credentialsFile, domain, port, host });
  writePrivateFile(configPath, configYaml);

  return { tunnelId, configPath, configYaml };
}

function runStatus(homeDir = os.homedir(), platform = process.platform) {
  const state = readState(homeDir);
  const port = state.port || 47892;
  const host = state.host || '127.0.0.1';
  const healthUrl = ['http', '://', host, ':', port, '/health'].join('');

  console.log('=== dev-bridge-mcp Remote Status ===');
  console.log(`Platform : ${platform}`);
  if (state.domain) console.log(`Domain   : ${state.domain} (tunnel: ${state.tunnel || '-'})`);
  if (state.clientId) console.log(`Client ID: ${state.clientId}`);

  if (platform === 'darwin') {
    const out = spawnSync('launchctl', ['list'], { encoding: 'utf8' }).stdout || '';
    const lines = out.split('\n').filter((l) => /dev-bridge/i.test(l));
    console.log('\nLaunchAgents:');
    console.log(lines.length ? lines.join('\n') : '  (none loaded)');
  } else if (platform === 'win32') {
    const startupDir = getWindowsStartupDir(homeDir);
    for (const task of [WIN_HTTP_TASK, WIN_CFD_TASK]) {
      const q = spawnSync('schtasks', ['/Query', '/TN', task, '/FO', 'LIST'], { encoding: 'utf8', windowsHide: true });
      const startupVbs = path.win32.join(startupDir, `${task}.vbs`);
      const statusLabel =
        q.status === 0
          ? 'installed (Scheduled Task)'
          : fs.existsSync(startupVbs)
            ? 'installed (Startup folder fallback)'
            : 'not installed';
      console.log(`\nTask ${task}: ${statusLabel}`);
    }
  } else {
    for (const unit of [LINUX_HTTP_UNIT, LINUX_CFD_UNIT]) {
      const q = spawnSync('systemctl', ['--user', 'is-active', unit], { encoding: 'utf8' });
      console.log(`systemd ${unit}: ${(q.stdout || q.stderr || 'inactive').trim()}`);
    }
  }

  return fetch(healthUrl)
    .then(async (r) => {
      const body = await r.text();
      console.log(`\nLocal /health (${r.status}): ${body}`);
    })
    .catch((err) => {
      console.log(`\nLocal /health unreachable: ${err.message}`);
    });
}

function runRestart(homeDir = os.homedir(), platform = process.platform) {
  if (platform === 'darwin') {
    const uid = typeof process.getuid === 'function' ? process.getuid() : '';
    for (const label of [MAC_HTTP_LABEL, MAC_CFD_LABEL]) {
      const plist = path.join(homeDir, 'Library', 'LaunchAgents', `${label}.plist`);
      if (!fs.existsSync(plist)) continue;
      spawnSync('launchctl', ['kickstart', '-k', `gui/${uid}/${label}`], { stdio: 'inherit' });
      console.log(`Restarted ${label}`);
    }
    return;
  }

  if (platform === 'win32') {
    const dataDir = path.join(homeDir, '.dev-bridge-mcp');
    stopWindowsProcessesByMarkers(['start-http.cmd', 'dev-bridge-http.mjs', 'start-cloudflared.cmd', 'dev-bridge-win.yml']);
    const startupDir = getWindowsStartupDir(homeDir);
    for (const [task, vbsName] of [
      [WIN_HTTP_TASK, 'start-http.vbs'],
      [WIN_CFD_TASK, 'start-cloudflared.vbs'],
    ]) {
      const q = spawnSync('schtasks', ['/Query', '/TN', task], { encoding: 'utf8', windowsHide: true });
      const vbs = path.join(dataDir, vbsName);
      const startupVbs = path.win32.join(startupDir, `${task}.vbs`);
      if (q.status === 0) {
        spawnSync('schtasks', ['/End', '/TN', task], { windowsHide: true });
        const runRes = spawnSync('schtasks', ['/Run', '/TN', task], { windowsHide: true });
        if (runRes.status !== 0 && fs.existsSync(vbs)) {
          spawnSync('wscript.exe', ['//B', vbs], { windowsHide: true });
        }
        console.log(`Restarted ${task}`);
      } else if (fs.existsSync(startupVbs) || fs.existsSync(vbs)) {
        spawnSync('wscript.exe', ['//B', fs.existsSync(vbs) ? vbs : startupVbs], { windowsHide: true });
        console.log(`Restarted ${task} (Startup folder fallback)`);
      }
    }
    return;
  }

  for (const unit of [LINUX_HTTP_UNIT, LINUX_CFD_UNIT]) {
    const unitPath = path.join(homeDir, '.config', 'systemd', 'user', unit);
    if (!fs.existsSync(unitPath)) continue;
    spawnSync('systemctl', ['--user', 'restart', unit], { stdio: 'inherit' });
    console.log(`Restarted ${unit}`);
  }
}

function runUninstall(homeDir = os.homedir(), platform = process.platform) {
  if (platform === 'darwin') {
    const uid = typeof process.getuid === 'function' ? process.getuid() : '';
    for (const label of [MAC_HTTP_LABEL, MAC_CFD_LABEL]) {
      const plist = path.join(homeDir, 'Library', 'LaunchAgents', `${label}.plist`);
      spawnSync('launchctl', ['bootout', `gui/${uid}/${label}`], { stdio: 'ignore' });
      if (fs.existsSync(plist)) {
        fs.unlinkSync(plist);
        console.log(`Removed ${plist}`);
      }
    }
    return;
  }

  if (platform === 'win32') {
    const dataDir = path.join(homeDir, '.dev-bridge-mcp');
    stopWindowsProcessesByMarkers(['start-http.cmd', 'dev-bridge-http.mjs', 'start-cloudflared.cmd', 'dev-bridge-win.yml']);
    const startupDir = getWindowsStartupDir(homeDir);
    for (const task of [WIN_HTTP_TASK, WIN_CFD_TASK]) {
      spawnSync('schtasks', ['/End', '/TN', task], { windowsHide: true });
      const del = spawnSync('schtasks', ['/Delete', '/F', '/TN', task], { windowsHide: true });
      if (del.status === 0) console.log(`Removed Scheduled Task ${task}`);
      const startupVbs = path.win32.join(startupDir, `${task}.vbs`);
      if (fs.existsSync(startupVbs)) {
        fs.unlinkSync(startupVbs);
        console.log(`Removed Startup fallback ${startupVbs}`);
      }
    }
    for (const f of ['start-http.cmd', 'start-http.vbs', 'start-cloudflared.cmd', 'start-cloudflared.vbs']) {
      const p = path.join(dataDir, f);
      if (fs.existsSync(p)) {
        fs.unlinkSync(p);
        console.log(`Removed ${p}`);
      }
    }
    return;
  }

  for (const unit of [LINUX_HTTP_UNIT, LINUX_CFD_UNIT]) {
    const unitPath = path.join(homeDir, '.config', 'systemd', 'user', unit);
    spawnSync('systemctl', ['--user', 'disable', '--now', unit], { stdio: 'ignore' });
    if (fs.existsSync(unitPath)) {
      fs.unlinkSync(unitPath);
      console.log(`Removed ${unitPath}`);
    }
  }
  spawnSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'ignore' });
}

export function printHelp() {
  console.log(`dev-bridge-mcp Remote Setup CLI (macOS / Windows / Linux)

Usage:
  npm run setup:remote -- [install|status|restart|uninstall] [options]
  dev-bridge-setup [install|status|restart|uninstall] [options]

Options:
  --roots <dir1,dir2>        Allowed workspace root directories (comma-separated)
  --port <num>               Local loopback HTTP port (default: 47892)
  --ssh-hosts <h1,h2>        Optional SSH host allowlist (comma-separated)
  --client-id <id>           OAuth 2.0 Client ID (default: dev-bridge-<os>)
  --client-secret <secret>   OAuth 2.0 Client Secret (auto-generated if omitted)
  --domain <hostname>        Optional Cloudflare custom domain (e.g. mcp.example.com)
  --tunnel <name>            Cloudflare Named Tunnel name (default: dev-bridge-<os>)
  --with-ego                 (macOS) Also install ego-host-bridge LaunchAgent
  --dry-run                  Preview generated service files without modifying the OS
  -y, --yes                  Non-interactive mode (accept defaults)
  -h, --help                 Show this help message
`);
}

export async function runRemoteSetup(argv = process.argv.slice(2), { platform = process.platform, homeDir = os.homedir() } = {}) {
  const opts = parseSetupArgs(argv, platform);
  if (opts.help) {
    printHelp();
    return { ok: true, action: 'help' };
  }

  if (opts.action === 'status') {
    await runStatus(homeDir, platform);
    return { ok: true, action: 'status' };
  }
  if (opts.action === 'restart') {
    runRestart(homeDir, platform);
    return { ok: true, action: 'restart' };
  }
  if (opts.action === 'uninstall') {
    runUninstall(homeDir, platform);
    return { ok: true, action: 'uninstall' };
  }

  if (!opts.clientSecret) {
    const existingSecret = extractExistingClientSecret(homeDir, platform);
    if (existingSecret) {
      opts.clientSecret = existingSecret;
      if (!opts.dryRun) {
        console.log('[setup] Reusing existing OAuth client_secret so active Gemini authorizations stay valid.');
      }
    }
  }
  await collectInteractiveOptions(opts);
  if (!opts.clientSecret) opts.clientSecret = generateClientSecret();

  const p = platform === 'win32' ? path.win32 : path.posix;
  const dataDir = p.join(homeDir, '.dev-bridge-mcp');
  const httpLogPath = p.join(dataDir, 'http-server.log');
  const cfdLogPath = p.join(dataDir, 'cloudflared.log');
  const nodePath = process.execPath;

  let cloudflaredPath = null;
  let cfResult = null;
  if (opts.domain) {
    const wingetLinksDir = process.env.LOCALAPPDATA
      ? path.win32.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', 'cloudflared.exe')
      : '';
    const homeWingetLink = path.win32.join(homeDir, 'AppData', 'Local', 'Microsoft', 'WinGet', 'Links', 'cloudflared.exe');
    cloudflaredPath = findBinary('cloudflared', [
      '/opt/homebrew/bin/cloudflared',
      '/usr/local/bin/cloudflared',
      wingetLinksDir,
      homeWingetLink,
      'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe',
      'C:\\Program Files\\cloudflared\\cloudflared.exe',
    ]);
    if (!cloudflaredPath && !opts.dryRun) {
      const hint =
        platform === 'darwin'
          ? 'brew install cloudflared'
          : platform === 'win32'
            ? 'winget install --id Cloudflare.cloudflared'
            : 'https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/';
      throw new Error(`cloudflared not found in PATH. Install it first: ${hint}`);
    }
    cfResult = ensureCloudflaredTunnel({
      cloudflaredPath: cloudflaredPath || 'cloudflared',
      tunnelName: opts.tunnel,
      domain: opts.domain,
      port: opts.port,
      host: opts.host,
      homeDir,
      dryRun: opts.dryRun,
      platform,
    });
  }

  const generated = [];

  if (platform === 'darwin') {
    const httpPlistPath = path.join(homeDir, 'Library', 'LaunchAgents', `${MAC_HTTP_LABEL}.plist`);
    const httpPlist = buildMacHttpPlist({
      nodePath,
      port: opts.port,
      host: opts.host,
      roots: opts.roots,
      sshHosts: opts.sshHosts,
      clientId: opts.clientId,
      clientSecret: opts.clientSecret,
      homeDir,
      logPath: httpLogPath,
    });
    generated.push({ path: httpPlistPath, content: httpPlist });

    let cfdPlistPath = '';
    if (cfResult) {
      cfdPlistPath = path.join(homeDir, 'Library', 'LaunchAgents', `${MAC_CFD_LABEL}.plist`);
      const cfdPlist = buildMacCloudflaredPlist({
        cloudflaredPath: cloudflaredPath || '/opt/homebrew/bin/cloudflared',
        configPath: cfResult.configPath,
        tunnelName: opts.tunnel,
        logPath: cfdLogPath,
      });
      generated.push({ path: cfdPlistPath, content: cfdPlist });
    }

    if (!opts.dryRun) {
      fs.mkdirSync(dataDir, { recursive: true });
      const uid = typeof process.getuid === 'function' ? process.getuid() : '';
      for (const item of generated) {
        writePrivateFile(item.path, item.content);
      }
      spawnSync('launchctl', ['bootout', `gui/${uid}/${MAC_HTTP_LABEL}`], { stdio: 'ignore' });
      const b1 = spawnSync('launchctl', ['bootstrap', `gui/${uid}`, httpPlistPath], { encoding: 'utf8' });
      if (b1.status !== 0) {
        spawnSync('launchctl', ['kickstart', '-k', `gui/${uid}/${MAC_HTTP_LABEL}`], { stdio: 'ignore' });
      }
      if (cfdPlistPath) {
        spawnSync('launchctl', ['bootout', `gui/${uid}/${MAC_CFD_LABEL}`], { stdio: 'ignore' });
        const b2 = spawnSync('launchctl', ['bootstrap', `gui/${uid}`, cfdPlistPath], { encoding: 'utf8' });
        if (b2.status !== 0) {
          spawnSync('launchctl', ['kickstart', '-k', `gui/${uid}/${MAC_CFD_LABEL}`], { stdio: 'ignore' });
        }
      }
      if (opts.withEgo && fs.existsSync(EGO_INSTALL_BIN_PATH)) {
        spawnSync(nodePath, [EGO_INSTALL_BIN_PATH], { stdio: 'inherit' });
      }
    }
  } else if (platform === 'win32') {
    const httpCmdPath = p.join(dataDir, 'start-http.cmd');
    const httpVbsPath = p.join(dataDir, 'start-http.vbs');
    const httpScripts = buildWindowsLaunchScripts({
      exePath: nodePath,
      args: buildHttpServerArgs({
        port: opts.port,
        host: opts.host,
        roots: opts.roots,
        sshHosts: opts.sshHosts,
        clientId: opts.clientId,
        clientSecret: opts.clientSecret,
      }),
      logPath: httpLogPath,
      cmdPath: httpCmdPath,
    });
    generated.push({ path: httpCmdPath, content: httpScripts.cmdContent });
    generated.push({ path: httpVbsPath, content: httpScripts.vbsContent });

    let cfdVbsPath = '';
    if (cfResult) {
      const cfdCmdPath = p.join(dataDir, 'start-cloudflared.cmd');
      cfdVbsPath = p.join(dataDir, 'start-cloudflared.vbs');
      const cfdScripts = buildWindowsLaunchScripts({
        exePath: cloudflaredPath || 'cloudflared.exe',
        args: ['tunnel', '--config', cfResult.configPath, '--protocol', 'quic', 'run', opts.tunnel],
        logPath: cfdLogPath,
        cmdPath: cfdCmdPath,
      });
      generated.push({ path: cfdCmdPath, content: cfdScripts.cmdContent });
      generated.push({ path: cfdVbsPath, content: cfdScripts.vbsContent });
    }

    if (!opts.dryRun) {
      fs.mkdirSync(dataDir, { recursive: true });
      for (const item of generated) {
        writePrivateFile(item.path, item.content);
      }
      const startupDir = getWindowsStartupDir(homeDir);
      const registerAndRun = (taskName, vbsPath) => {
        const tr = `wscript.exe //B "${vbsPath}"`;
        const startupVbs = path.win32.join(startupDir, `${taskName}.vbs`);
        const created = spawnSync('schtasks', ['/Create', '/F', '/SC', 'ONLOGON', '/RL', 'LIMITED', '/TN', taskName, '/TR', tr], {
          encoding: 'utf8',
          windowsHide: true,
        });
        if (created.status === 0) {
          if (fs.existsSync(startupVbs)) {
            try {
              fs.unlinkSync(startupVbs);
            } catch {
              // ignore
            }
          }
          spawnSync('schtasks', ['/Run', '/TN', taskName], { windowsHide: true });
          console.log(`[setup] Registered Scheduled Task "${taskName}" (runs on logon).`);
        } else {
          // Fallback for non-admin PowerShell: install into user's Startup folder so auto-start still survives reboots
          try {
            writePrivateFile(startupVbs, fs.readFileSync(vbsPath, 'utf8'));
            console.log(
              `[setup] Scheduled Task "${taskName}" unavailable in non-admin shell; installed Startup folder auto-start: ${startupVbs}`
            );
          } catch (err) {
            console.warn(
              `[setup] Warning: failed to register Scheduled Task and Startup fallback for "${taskName}": ${err instanceof Error ? err.message : String(err)}`
            );
          }
          execFileSync('wscript.exe', ['//B', vbsPath], { windowsHide: true });
        }
      };
      registerAndRun(WIN_HTTP_TASK, httpVbsPath);
      if (cfdVbsPath) registerAndRun(WIN_CFD_TASK, cfdVbsPath);
    }
  } else {
    const unitDir = path.join(homeDir, '.config', 'systemd', 'user');
    const httpUnitPath = path.join(unitDir, LINUX_HTTP_UNIT);
    const httpUnit = buildLinuxSystemdUnit({
      description: 'dev-bridge-mcp Streamable HTTP Remote MCP Server',
      exePath: nodePath,
      args: buildHttpServerArgs({
        port: opts.port,
        host: opts.host,
        roots: opts.roots,
        sshHosts: opts.sshHosts,
        clientId: opts.clientId,
        clientSecret: opts.clientSecret,
      }),
      homeDir,
      logPath: httpLogPath,
    });
    generated.push({ path: httpUnitPath, content: httpUnit });

    let cfdUnitPath = '';
    if (cfResult) {
      cfdUnitPath = path.join(unitDir, LINUX_CFD_UNIT);
      const cfdUnit = buildLinuxSystemdUnit({
        description: 'Cloudflare Named Tunnel for dev-bridge-mcp',
        exePath: cloudflaredPath || 'cloudflared',
        args: ['tunnel', '--config', cfResult.configPath, '--protocol', 'quic', 'run', opts.tunnel],
        homeDir,
        logPath: cfdLogPath,
      });
      generated.push({ path: cfdUnitPath, content: cfdUnit });
    }

    if (!opts.dryRun) {
      fs.mkdirSync(dataDir, { recursive: true });
      for (const item of generated) {
        writePrivateFile(item.path, item.content);
      }
      spawnSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'inherit' });
      spawnSync('systemctl', ['--user', 'enable', '--now', LINUX_HTTP_UNIT], { stdio: 'inherit' });
      if (cfdUnitPath) {
        spawnSync('systemctl', ['--user', 'enable', '--now', LINUX_CFD_UNIT], { stdio: 'inherit' });
      }
    }
  }

  if (opts.dryRun) {
    console.log('=== DRY RUN: Files that would be generated ===');
    if (cfResult) {
      console.log(`\n--- ${cfResult.configPath} ---\n${cfResult.configYaml}`);
    }
    for (const item of generated) {
      console.log(`\n--- ${item.path} ---\n${item.content}`);
    }
    return { ok: true, dryRun: true, generated, cfResult };
  }

  writeState(
    {
      platform,
      host: opts.host,
      port: opts.port,
      roots: opts.roots,
      sshHosts: opts.sshHosts,
      clientId: opts.clientId,
      domain: opts.domain || null,
      tunnel: opts.domain ? opts.tunnel : null,
      updatedAt: new Date().toISOString(),
    },
    homeDir
  );

  const serverUrl = opts.domain
    ? ['https', '://', opts.domain, '/mcp'].join('')
    : ['http', '://', opts.host, ':', opts.port, '/mcp'].join('');
  const healthUrl = opts.domain
    ? ['https', '://', opts.domain, '/health'].join('')
    : ['http', '://', opts.host, ':', opts.port, '/health'].join('');

  console.log('\n=== Setup Complete! Paste these into Gemini / Remote MCP Client ===');
  console.log(`Server URL    : ${serverUrl}`);
  console.log(`Client ID     : ${opts.clientId}`);
  console.log(`Client Secret : ${opts.clientSecret}`);
  console.log(`Health Check  : curl -s ${healthUrl}`);
  console.log('\nLifecycle commands:');
  console.log('  npm run setup:remote -- status');
  console.log('  npm run setup:remote -- restart');
  console.log('  npm run setup:remote -- uninstall');

  return { ok: true, serverUrl, clientId: opts.clientId, generated };
}
