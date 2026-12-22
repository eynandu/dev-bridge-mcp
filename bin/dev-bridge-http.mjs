#!/usr/bin/env node
import { startHttpServer } from '../src/http-server.mjs';

startHttpServer(process.argv.slice(2), process.env)
  .then((info) => {
    process.on('SIGINT', () => {
      info.shutdown();
      process.exit(0);
    });
    process.on('SIGTERM', () => {
      info.shutdown();
      process.exit(0);
    });
  })
  .catch((err) => {
    process.stderr.write(`[dev-bridge-http] fatal: ${err?.stack || err}\n`);
    process.exit(1);
  });
