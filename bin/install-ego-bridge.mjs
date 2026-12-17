#!/usr/bin/env node
import path from 'node:path';
import {
  PLIST_PATH,
  SERVICE_LABEL,
  STATE_DIR,
  ensureBridgeRunning,
} from '../src/ego-service.mjs';

const PORT = Number(process.env.DEV_BRIDGE_EGO_PORT || 47891);

const res = await ensureBridgeRunning({ port: PORT, forceRestart: true, allowPopup: false });
if (!res.ok) {
  console.error(`Failed to install/start ${SERVICE_LABEL}: ${res.tier1_error || res.error}`);
  process.exit(1);
}

console.log(`Installed and started ${SERVICE_LABEL} on port ${res.port} (pid=${res.pid}, action=${res.action}).`);
console.log(`Plist: ${PLIST_PATH}`);
console.log(`Logs:  ${path.join(STATE_DIR, 'ego-bridge.err.log')}`);
