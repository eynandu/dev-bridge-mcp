#!/usr/bin/env node
import { runRemoteSetup } from '../src/remote-setup.mjs';

runRemoteSetup(process.argv.slice(2)).catch((err) => {
  process.stderr.write(`[dev-bridge-setup] Error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
