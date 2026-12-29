# SoloBeauté MCP

[![CI](https://github.com/jasperbug/solobeaute-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/jasperbug/solobeaute-mcp/actions/workflows/ci.yml)
[![Node >=22.12](https://img.shields.io/badge/node-%3E%3D22.12-blue)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)

A read-only [Model Context Protocol](https://modelcontextprotocol.io/) server that lets AI agents find beauty workspaces, check free time slots and discover beauty professionals in Taiwan.

[SoloBeauté](https://www.solobeaute.com) is a Taiwanese beauty marketplace app for iOS and Android. Hosts list equipped workspaces, independent beauty professionals rent them by the hour, and professionals can publish profiles of their services.

> This is a sanitized open-source version of the production SoloBeauté MCP server. It exposes the same eight tools, but all workspaces, professionals, prices and availability here are fictional. It runs entirely offline and does not connect to SoloBeauté.

## Why MCP?

Someone looking for a room usually asks in plain language, for example: "Find me a facial room in Da'an this Saturday afternoon." Answering that takes several steps: search for suitable rooms, get their IDs and check each room's availability. MCP gives any compatible assistant a small set of typed tools for doing this, without giving it access to the underlying data or to bookings.

## Architecture

```mermaid
flowchart LR
    A[OpenAI Agents SDK example] --> T
    B[Other MCP clients] --> T
    subgraph S[solobeaute-mcp]
        T[stdio / Streamable HTTP]
        U[Eight read-only tools<br/>Zod validation]
        P[MarketplaceProvider]
        V[Allowlisted responses]
        T --> U
        U -->|read| P
        P -->|records| V
        V -->|JSON| T
    end
    M[Mock provider<br/>synthetic data] -. implements .-> P
    R[Custom backend adapter] -. implements .-> P
```

Defaults to stdio. HTTP mode is stateless: each request gets its own MCP server instance, while rate-limit state is shared across requests in the process.

## Tools

| Tool | What it does |
| --- | --- |
| `search_spaces` | Find workspaces by city, district, space type, services, equipment or maximum hourly rate. |
| `get_space` | Get one workspace's details, prices, equipment and rules. |
| `get_space_availability` | Get free time slots for one workspace, up to 14 days at a time. |
| `search_beauticians` | Find beauty professionals by area, specialty or service price. |
| `get_beautician` | Get a professional's public profile and services. |
| `list_regions` | List covered cities and districts with counts. |
| `get_price_overview` | Summarize rental prices overall or for one city. |
| `get_brand_facts` | Explain what SoloBeauté is and how renting works. |

Every tool accepts an optional `locale`: `zh-TW` (default) or `en`. City and district filters accept Chinese or English names. All prices are in TWD and all dates use Asia/Taipei time (UTC+8). The server exposes these capabilities as tools only; like the production server, it defines no separate MCP resources.

## Quickstart

Requires Node.js 22.12 or later.

```bash
npm ci
npm run build
npm test
```

### Connect a desktop MCP client

Use the absolute path to your checkout:

```json
{
  "mcpServers": {
    "solobeaute-demo": {
      "command": "node",
      "args": ["/absolute/path/to/solobeaute-mcp/dist/src/cli.js"]
    }
  }
}
```

You can also run the server with `npm run dev --silent` during development.

### Use Streamable HTTP

```bash
npm run start:http
```

The endpoint is `http://127.0.0.1:3000/mcp`.

### Try it with MCP Inspector

```bash
npx @modelcontextprotocol/inspector node dist/src/cli.js
```

## OpenAI Agents SDK example

Copy the example environment file and set your own key:

```bash
cp .env.example .env
# Edit .env and set OPENAI_API_KEY
npm run agent
npm run agent -- "找台北中山區可以做美甲的美業職人"
```

The default question is "Find me a facial room in Da'an this Saturday afternoon." The agent starts the MCP server over stdio, searches for workspaces and then checks their availability. See [examples/agent.ts](examples/agent.ts).

To use a running HTTP server instead:

```bash
MCP_URL=http://127.0.0.1:3000/mcp npm run agent
```

If the HTTP server requires a bearer token, set the same `MCP_BEARER_TOKEN` for the agent.

You can verify that the Agents SDK connects without making an API call:

```bash
npm run agent -- --check
```

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `MCP_BEARER_TOKEN` | unset | Optional HTTP bearer token, at least 32 characters. Required when listening outside loopback. |
| `HOST` | `127.0.0.1` | HTTP listening address. |
| `PORT` | `3000` | HTTP port. |
| `MCP_ALLOWED_HOSTS` | empty | Comma-separated additional `Host` values, e.g. `mcp.example.com`. |
| `MCP_ALLOWED_ORIGINS` | empty | Comma-separated additional browser origins. |
| `MCP_RATE_LIMIT_PER_CLIENT` | `60` | Requests per minute per client. |
| `MCP_RATE_LIMIT_GLOBAL` | `300` | Requests per minute across the process. |
| `OPENAI_API_KEY` | unset | Used only by the agent example and evaluations. |
| `OPENAI_MODEL` | Agents SDK default | Optional model override for the agent. |
| `MCP_URL` | unset | Makes the agent connect over HTTP instead of stdio. |

Built and development HTTP commands load a local `.env` if one exists. Stdio commands run by an MCP client read the environment passed by that client.

## Design notes

**Read-only.** There are no tools for booking, holding a slot, sending messages or taking payments. Every tool is marked with read-only MCP annotations.

**Validation.** Zod validates every tool input and rejects unknown fields. Date ranges are checked for real calendar dates and bounded to 14 days per request and 30 days ahead. Search tools clamp `limit` to between 1 and 20 and return 10 items by default.

**Privacy.** Outputs are built from an explicit list of fields. Locations stop at the city and district. Availability returns only free gaps, never occupied intervals or information about who rented a space. Errors returned to clients are generic, and logs contain only the tool name and error type.

**Rate limiting.** An in-memory fixed-window limiter applies per-client and global limits. HTTP requests share these limits; stdio applies them to tool calls. HTTP rate limiting uses the socket address and ignores forwarded headers. Behind a reverse proxy, all clients therefore share the proxy's limit unless you add proxy-aware handling. For multiple server instances, replace the limiter with a shared store.

**HTTP security.** The server listens on loopback by default, validates `Host` and `Origin` headers, limits request bodies to 64 KiB and compares bearer tokens in constant time. Serve it over HTTPS if you expose it beyond your machine.

**Caching.** `withCache()` wraps a provider with a bounded TTL cache and combines concurrent requests for the same data. Failed requests are not cached. It is disabled by default because the mock provider is in memory.

## Connecting another data source

Implement `MarketplaceProvider` from `src/types.ts` and return only public records:

```typescript
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createSoloBeauteMcpServer, withCache, type MarketplaceProvider } from './dist/src/index.js';

declare const myProvider: MarketplaceProvider;

const server = createSoloBeauteMcpServer({
  provider: withCache(myProvider),
});
await server.connect(new StdioServerTransport());
```

Supply a custom `links` implementation if you want links to your own listing pages. By default, links for individual listings point to `example.com`. The mock data covers a fixed set of Taiwanese cities and service labels in `src/labels.ts`; extend that file to add translations for other values.

## Tests and evaluations

```bash
npm run build
npm test
npm run lint
```

The Vitest suite runs offline. It covers every tool, the mock provider, availability calculations, privacy filtering, caching, rate limits and both transports.

There is also an evaluation with 12 natural-language questions in English and Chinese. It checks which tools the agent calls and whether it passes the right arguments. It needs an API key and makes billable OpenAI API calls:

```bash
npm run eval
```

Cases are in [evals/cases.ts](evals/cases.ts). Two cases ask the agent to book a room or reveal personal contact details; the script prints those answers so you can review the wording.

## Project layout

```text
src/
  server.ts             MCP tool definitions and validation
  types.ts              Data types and provider interface
  providers/mock.ts     Synthetic data
  availability.ts       Free-slot calculation and date rules
  present.ts            Allowlisted public responses
  prices.ts             Price statistics
  http.ts               Streamable HTTP transport
  cli.ts                Command-line entry point
examples/agent.ts       OpenAI Agents SDK example
evals/                  Agent evaluation cases and runner
test/                   Offline tests
```

## Author

Built by [Jasper Tsai](https://github.com/jasperbug) ([LinkedIn](https://www.linkedin.com/in/jasper850903)).

## License

[MIT](LICENSE) © 2026 Jasper Tsai
