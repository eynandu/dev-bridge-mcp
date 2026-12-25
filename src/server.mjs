import readline from 'node:readline';
import { parseConfig, reloadConfigIfChanged, writeAudit } from './config.mjs';
import { log } from './proc.mjs';
import { createCdpModule } from './tools/cdp.mjs';
import { createDbModule } from './tools/db.mjs';
import { createDockerModule } from './tools/docker.mjs';
import { createEgoModule } from './tools/ego.mjs';
import { createGitModule } from './tools/git.mjs';
import { createHttpModule } from './tools/http.mjs';
import { createJobsModule } from './tools/jobs.mjs';
import { createPlannerModule } from './tools/planner.mjs';
import { createProcessModule } from './tools/process.mjs';
import { createRunnerModule } from './tools/runner.mjs';
import { createSkillsModule } from './tools/skills.mjs';
import { createSshModule } from './tools/ssh.mjs';

export const SERVER_NAME = 'dev-bridge-mcp';
export const SERVER_TITLE = 'Dev-Bridge-MCP';
export const SERVER_VERSION = '1.13.1';

let stdioGuardsInstalled = false;

function installStdioGuards() {
  if (stdioGuardsInstalled) return;
  stdioGuardsInstalled = true;

  // Never allow accidental console.log/info/warn/debug calls to pollute the JSON-RPC stdout frame
  const redirectToStderr = (...args) => {
    const text = args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
    process.stderr.write(`[dev-bridge-mcp:console] ${text}\n`);
  };
  console.log = redirectToStderr;
  console.info = redirectToStderr;
  console.warn = redirectToStderr;
  console.debug = redirectToStderr;

  // Prevent EPIPE on stdout from crashing the server process
  process.stdout.on('error', (err) => {
    if (err?.code === 'EPIPE') return;
    log(`stdout error: ${err?.message || err}`);
  });

  // Keep MCP alive on stray async rejections or uncaught errors instead of dropping the host connection
  process.on('unhandledRejection', (reason) => {
    const msg = reason instanceof Error ? reason.stack || reason.message : String(reason);
    log(`unhandledRejection (caught, keeping server alive): ${msg}`);
  });

  process.on('uncaughtException', (err) => {
    const msg = err instanceof Error ? err.stack || err.message : String(err);
    log(`uncaughtException (caught, keeping server alive): ${msg}`);
  });
}

function sendJson(obj) {
  try {
    process.stdout.write(`${JSON.stringify(obj)}\n`);
  } catch (err) {
    if (err?.code !== 'EPIPE') {
      log(`Failed to write JSON-RPC response: ${err?.message || err}`);
    }
  }
}

export function createToolRegistry(config) {
  const cleanups = [];

  const moduleFactories = {
    git: createGitModule,
    runner: createRunnerModule,
    process: createProcessModule,
    jobs: createJobsModule,
    ssh: createSshModule,
    http: createHttpModule,
    db: createDbModule,
    docker: createDockerModule,
    planner: createPlannerModule,
    skills: createSkillsModule,
    ego: createEgoModule,
    cdp: createCdpModule,
  };

  const tools = [];
  const handlers = {};

  for (const modName of config.enabledModules) {
    const factory = moduleFactories[modName];
    if (!factory) continue;
    const mod = factory(config);
    tools.push(...mod.tools);
    Object.assign(handlers, mod.handlers);
    if (typeof mod.cleanup === 'function') cleanups.push(mod.cleanup);
  }

  function shutdown() {
    for (const fn of cleanups) {
      try {
        fn();
      } catch {
        // ignore
      }
    }
  }

  return { tools, handlers, shutdown };
}

export function startServer(argv = process.argv.slice(2), env = process.env) {
  installStdioGuards();
  const config = parseConfig(argv, env);
  const { tools, handlers, shutdown } = createToolRegistry(config);

  let exiting = false;
  function exitCleanly(reason) {
    if (exiting) return;
    exiting = true;
    if (reason) log(reason);
    shutdown();
    process.exit(0);
  }

  process.on('SIGINT', () => exitCleanly('SIGINT received; shutting down'));
  process.on('SIGTERM', () => exitCleanly('SIGTERM received; shutting down'));
  process.on('SIGHUP', () => exitCleanly('SIGHUP received; shutting down'));
  process.on('exit', shutdown);
  process.stdout.on('error', (err) => {
    if (err?.code === 'EPIPE') exitCleanly('stdout EPIPE (host closed pipe); exiting');
  });
  process.stdin.on('end', () => exitCleanly('stdin ended; exiting'));
  process.stdin.on('error', () => exitCleanly('stdin error; exiting'));

  async function handleRequest(msg) {
    const { id, method, params } = msg;
    if (id === undefined || id === null) return;

    try {
      if (method === 'initialize') {
        sendJson({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: params?.protocolVersion || '2024-11-05',
            capabilities: { tools: {} },
            serverInfo: { name: SERVER_NAME, title: SERVER_TITLE, version: SERVER_VERSION },
          },
        });
        return;
      }

      if (method === 'ping') {
        sendJson({ jsonrpc: '2.0', id, result: {} });
        return;
      }

      if (method === 'tools/list') {
        sendJson({ jsonrpc: '2.0', id, result: { tools } });
        return;
      }

      if (method === 'tools/call') {
        reloadConfigIfChanged(config);
        const toolName = params?.name;
        const toolArgs = params?.arguments || {};
        const handler = handlers[toolName];
        if (!handler) {
          sendJson({
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: `Unknown tool: ${toolName}` },
          });
          return;
        }

        const start = Date.now();
        let result;
        try {
          result = await handler(toolArgs);
        } catch (err) {
          result = { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
        writeAudit(config, {
          tool: toolName,
          cwd: toolArgs.cwd || toolArgs.repo_path || toolArgs.target_dir || toolArgs.sqlite_path || undefined,
          ok: Boolean(result?.ok),
          elapsedMs: Date.now() - start,
        });

        sendJson({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
            isError: !result.ok,
          },
        });
        return;
      }

      sendJson({
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      });
    } catch (err) {
      sendJson({
        jsonrpc: '2.0',
        id,
        error: {
          code: -32603,
          message: err instanceof Error ? err.message : String(err),
        },
      });
    }
  }

  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      void handleRequest(JSON.parse(trimmed));
    } catch (err) {
      log(`Invalid JSON input: ${err.message}`);
    }
  });

  rl.on('close', () => {
    exitCleanly('stdin closed by host client; shutting down cleanly');
  });

  log(
    `Server ready (v${SERVER_VERSION}, modules=[${config.enabledModules.join(',')}], tools=${tools.length}, roots=${config.allowedRoots.length})`
  );
}
