import readline from 'node:readline';
import { parseConfig, reloadConfigIfChanged, writeAudit } from './config.mjs';
import { log } from './proc.mjs';
import { createCdpModule } from './tools/cdp.mjs';
import { createDbModule } from './tools/db.mjs';
import { createDockerModule } from './tools/docker.mjs';
import { createEgoModule } from './tools/ego.mjs';
import { createGitModule } from './tools/git.mjs';
import { createHttpModule } from './tools/http.mjs';
import { createPlannerModule } from './tools/planner.mjs';
import { createProcessModule } from './tools/process.mjs';
import { createRunnerModule } from './tools/runner.mjs';
import { createSkillsModule } from './tools/skills.mjs';
import { createSshModule } from './tools/ssh.mjs';

const SERVER_NAME = 'dev-bridge-mcp';
const SERVER_VERSION = '1.9.0';

function sendJson(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

export function startServer(argv = process.argv.slice(2), env = process.env) {
  const config = parseConfig(argv, env);
  const cleanups = [];

  const moduleFactories = {
    git: createGitModule,
    runner: createRunnerModule,
    process: createProcessModule,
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

  process.on('SIGINT', () => {
    shutdown();
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    shutdown();
    process.exit(0);
  });
  process.on('exit', shutdown);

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
            serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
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

  rl.on('close', shutdown);

  log(
    `Server ready (v${SERVER_VERSION}, modules=[${config.enabledModules.join(',')}], tools=${tools.length}, roots=${config.allowedRoots.length})`
  );
}
