import crypto from 'node:crypto';
import http from 'node:http';
import { parseConfig, reloadConfigIfChanged, writeAudit } from './config.mjs';
import { log } from './proc.mjs';
import { createToolRegistry, SERVER_NAME, SERVER_TITLE, SERVER_VERSION } from './server.mjs';

function timingSafeStrEqual(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function parseHttpArgs(argv = [], env = process.env) {
  let host = env.DEV_BRIDGE_HTTP_HOST || '127.0.0.1';
  let port = Number(env.DEV_BRIDGE_HTTP_PORT || 47892);
  let authToken = env.DEV_BRIDGE_HTTP_TOKEN || '';
  let clientId = env.DEV_BRIDGE_OAUTH_CLIENT_ID || '';
  let clientSecret = env.DEV_BRIDGE_OAUTH_CLIENT_SECRET || '';
  let noAuth = env.DEV_BRIDGE_HTTP_NO_AUTH === '1';

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--host') host = argv[++i];
    else if (a.startsWith('--host=')) host = a.slice('--host='.length);
    else if (a === '--port') port = Number(argv[++i]);
    else if (a.startsWith('--port=')) port = Number(a.slice('--port='.length));
    else if (a === '--auth-token') authToken = argv[++i];
    else if (a.startsWith('--auth-token=')) authToken = a.slice('--auth-token='.length);
    else if (a === '--client-id') clientId = argv[++i];
    else if (a.startsWith('--client-id=')) clientId = a.slice('--client-id='.length);
    else if (a === '--client-secret') clientSecret = argv[++i];
    else if (a.startsWith('--client-secret=')) clientSecret = a.slice('--client-secret='.length);
    else if (a === '--no-auth') noAuth = true;
  }

  // Secure default: if no auth mechanism specified and --no-auth not set, generate an ephemeral secret token
  if (!noAuth && !authToken && !(clientId && clientSecret)) {
    authToken = crypto.randomBytes(20).toString('hex');
  }

  return { host, port, authToken, clientId, clientSecret, noAuth };
}

function getBaseUrl(req) {
  const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '127.0.0.1').split(',')[0].trim();
  return `${proto}://${host}`;
}

function readBody(req, maxBytes = 4 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > maxBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, Mcp-Session-Id, MCP-Protocol-Version',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    ...extraHeaders,
  });
  res.end(body);
}

const OAUTH_ACCESS_TTL_SEC = 86400 * 30;
const OAUTH_REFRESH_TTL_SEC = 86400 * 180;

function signStatelessToken(payloadObj, secret) {
  const payload = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return `dbm1.${payload}.${sig}`;
}

function verifyStatelessToken(token, secret, expectedClientId, expectedType = 'access') {
  if (!token || !secret || typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'dbm1') return false;
  const [, payload, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  if (!timingSafeStrEqual(sig, expectedSig)) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data || typeof data !== 'object') return false;
    if (expectedType && data.typ !== expectedType) return false;
    if (expectedClientId && !timingSafeStrEqual(data.cid, expectedClientId)) return false;
    if (typeof data.exp !== 'number' || data.exp <= Math.floor(Date.now() / 1000)) return false;
    return true;
  } catch {
    return false;
  }
}

