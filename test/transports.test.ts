import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it } from 'vitest';
import { createHttpServer, type HttpOptions } from '../src/http.js';
import { RateLimiter } from '../src/rate-limit.js';

const clients: Client[] = [];
const servers: Server[] = [];

async function start(options: HttpOptions = {}): Promise<string> {
  const server = createHttpServer(options);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/mcp';
}

async function connect(transport: StdioClientTransport | StreamableHTTPClientTransport): Promise<Client> {
  const client = new Client({ name: 'transport-test', version: '1.0.0' });
  clients.push(client);
  await client.connect(transport);
  return client;
}

afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close().catch(() => undefined)));
  await Promise.all(
    servers.splice(0).map(
      (s) =>
        new Promise<void>((resolve) => {
          s.close(() => resolve());
          s.closeAllConnections();
        }),
    ),
  );
});

const post = (url: string, body: string, headers: Record<string, string> = {}) =>
  fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers },
    body,
  });

describe('Streamable HTTP', () => {
  it('serves tools to an MCP client', async () => {
    const url = await start();
    const client = await connect(new StreamableHTTPClientTransport(new URL(url)));
    const result = await client.callTool({ name: 'list_regions', arguments: { locale: 'en' } });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toHaveProperty('cities');
  });

  it('checks the optional bearer token', async () => {
    const token = 'test-only-'.repeat(4);
    const url = await start({ bearerToken: token });
    expect((await post(url, '{}')).status).toBe(401);
    expect((await post(url, '{}', { Authorization: 'Bearer wrong' })).status).toBe(401);
    const client = await connect(
      new StreamableHTTPClientTransport(new URL(url), {
        requestInit: { headers: { Authorization: 'Bearer ' + token } },
      }),
    );
    expect((await client.listTools()).tools).toHaveLength(8);
  });

  it('rejects foreign origins, malformed bodies and unsupported methods', async () => {
    const url = await start();
    expect((await post(url, '{}', { Origin: 'https://untrusted.example' })).status).toBe(403);
    expect((await post(url, '{')).status).toBe(400);
    expect((await post(url, '[]')).status).toBe(400);
    expect((await post(url, JSON.stringify({ padding: 'x'.repeat(70_000) }))).status).toBe(413);
    expect((await fetch(url)).status).toBe(405);
  });

  it('returns 429 and ignores forged forwarded addresses', async () => {
    const url = await start({ limiter: new RateLimiter({ perClient: 1 }) });
    expect((await post(url, '{')).status).toBe(400);
    const limited = await post(url, '{}', { 'X-Forwarded-For': '192.0.2.1' });
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThan(0);
  });
});

describe('stdio', () => {
  it('starts as a subprocess and answers tool calls', async () => {
    const require = createRequire(import.meta.url);
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['--import', pathToFileURL(require.resolve('tsx')).href, fileURLToPath(new URL('../src/cli.ts', import.meta.url))],
      stderr: 'pipe',
    });
    const client = await connect(transport);
    const result = await client.callTool({ name: 'get_brand_facts', arguments: {} });
    expect(result.structuredContent).toMatchObject({ name: 'SoloBeauté', demo: true });
  });
});
