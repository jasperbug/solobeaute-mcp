#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import * as z from 'zod/v4';
import { createHttpServer } from './http.js';
import { MockMarketplaceProvider } from './providers/mock.js';
import { RateLimiter } from './rate-limit.js';
import { createSoloBeauteMcpServer } from './server.js';

const positiveInt = (fallback: number) => z.coerce.number().int().positive().default(fallback);
const list = z.string().default('').transform((s) => s.split(',').map((v) => v.trim()).filter(Boolean));

const configSchema = z.object({
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(0).max(65535).default(3000),
  MCP_BEARER_TOKEN: z.string().min(32).optional(),
  MCP_RATE_LIMIT_PER_CLIENT: positiveInt(60),
  MCP_RATE_LIMIT_GLOBAL: positiveInt(300),
  MCP_ALLOWED_HOSTS: list.transform((v) => v.map((h) => h.toLowerCase())),
  MCP_ALLOWED_ORIGINS: list,
});

function logError(event: { tool: string; errorType: string }): void {
  console.error(JSON.stringify({ level: 'error', ...event }));
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes('--help')) {
    console.error('Usage: solobeaute-mcp [--stdio | --http]\nDefaults to stdio.');
    return;
  }
  if (args.length > 1 || (args[0] !== undefined && args[0] !== '--stdio' && args[0] !== '--http')) {
    throw new Error('Unknown arguments. Use --help for usage.');
  }

  const env = Object.fromEntries(Object.entries(process.env).filter(([, value]) => value !== ''));
  const parsed = configSchema.safeParse(env);
  if (!parsed.success) {
    const fields = [...new Set(parsed.error.issues.map((issue) => issue.path.join('.')))].join(', ');
    throw new Error('Invalid configuration: ' + fields);
  }
  const config = parsed.data;
  const provider = new MockMarketplaceProvider();
  const limiter = new RateLimiter({
    perClient: config.MCP_RATE_LIMIT_PER_CLIENT,
    global: config.MCP_RATE_LIMIT_GLOBAL,
  });

  if (args[0] === '--http') {
    const loopback = ['127.0.0.1', '::1', 'localhost'].includes(config.HOST);
    if (!loopback && !config.MCP_BEARER_TOKEN) {
      throw new Error('MCP_BEARER_TOKEN is required when listening on a non-loopback address.');
    }
    if (!loopback && config.MCP_ALLOWED_HOSTS.length === 0) {
      throw new Error('MCP_ALLOWED_HOSTS is required when listening on a non-loopback address.');
    }
    const http = createHttpServer({
      server: { provider, demo: true, onError: logError },
      ...(config.MCP_BEARER_TOKEN ? { bearerToken: config.MCP_BEARER_TOKEN } : {}),
      limiter,
      allowedHosts: config.MCP_ALLOWED_HOSTS,
      allowedOrigins: config.MCP_ALLOWED_ORIGINS,
    });
    http.listen(config.PORT, config.HOST, () => {
      const address = http.address();
      const port = address && typeof address !== 'string' ? address.port : config.PORT;
      const host = config.HOST.includes(':') ? '[' + config.HOST + ']' : config.HOST;
      console.error('SoloBeauté MCP listening on http://' + host + ':' + port + '/mcp');
    });
    const shutdown = () => {
      http.close();
      http.closeAllConnections();
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
    return;
  }

  const server = createSoloBeauteMcpServer({ provider, demo: true, toolRateLimiter: limiter, onError: logError });
  await server.connect(new StdioServerTransport());
}

main().catch((error: unknown) => {
  // Errors printed here are startup errors only; configuration values are never included.
  console.error(error instanceof Error ? error.message : 'Failed to start server');
  process.exitCode = 1;
});