export async function startHttpServer(argv = process.argv.slice(2), env = process.env) {
  const config = parseConfig(argv, env);
  const httpOpts = parseHttpArgs(argv, env);
  const registry = createToolRegistry(config);

  const sessions = new Map();
  const oauthCodes = new Map();
  const issuedTokens = new Set();

  function isAuthorized(req, urlObj) {
    if (httpOpts.noAuth) return true;

    const authHeader = String(req.headers.authorization || '');
    const bearer = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';

    if (bearer && issuedTokens.has(bearer)) return true;
    if (
      bearer &&
      httpOpts.clientId &&
      httpOpts.clientSecret &&
      verifyStatelessToken(bearer, httpOpts.clientSecret, httpOpts.clientId, 'access')
    ) {
      return true;
    }
    if (httpOpts.authToken) {
      if (bearer && timingSafeStrEqual(bearer, httpOpts.authToken)) return true;
      const queryTok = urlObj.searchParams.get('token') || '';
      if (queryTok && timingSafeStrEqual(queryTok, httpOpts.authToken)) return true;
      if (urlObj.pathname === `/mcp/${httpOpts.authToken}` || urlObj.pathname === `/${httpOpts.authToken}`) {
        return true;
      }
    }
    return false;
  }

  async function processJsonRpc(msg) {
    if (!msg || typeof msg !== 'object') {
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
    }
    const { id, method, params } = msg;
    // Notifications have no id
    if (id === undefined || id === null) {
      return null;
    }

    try {
      if (method === 'initialize') {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: params?.protocolVersion || '2025-03-26',
            capabilities: { tools: {} },
            serverInfo: { name: SERVER_NAME, title: SERVER_TITLE, version: SERVER_VERSION },
          },
        };
      }

      if (method === 'ping') {
        return { jsonrpc: '2.0', id, result: {} };
      }

      if (method === 'tools/list') {
        return { jsonrpc: '2.0', id, result: { tools: registry.tools } };
      }

      if (method === 'tools/call') {
        reloadConfigIfChanged(config);
        const toolName = params?.name;
        const toolArgs = params?.arguments || {};
        const handler = registry.handlers[toolName];
        if (!handler) {
          return { jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown tool: ${toolName}` } };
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
          transport: 'streamable-http',
          cwd: toolArgs.cwd || toolArgs.repo_path || toolArgs.target_dir || toolArgs.sqlite_path || undefined,
          ok: Boolean(result?.ok),
          elapsedMs: Date.now() - start,
        });
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
            isError: !result.ok,
          },
        };
      }

      return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
      };
    }
  }

  const server = http.createServer(async (req, res) => {
    const baseUrl = getBaseUrl(req);
    const urlObj = new URL(req.url || '/', baseUrl);
    const pathname = urlObj.pathname;

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, Mcp-Session-Id, MCP-Protocol-Version',
        'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
      });
      res.end();
      return;
    }

    // OAuth 2.0 Discovery metadata (for Gemini App Remote MCP Client ID / Client secret)
    if (req.method === 'GET' && (pathname === '/.well-known/oauth-protected-resource' || pathname === '/.well-known/oauth-protected-resource/mcp')) {
      sendJson(res, 200, {
        resource: `${baseUrl}/mcp`,
        authorization_servers: [baseUrl],
        bearer_methods_supported: ['header'],
      });
      return;
    }

    if (req.method === 'GET' && pathname === '/.well-known/oauth-authorization-server') {
      sendJson(res, 200, {
        issuer: baseUrl,
        authorization_endpoint: `${baseUrl}/oauth/authorize`,
        token_endpoint: `${baseUrl}/oauth/token`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'client_credentials', 'refresh_token'],
        token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'],
        code_challenge_methods_supported: ['S256'],
      });
      return;
    }

    if (req.method === 'GET' && pathname === '/oauth/authorize') {
      const reqClientId = urlObj.searchParams.get('client_id') || '';
      const redirectUri = urlObj.searchParams.get('redirect_uri') || '';
      const state = urlObj.searchParams.get('state') || '';
      const codeChallenge = urlObj.searchParams.get('code_challenge') || '';
      if (!httpOpts.clientId || !timingSafeStrEqual(reqClientId, httpOpts.clientId)) {
        sendJson(res, 400, { error: 'invalid_client', error_description: 'Unknown client_id' });
        return;
      }
      if (!redirectUri) {
        sendJson(res, 400, { error: 'invalid_request', error_description: 'Missing redirect_uri' });
        return;
      }
      const code = crypto.randomBytes(24).toString('hex');
      oauthCodes.set(code, {
        clientId: reqClientId,
        redirectUri,
        codeChallenge,
        expiresAt: Date.now() + 5 * 60 * 1000,
      });
      const target = new URL(redirectUri);
      target.searchParams.set('code', code);
      if (state) target.searchParams.set('state', state);
      res.writeHead(302, { Location: target.toString() });
      res.end();
      return;
    }

    if (req.method === 'POST' && pathname === '/oauth/token') {
      const raw = await readBody(req);
      let params;
      if ((req.headers['content-type'] || '').includes('application/json')) {
        try {
          params = JSON.parse(raw || '{}');
        } catch {
          sendJson(res, 400, { error: 'invalid_request' });
          return;
        }
      } else {
        params = Object.fromEntries(new URLSearchParams(raw).entries());
      }

      let cid = params.client_id || '';
      let csec = params.client_secret || '';
      const auth = String(req.headers.authorization || '');
      if (auth.toLowerCase().startsWith('basic ')) {
        const decoded = Buffer.from(auth.slice(6).trim(), 'base64').toString('utf8');
        const idx = decoded.indexOf(':');
        if (idx >= 0) {
          cid = cid || decoded.slice(0, idx);
          csec = csec || decoded.slice(idx + 1);
        }
      }

      if (!httpOpts.clientId || !httpOpts.clientSecret || !timingSafeStrEqual(cid, httpOpts.clientId) || !timingSafeStrEqual(csec, httpOpts.clientSecret)) {
        sendJson(res, 401, { error: 'invalid_client' });
        return;
      }

      const grantType = params.grant_type || 'client_credentials';
      if (grantType === 'authorization_code') {
        const rec = oauthCodes.get(params.code || '');
        oauthCodes.delete(params.code || '');
        if (!rec || rec.expiresAt < Date.now()) {
          sendJson(res, 400, { error: 'invalid_grant' });
          return;
        }
        if (rec.codeChallenge && params.code_verifier) {
          const expected = crypto.createHash('sha256').update(params.code_verifier).digest('base64url');
          if (!timingSafeStrEqual(expected, rec.codeChallenge)) {
            sendJson(res, 400, { error: 'invalid_grant', error_description: 'PKCE verification failed' });
            return;
          }
        }
      }

      if (grantType === 'refresh_token' && params.refresh_token && String(params.refresh_token).startsWith('dbm1.')) {
        if (!verifyStatelessToken(params.refresh_token, httpOpts.clientSecret, httpOpts.clientId, 'refresh')) {
          sendJson(res, 400, { error: 'invalid_grant', error_description: 'Invalid or expired refresh_token' });
          return;
        }
      }

      const nowSec = Math.floor(Date.now() / 1000);
      const accessToken = signStatelessToken(
        {
          cid: httpOpts.clientId,
          typ: 'access',
          iat: nowSec,
          exp: nowSec + OAUTH_ACCESS_TTL_SEC,
          jti: crypto.randomBytes(12).toString('hex'),
        },
        httpOpts.clientSecret
      );
      const refreshToken = signStatelessToken(
        {
          cid: httpOpts.clientId,
          typ: 'refresh',
          iat: nowSec,
          exp: nowSec + OAUTH_REFRESH_TTL_SEC,
          jti: crypto.randomBytes(12).toString('hex'),
        },
        httpOpts.clientSecret
      );
      issuedTokens.add(accessToken);
      sendJson(res, 200, {
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: OAUTH_ACCESS_TTL_SEC,
        refresh_token: refreshToken,
      });
      return;
    }

    if (req.method === 'GET' && pathname === '/health') {
      sendJson(res, 200, {
        ok: true,
        server: SERVER_NAME,
        version: SERVER_VERSION,
        transport: 'streamable-http',
        tools: registry.tools.length,
        auth_mode: httpOpts.noAuth ? 'none' : httpOpts.clientId ? 'oauth2' : 'token',
      });
      return;
    }

    const isMcpPath =
      pathname === '/' ||
      pathname === '/mcp' ||
      (httpOpts.authToken && (pathname === `/mcp/${httpOpts.authToken}` || pathname === `/${httpOpts.authToken}`));

    if (!isMcpPath) {
      sendJson(res, 404, { ok: false, error: 'Not found' });
      return;
    }

    if (!isAuthorized(req, urlObj)) {
      const wwwAuth = httpOpts.clientId
        ? `Bearer resource_metadata="${baseUrl}/.well-known/oauth-protected-resource"`
        : 'Bearer realm="dev-bridge-mcp"';
      sendJson(res, 401, { ok: false, error: 'Unauthorized' }, { 'WWW-Authenticate': wwwAuth });
      return;
    }

    if (req.method === 'DELETE') {
      const sid = req.headers['mcp-session-id'];
      if (sid) sessions.delete(String(sid));
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method === 'GET') {
      if (String(req.headers.accept || '').includes('text/event-stream')) {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
          'Access-Control-Allow-Origin': '*',
        });
        res.write(': connected\n\n');
        const pingTimer = setInterval(() => {
          try {
            res.write(': ping\n\n');
          } catch {
            clearInterval(pingTimer);
          }
        }, 20_000);
        req.on('close', () => clearInterval(pingTimer));
        return;
      }
      sendJson(res, 200, {
        ok: true,
        server: SERVER_NAME,
        version: SERVER_VERSION,
        tools: registry.tools.length,
      });
      return;
    }

    if (req.method === 'POST') {
      let body;
      try {
        body = JSON.parse(await readBody(req));
      } catch (err) {
        sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: `Parse error: ${err.message}` } });
        return;
      }

      let sessionId = req.headers['mcp-session-id'] ? String(req.headers['mcp-session-id']) : null;
      const isInit = Array.isArray(body)
        ? body.some((m) => m?.method === 'initialize')
        : body?.method === 'initialize';
      if (isInit || !sessionId) {
        sessionId = sessionId || crypto.randomUUID();
        sessions.set(sessionId, { createdAt: Date.now() });
      }

      const headers = { 'Mcp-Session-Id': sessionId };

      if (Array.isArray(body)) {
        const responses = [];
        for (const item of body) {
          const r = await processJsonRpc(item);
          if (r !== null) responses.push(r);
        }
        if (responses.length === 0) {
          res.writeHead(202, headers);
          res.end();
          return;
        }
        sendJson(res, 200, responses, headers);
        return;
      }

      const response = await processJsonRpc(body);
      if (response === null) {
        res.writeHead(202, headers);
        res.end();
        return;
      }
      sendJson(res, 200, response, headers);
      return;
    }

    sendJson(res, 405, { ok: false, error: 'Method not allowed' });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(httpOpts.port, httpOpts.host, resolve);
  });

  const actualPort = server.address().port;
  const authMode = httpOpts.noAuth ? 'none' : httpOpts.clientId ? 'oauth2' : 'token';
  const endpointPath = authMode === 'token' ? `/mcp/${httpOpts.authToken}` : '/mcp';

  log(
    `HTTP MCP ready (v${SERVER_VERSION}, listen=${httpOpts.host}:${actualPort}, path=${endpointPath}, auth=${authMode}, tools=${registry.tools.length})`
  );

  const shutdown = () => {
    registry.shutdown();
    server.close();
  };

  return {
    server,
    port: actualPort,
    host: httpOpts.host,
    endpointPath,
    authMode,
    authToken: httpOpts.authToken,
    toolsCount: registry.tools.length,
    shutdown,
  };
}
