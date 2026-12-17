import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { assertWorkspaceAllowed, redactSecrets } from '../config.mjs';
import { resolveSecretRef } from '../proc.mjs';

async function buildServiceRequest({ service, url, headers = {} }, config) {
  const finalHeaders = { ...headers };
  const secretsToRedact = [];
  let targetUrl = String(url || '').trim();

  if (service) {
    const svc = config.services[service];
    if (!svc) {
      throw new Error(`Unknown service "${service}". Configure it under "services" in ${config.configPath}.`);
    }
    if (svc.baseUrl && !/^https?:\/\//i.test(targetUrl)) {
      const base = svc.baseUrl.replace(/\/+$/, '');
      const rel = targetUrl.startsWith('/') ? targetUrl : `/${targetUrl}`;
      targetUrl = `${base}${rel}`;
    }
    if (svc.defaultHeaders && typeof svc.defaultHeaders === 'object') {
      Object.assign(finalHeaders, svc.defaultHeaders, headers);
    }
    if (svc.auth?.valueFrom) {
      const secret = await resolveSecretRef(svc.auth.valueFrom, config.extraPath);
      secretsToRedact.push(secret);
      const prefix = svc.auth.prefix ?? (svc.auth.type === 'bearer' ? 'Bearer ' : '');
      const headerName = svc.auth.header || 'Authorization';
      finalHeaders[headerName] = `${prefix}${secret}`;
    }
  }

  if (!/^https?:\/\//i.test(targetUrl)) {
    throw new Error(`Invalid URL: "${targetUrl}". Provide a full http(s) URL or a registered service.`);
  }

  return { targetUrl, finalHeaders, secretsToRedact };
}

export function createHttpModule(config) {
  const tools = [
    {
      name: 'http_list_services',
      description: 'List external/internal HTTP services registered in dev-bridge-mcp config (shows baseUrl and auth type only, never secret values).',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'http_request',
      description: 'Send an HTTP request to an external system, internal API, or local service. Supports named service aliases with automatic env/Keychain auth injection and secret redaction.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          service: { type: 'string', description: 'Optional registered service alias from config.json.' },
          url: { type: 'string', description: 'Full URL, or relative path when service is provided (e.g. "/api/v1/repos").' },
          method: { type: 'string', enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'], description: 'HTTP method, default "GET".' },
          headers: { type: 'object', additionalProperties: { type: 'string' }, description: 'Optional request headers.' },
          body: { description: 'Optional JSON object or raw string request body.' },
          timeout_ms: { type: 'number', description: 'Timeout in ms, default 30000.' },
          max_body_chars: { type: 'number', description: 'Max response body characters to return, default 40000.' },
        },
        required: ['url'],
      },
    },
    {
      name: 'http_download',
      description: 'Download a file/artifact from an HTTP(S) URL (with optional named service auth) into an allowed workspace path using atomic write and optional SHA-256 verification.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          service: { type: 'string', description: 'Optional registered service alias from config.json.' },
          url: { type: 'string', description: 'Full URL or relative path when service is provided.' },
          output_path: { type: 'string', description: 'Destination file path inside allowed roots.' },
          headers: { type: 'object', additionalProperties: { type: 'string' }, description: 'Optional request headers.' },
          expected_sha256: { type: 'string', description: 'Optional expected SHA-256 hex digest for integrity verification.' },
          timeout_ms: { type: 'number', description: 'Timeout in ms, default 180000.' },
        },
        required: ['url', 'output_path'],
      },
    },
  ];

  const handlers = {
    async http_list_services() {
      const items = Object.entries(config.services).map(([name, svc]) => ({
        name,
        baseUrl: svc?.baseUrl || null,
        authType: svc?.auth?.type || 'none',
        authSource: svc?.auth?.valueFrom ? svc.auth.valueFrom.split(':')[0] : null,
      }));
      return { ok: true, services: items };
    },

    async http_request({
      service,
      url,
      method = 'GET',
      headers = {},
      body,
      timeout_ms = 30_000,
      max_body_chars = 40_000,
    }) {
      const { targetUrl, finalHeaders, secretsToRedact } = await buildServiceRequest({ service, url, headers }, config);

      let payload;
      if (body !== undefined && body !== null && method !== 'GET' && method !== 'HEAD') {
        if (typeof body === 'string') {
          payload = body;
        } else {
          payload = JSON.stringify(body);
          if (!Object.keys(finalHeaders).some((k) => k.toLowerCase() === 'content-type')) {
            finalHeaders['Content-Type'] = 'application/json';
          }
        }
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeout_ms);
      const start = Date.now();
      try {
        const res = await fetch(targetUrl, {
          method,
          headers: finalHeaders,
          body: payload,
          signal: controller.signal,
        });
        const rawText = await res.text();
        const truncated = rawText.length > max_body_chars ? `${rawText.slice(0, max_body_chars)}\n[...truncated...]` : rawText;
        const safeBody = redactSecrets(truncated, secretsToRedact);
        let parsedJson = null;
        try {
          if (res.headers.get('content-type')?.includes('application/json') && rawText.length <= max_body_chars) {
            parsedJson = JSON.parse(safeBody);
          }
        } catch {
          // keep text body
        }

        return {
          ok: res.ok,
          status: res.status,
          statusText: res.statusText,
          elapsedMs: Date.now() - start,
          contentType: res.headers.get('content-type') || null,
          json: parsedJson,
          body: parsedJson === null ? safeBody : undefined,
        };
      } catch (err) {
        return {
          ok: false,
          elapsedMs: Date.now() - start,
          error: redactSecrets(err instanceof Error ? err.message : String(err), secretsToRedact),
        };
      } finally {
        clearTimeout(timer);
      }
    },

    async http_download({ service, url, output_path, headers = {}, expected_sha256, timeout_ms = 180_000 }) {
      const dest = assertWorkspaceAllowed(output_path, config);
      const { targetUrl, finalHeaders, secretsToRedact } = await buildServiceRequest({ service, url, headers }, config);

      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const tmpPath = path.join(path.dirname(dest), `.${path.basename(dest)}.tmp_${process.pid}_${Date.now()}`);

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeout_ms);
      const start = Date.now();
      try {
        const res = await fetch(targetUrl, { headers: finalHeaders, signal: controller.signal });
        if (!res.ok) {
          return { ok: false, status: res.status, statusText: res.statusText, elapsedMs: Date.now() - start };
        }
        const buf = Buffer.from(await res.arrayBuffer());
        const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
        if (expected_sha256 && sha256.toLowerCase() !== String(expected_sha256).trim().toLowerCase()) {
          return { ok: false, error: `SHA-256 mismatch: expected ${expected_sha256}, got ${sha256}` };
        }
        fs.writeFileSync(tmpPath, buf);
        fs.renameSync(tmpPath, dest);
        return {
          ok: true,
          output_path: dest,
          bytes: buf.length,
          sha256,
          elapsedMs: Date.now() - start,
        };
      } catch (err) {
        try {
          if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
        } catch {
          // ignore
        }
        return {
          ok: false,
          elapsedMs: Date.now() - start,
          error: redactSecrets(err instanceof Error ? err.message : String(err), secretsToRedact),
        };
      } finally {
        clearTimeout(timer);
      }
    },
  };

  return { tools, handlers };
}
