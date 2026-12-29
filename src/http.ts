import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { RateLimiter } from './rate-limit.js';
import { createSoloBeauteMcpServer, type ServerOptions } from './server.js';

const MAX_BODY_BYTES = 64 * 1024;

export interface HttpOptions {
  server?: ServerOptions;
  bearerToken?: string;
  limiter?: RateLimiter;
  /** Additional allowed Host header values, including ports when present. */
  allowedHosts?: string[];
  allowedOrigins?: string[];
}

class BodyError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

function sendError(res: ServerResponse, status: number, message: string, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }));
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

function authorized(req: IncomingMessage, token: string): boolean {
  const match = /^Bearer (.+)$/i.exec(req.headers.authorization ?? '');
  return match !== null && timingSafeEqual(digest(match[1]!), digest(token));
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  if (Number(req.headers['content-length'] ?? 0) > MAX_BODY_BYTES) {
    req.resume();
    throw new BodyError(413, 'Request body too large');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new BodyError(413, 'Request body too large');
    chunks.push(buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new BodyError(400, 'Invalid JSON');
  }
}

export function createHttpServer(options: HttpOptions = {}): Server {
  const limiter = options.limiter ?? new RateLimiter();

  const http = createServer((req, res) => {
    void handle(req, res).catch(() => {
      options.server?.onError?.({ tool: 'http', errorType: 'TransportError' });
      if (!res.headersSent) sendError(res, 500, 'Internal server error');
      else res.end();
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    const address = http.address() as AddressInfo | null;
    const port = address?.port;
    const hosts = new Set([
      'localhost:' + port,
      '127.0.0.1:' + port,
      '[::1]:' + port,
      ...(options.allowedHosts ?? []),
    ]);
    const host = req.headers.host?.toLowerCase();
    if (!host || !hosts.has(host)) return sendError(res, 403, 'Host not allowed');

    const origin = req.headers.origin;
    if (origin !== undefined) {
      const allowed = new Set([
        'http://localhost:' + port,
        'http://127.0.0.1:' + port,
        'http://[::1]:' + port,
        ...(options.allowedOrigins ?? []),
      ]);
      if (!allowed.has(origin)) return sendError(res, 403, 'Origin not allowed');
    }

    if (req.url !== '/mcp') return sendError(res, 404, 'Not found');

    // Use the socket address. Forwarded headers can be forged unless a trusted proxy overwrites them.
    const limit = limiter.check(req.socket.remoteAddress ?? 'unknown');
    if (!limit.ok) {
      req.resume();
      return sendError(res, 429, 'Too many requests. Please retry later.', { 'Retry-After': String(limit.retryAfterSeconds) });
    }

    if (options.bearerToken && !authorized(req, options.bearerToken)) {
      req.resume();
      return sendError(res, 401, 'Unauthorized', { 'WWW-Authenticate': 'Bearer' });
    }

    if (req.method !== 'POST') {
      req.resume();
      return sendError(res, 405, 'Method not allowed', { Allow: 'POST' });
    }

    let body: unknown;
    try {
      body = await readJson(req);
    } catch (error) {
      if (error instanceof BodyError) return sendError(res, error.status, error.message);
      throw error;
    }
    if (Array.isArray(body)) return sendError(res, 400, 'Batch requests are not supported');

    const mcp = createSoloBeauteMcpServer(options.server);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on('close', () => {
      void transport.close();
      void mcp.close();
    });
    await mcp.connect(transport);
    await transport.handleRequest(req, res, body);
  }

  return http;
}
