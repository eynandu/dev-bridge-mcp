import { assertWorkspaceAllowed } from '../config.mjs';
import { runProcess } from '../proc.mjs';

export function createDockerModule(config) {
  const tools = [
    {
      name: 'docker_ps',
      description: 'List local Docker containers with names, images, status, and port mappings.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          all: { type: 'boolean', description: 'Include stopped containers (-a). Default false.' },
        },
      },
    },
    {
      name: 'docker_logs',
      description: 'Fetch recent logs from a local Docker container (secret-redacted).',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          container: { type: 'string', description: 'Container name or ID.' },
          tail: { type: 'number', description: 'Number of lines from the end. Default 100.' },
          since: { type: 'string', description: 'Optional time filter (e.g. "10m", "1h").' },
        },
        required: ['container'],
      },
    },
    {
      name: 'docker_compose',
      description: 'Run safe Docker Compose lifecycle commands (up -d, down, restart, ps, build, pull) in an allowed project directory.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          cwd: { type: 'string', description: 'Project directory containing docker-compose.yml / compose.yaml.' },
          action: {
            type: 'string',
            enum: ['up', 'down', 'restart', 'ps', 'build', 'pull'],
            description: 'Compose action to run ("up" automatically passes -d).',
          },
          services: { type: 'array', items: { type: 'string' }, description: 'Optional specific service names.' },
          file: { type: 'string', description: 'Optional compose file path (-f).' },
          timeout_ms: { type: 'number', description: 'Timeout in ms, default 300000.' },
        },
        required: ['cwd', 'action'],
      },
    },
  ];

  const handlers = {
    async docker_ps({ all = false } = {}) {
      const args = ['ps', '--format', '{{.ID}}\t{{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}'];
      if (all) args.splice(1, 0, '-a');
      const res = await runProcess('docker', args, { timeoutMs: 15_000, extraPath: config.extraPath });
      if (res.code !== 0) return { ok: false, error: res.stderr.trim() || 'docker ps failed' };
      const containers = res.stdout
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => {
          const [id, name, image, status, ports] = line.split('\t');
          return { id, name, image, status, ports: ports || '' };
        });
      return { ok: true, count: containers.length, containers };
    },

    async docker_logs({ container, tail = 100, since }) {
      const args = ['logs', '--tail', String(Number(tail) || 100)];
      if (since) args.push('--since', String(since));
      args.push(String(container).trim());
      const res = await runProcess('docker', args, { timeoutMs: 20_000, extraPath: config.extraPath });
      return {
        ok: res.code === 0,
        container,
        stdout: res.stdout,
        stderr: res.stderr,
      };
    },

    async docker_compose({ cwd, action, services = [], file, timeout_ms = 300_000 }) {
      const workdir = assertWorkspaceAllowed(cwd, config);
      const args = ['compose'];
      if (file) args.push('-f', String(file));
      if (action === 'up') {
        args.push('up', '-d');
      } else {
        args.push(action);
      }
      if (Array.isArray(services) && services.length > 0) {
        args.push(...services.map(String));
      }
      const res = await runProcess('docker', args, {
        cwd: workdir,
        timeoutMs: timeout_ms,
        extraPath: config.extraPath,
      });
      return {
        ok: res.code === 0,
        command: ['docker', ...args].join(' '),
        code: res.code,
        elapsedMs: res.elapsedMs,
        timedOut: res.timedOut,
        stdout: res.stdout.trim(),
        stderr: res.stderr.trim(),
      };
    },
  };

  return { tools, handlers };
}
