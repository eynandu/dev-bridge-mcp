import fs from 'node:fs';
import { assertWorkspaceAllowed } from '../config.mjs';
import { resolveSecretRef, runProcess } from '../proc.mjs';

const WRITE_SQL_PATTERN = /\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|CREATE|REPLACE|ATTACH|DETACH|VACUUM|GRANT|REVOKE)\b/i;

function assertReadOnlySql(sql, allowWrite = false) {
  const trimmed = String(sql || '').trim();
  if (!trimmed) throw new Error('SQL query cannot be empty.');
  if (allowWrite) return trimmed;
  // Strip single-line and block comments before checking
  const stripped = trimmed
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .trim();
  if (WRITE_SQL_PATTERN.test(stripped)) {
    throw new Error(
      'Safety guardrail: write/DDL SQL statements are blocked in read-only mode. Only SELECT / PRAGMA / EXPLAIN / SHOW / DESCRIBE / WITH queries are allowed.'
    );
  }
  return trimmed;
}

async function resolveDbTarget({ sqlite_path, database }, config) {
  if (sqlite_path) {
    const file = assertWorkspaceAllowed(sqlite_path, config);
    if (!fs.existsSync(file)) throw new Error(`SQLite database file not found: ${file}`);
    return { type: 'sqlite', path: file, readOnly: true, secrets: [] };
  }
  if (database) {
    const entry = config.databases?.[database];
    if (!entry) {
      throw new Error(`Unknown database alias "${database}". Configure it under "databases" in ${config.configPath}.`);
    }
    if (entry.type === 'sqlite') {
      const file = assertWorkspaceAllowed(entry.path, config);
      return { type: 'sqlite', path: file, readOnly: entry.readOnly !== false, secrets: [] };
    }
    const url = entry.urlFrom ? await resolveSecretRef(entry.urlFrom, config.extraPath) : entry.url;
    if (!url) throw new Error(`Database "${database}" is missing url or urlFrom.`);
    return {
      type: entry.type || 'postgres',
      url,
      readOnly: entry.readOnly !== false,
      secrets: [url],
    };
  }
  throw new Error('Provide either "sqlite_path" (for local SQLite files) or "database" (registered alias in config.json).');
}

export function createDbModule(config) {
  const tools = [
    {
      name: 'db_schema',
      description: 'Inspect database tables and schema for a local SQLite file or a configured Postgres/MySQL database alias.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          sqlite_path: { type: 'string', description: 'Path to a local SQLite database file inside allowed roots.' },
          database: { type: 'string', description: 'Registered database alias from config.json.' },
          table: { type: 'string', description: 'Optional specific table name to inspect.' },
        },
      },
    },
    {
      name: 'db_query',
      description: 'Run a read-only SQL query (SELECT / PRAGMA / EXPLAIN / SHOW / DESCRIBE) against a local SQLite file or configured Postgres/MySQL database.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          sqlite_path: { type: 'string', description: 'Path to a local SQLite database file inside allowed roots.' },
          database: { type: 'string', description: 'Registered database alias from config.json.' },
          sql: { type: 'string', description: 'Read-only SQL statement to execute.' },
          timeout_ms: { type: 'number', description: 'Timeout in ms, default 30000.' },
        },
        required: ['sql'],
      },
    },
  ];

  const handlers = {
    async db_schema({ sqlite_path, database, table }) {
      const target = await resolveDbTarget({ sqlite_path, database }, config);
      if (target.type === 'sqlite') {
        const sql = table
          ? `SELECT type, name, sql FROM sqlite_master WHERE name = '${String(table).replace(/'/g, "''")}' ORDER BY type, name;`
          : `SELECT type, name, sql FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY type, name;`;
        const res = await runProcess('sqlite3', ['-readonly', '-json', target.path, sql], {
          timeoutMs: 15_000,
          extraPath: config.extraPath,
        });
        if (res.code !== 0) return { ok: false, error: res.stderr.trim() || 'sqlite3 failed' };
        const rows = res.stdout.trim() ? JSON.parse(res.stdout) : [];
        return { ok: true, type: 'sqlite', path: target.path, objects: rows };
      }

      if (target.type === 'postgres') {
        const cmd = table ? `\\d+ ${String(table).replace(/[^a-zA-Z0-9_."]/g, '')}` : '\\dt+';
        const res = await runProcess('psql', [target.url, '-c', cmd], {
          timeoutMs: 15_000,
          extraPath: config.extraPath,
          secrets: target.secrets,
        });
        return { ok: res.code === 0, type: 'postgres', output: res.stdout.trim(), stderr: res.stderr.trim() };
      }

      return { ok: false, error: `Unsupported database type: ${target.type}` };
    },

    async db_query({ sqlite_path, database, sql, timeout_ms = 30_000 }) {
      const target = await resolveDbTarget({ sqlite_path, database }, config);
      const safeSql = assertReadOnlySql(sql, !target.readOnly);

      if (target.type === 'sqlite') {
        const args = target.readOnly
          ? ['-readonly', '-json', target.path, safeSql]
          : ['-json', target.path, safeSql];
        const res = await runProcess('sqlite3', args, {
          timeoutMs: timeout_ms,
          extraPath: config.extraPath,
        });
        if (res.code !== 0) {
          return { ok: false, code: res.code, error: res.stderr.trim() || 'sqlite3 query failed' };
        }
        let rows = [];
        try {
          rows = res.stdout.trim() ? JSON.parse(res.stdout) : [];
        } catch {
          return { ok: true, raw: res.stdout.trim(), elapsedMs: res.elapsedMs };
        }
        return { ok: true, row_count: rows.length, rows: rows.slice(0, 200), truncated: rows.length > 200, elapsedMs: res.elapsedMs };
      }

      if (target.type === 'postgres') {
        const res = await runProcess('psql', [target.url, '-v', 'ON_ERROR_STOP=1', '-c', safeSql], {
          timeoutMs: timeout_ms,
          extraPath: config.extraPath,
          secrets: target.secrets,
        });
        return {
          ok: res.code === 0,
          code: res.code,
          elapsedMs: res.elapsedMs,
          output: res.stdout.trim(),
          stderr: res.stderr.trim(),
        };
      }

      return { ok: false, error: `Unsupported database type: ${target.type}` };
    },
  };

  return { tools, handlers };
}
