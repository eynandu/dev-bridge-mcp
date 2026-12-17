#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BRIDGE_SCRIPT = path.resolve(__dirname, 'ego-host-bridge.mjs');
const LABEL = 'com.wuji.dev-bridge-ego';
const LAUNCH_AGENTS_DIR = path.join(os.homedir(), 'Library', 'LaunchAgents');
const PLIST_PATH = path.join(LAUNCH_AGENTS_DIR, `${LABEL}.plist`);
const LOG_DIR = path.join(os.homedir(), '.dev-bridge-mcp');
const PORT = Number(process.env.DEV_BRIDGE_EGO_PORT || 47891);

fs.mkdirSync(LAUNCH_AGENTS_DIR, { recursive: true });
fs.mkdirSync(LOG_DIR, { recursive: true });

const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${process.execPath}</string>
    <string>${BRIDGE_SCRIPT}</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>DEV_BRIDGE_EGO_PORT</key>
    <string>${PORT}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${path.join(LOG_DIR, 'ego-bridge.log')}</string>
  <key>StandardErrorPath</key>
  <string>${path.join(LOG_DIR, 'ego-bridge.err.log')}</string>
</dict>
</plist>
`;

fs.writeFileSync(PLIST_PATH, plist, 'utf8');

const uid = process.getuid();
try {
  execFileSync('launchctl', ['bootout', `gui/${uid}/${LABEL}`], { stdio: 'ignore' });
} catch {
  // not loaded yet
}

execFileSync('launchctl', ['bootstrap', `gui/${uid}`, PLIST_PATH], { stdio: 'inherit' });
console.log(`Installed and started ${LABEL} on port ${PORT}.`);
console.log(`Plist: ${PLIST_PATH}`);
console.log(`Logs:  ${path.join(LOG_DIR, 'ego-bridge.err.log')}`);
