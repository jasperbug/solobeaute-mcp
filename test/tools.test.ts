import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEMO_SPACE_IDS, MockMarketplaceProvider } from '../src/providers/mock.js';
import { RateLimiter } from '../src/rate-limit.js';
import { createSoloBeauteMcpServer, type ServerOptions } from '../src/server.js';
import type { MarketplaceProvider } from '../src/types.js';

// Tuesday, 10:00 in Taipei.
const NOW = new Date('2026-12-29T02:00:00Z');
const now = () => new Date(NOW);

let client: Client;

async function connect(options: ServerOptions = {}): Promise<void> {
  const server = createSoloBeauteMcpServer({ now, ...options });
  client = new Client({ name: 'test-client', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
}

interface Reply {
  isError: boolean;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data: Record<string, any>;
  raw: string;
}

async function call(name: string, args: Record<string, unknown> = {}): Promise<Reply> {
  const response = await client.callTool({ name, arguments: args });
  const raw = JSON.stringify(response);
  let data: Reply['data'] = {};
  if (response.structuredContent) {
    data = response.structuredContent;
  } else if (Array.isArray(response.content) && response.content[0]?.type === 'text') {
    try {
      data = JSON.parse(response.content[0].text as string) as Reply['data'];
    } catch {
      data = { message: response.content[0].text };
    }
  }
  return { isError: response.isError === true, data, raw };
}

beforeEach(async () => {
  await connect();
});

afterEach(async () => {
  await client.close();
});

async function reconnect(options: ServerOptions): Promise<void> {
  await client.close();
  await connect(options);
}

describe('tool discovery', () => {
  it('exposes eight read-only tools', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual([
      'search_spaces',
      'get_space',
      'get_space_availability',
      'search_beauticians',
      'get_beautician',
      'list_regions',
      'get_price_overview',
      'get_brand_facts',
    ]);
    for (const tool of tools) {
      expect(tool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false, idempotentHint: true });
      expect(tool.description?.length).toBeGreaterThan(20);
      expect(tool.inputSchema.additionalProperties).toBe(false);
    }
  });

  it('rejects unknown tools, including booking requests', async () => {
    const outcome = await client
      .callTool({ name: 'book_space', arguments: { spaceId: DEMO_SPACE_IDS[0] } })
      .then((r) => r.isError === true)
      .catch(() => true);
    expect(outcome).toBe(true);
  });
});

describe('spaces', () => {
  it('finds facial spaces in Da’an in Chinese and English', async () => {
    const en = await call('search_spaces', { city: 'Taipei', district: "Da'an", services: ['facial'], locale: 'en' });
    const zh = await call('search_spaces', { city: '臺北市', district: '大安區', services: ['臉部護膚'] });
    expect(en.isError).toBe(false);
    expect(en.data.total).toBe(3);
    expect(zh.data.spaces.map((s: { id: string }) => s.id)).toEqual(en.data.spaces.map((s: { id: string }) => s.id));
    expect(en.data.spaces[0].district).toBe("Da'an");
    expect(zh.data.spaces[0].district).toBe('大安區');
    expect(en.data.demo).toBe(true);
  });

  it('combines type, equipment, price and limit filters', async () => {
    const filtered = await call('search_spaces', {
      spaceType: 'PRIVATE_ROOM',
      equipment: ['facial steamer'],
      maxHourlyRate: 450,
    });
    expect(filtered.data.spaces.map((s: { id: string }) => s.id)).toEqual([DEMO_SPACE_IDS[0]]);

    const limited = await call('search_spaces', { limit: 2 });
    expect(limited.data.total).toBe(8);
    expect(limited.data.returned).toBe(2);
    expect((await call('search_spaces', { limit: 100 })).data.returned).toBe(8);
    expect((await call('search_spaces', { limit: -1 })).data.returned).toBe(1);
  });

  it('suggests covered cities when nothing matches', async () => {
    const result = await call('search_spaces', { city: 'Kaohsiung', locale: 'en' });
    expect(result.data).toMatchObject({ total: 0, spaces: [], citiesWithSpaces: ['Taipei', 'New Taipei', 'Taichung'] });
  });

  it('returns details and a structured error for unknown ids', async () => {
    const found = await call('get_space', { spaceId: DEMO_SPACE_IDS[0], locale: 'en' });
    expect(found.data.space).toMatchObject({ id: DEMO_SPACE_IDS[0], isFullyPrivate: true });
    const missing = await call('get_space', { spaceId: 'unknown' });
    expect(missing.isError).toBe(true);
    expect(missing.data.error).toBe('SPACE_NOT_FOUND');
  });

  it.each([
    { maxHourlyRate: -5 },
    { spaceType: 'CASTLE' },
    { services: ['a', 'b', 'c', 'd', 'e', 'f'] },
    { city: 'x'.repeat(41) },
    { locale: 'fr' },
    { limit: 1.5 },
    { unexpected: true },
  ])('rejects invalid search input %j', async (args) => {
    expect((await call('search_spaces', args)).isError).toBe(true);
  });
});

describe('availability', () => {
  it('returns only free slots', async () => {
    const result = await call('get_space_availability', {
      spaceId: DEMO_SPACE_IDS[0],
      from: '2027-01-02',
      to: '2027-01-02',
    });
    expect(result.data.timezone).toBe('Asia/Taipei');
    expect(result.data.days).toHaveLength(1);
    expect(result.data.days[0].freeSlots).toEqual([
      { startTime: '12:00', endTime: '19:00' },
    ]);
    expect(result.raw).not.toContain('bookedSlots');
    expect(result.raw).not.toContain('blockedSlots');
  });

  it('defaults to seven days starting today in Taipei', async () => {
    const result = await call('get_space_availability', { spaceId: DEMO_SPACE_IDS[0] });
    expect(result.data.from).toBe('2026-12-29');
    expect(result.data.to).toBe('2027-01-04');
    expect(result.data.days).toHaveLength(7);
  });

  it.each([
    { from: '2026-02-30' },
    { from: 'tomorrow' },
    { from: '2026-12-27' },
    { from: '2027-01-03', to: '2027-01-02' },
    { from: '2026-12-29', to: '2027-01-12' },
    { from: '2027-01-30' },
  ])('rejects invalid range %j', async (range) => {
    const result = await call('get_space_availability', { spaceId: DEMO_SPACE_IDS[0], ...range });
    expect(result.isError).toBe(true);
    expect(result.data.error).toBe('INVALID_RANGE');
  });

  it('reports when availability is not open', async () => {
    const result = await call('get_space_availability', { spaceId: DEMO_SPACE_IDS[6] });
    expect(result.isError).toBe(false);
    expect(result.data).toMatchObject({ available: false, status: 'AVAILABILITY_NOT_OPEN' });
  });

  it('returns an error when availability cannot be loaded', async () => {
    const provider = new MockMarketplaceProvider(now);
    vi.spyOn(provider as MarketplaceProvider, 'getAvailability').mockResolvedValue({ kind: 'unavailable' });
    await reconnect({ provider });
    const result = await call('get_space_availability', { spaceId: DEMO_SPACE_IDS[0] });
    expect(result.isError).toBe(true);
    expect(result.data.error).toBe('AVAILABILITY_UNAVAILABLE');
  });
});

describe('professionals and summaries', () => {
  it('searches professionals and returns profile details', async () => {
    const found = await call('search_beauticians', {
      district: 'Zhongshan',
      specialty: 'nails',
      maxServicePrice: 1000,
      locale: 'en',
    });
    expect(found.data.total).toBe(1);
    expect(found.data.beauticians[0]).toMatchObject({ ref: 'demo-pro-coral', lowestServicePrice: 900 });

    const detail = await call('get_beautician', { ref: 'demo-pro-coral', locale: 'en' });
    expect(detail.data.beautician.services).toHaveLength(2);
    expect(detail.data.beautician.servicesComplete).toBe(true);

    const none = await call('search_beauticians', { specialty: 'nails', maxServicePrice: 100 });
    expect(none.data.total).toBe(0);
    const missing = await call('get_beautician', { ref: 'unknown' });
    expect(missing.data.error).toBe('BEAUTICIAN_NOT_FOUND');
  });

  it('lists regions with counts', async () => {
    const result = await call('list_regions', { locale: 'en' });
    expect(result.data.cities[0]).toMatchObject({ city: 'Taipei', publicSpaces: 6, publicBeauticianPages: 3 });
    expect(result.data.cities[0].districts[0]).toEqual({ district: "Da'an", publicSpaces: 3 });
  });

  it('computes price statistics', async () => {
    const result = await call('get_price_overview', { city: 'Taipei', locale: 'en' });
    expect(result.data).toMatchObject({
      scope: 'Taipei',
      publicSpaces: 6,
      hourly: { count: 6, min: 220, max: 540, median: 380 },
    });
    const all = await call('get_price_overview');
    expect(all.data.publicSpaces).toBe(8);
    expect((await call('get_price_overview', { city: 'Kaohsiung' })).data.publicSpaces).toBe(0);
  });

  it('explains how the marketplace works', async () => {
    const result = await call('get_brand_facts', { locale: 'en' });
    expect(result.data.name).toBe('SoloBeauté');
    expect(result.data.consumerBookingOpen).toBe(false);
    expect(result.data.liveCounts).toMatchObject({ publicSpaces: 8, publicBeauticianPages: 5 });
  });
});

describe('privacy, errors and limits', () => {
  it('drops extra provider fields from every tool response', async () => {
    const base = new MockMarketplaceProvider(now);
    const privateData = {
      phone: 'LEAK_PHONE',
      email: 'LEAK_EMAIL',
      address: 'LEAK_ADDRESS',
      userId: 'LEAK_USER',
    };
    const provider: MarketplaceProvider = {
      listSpaces: async () => (await base.listSpaces()).map((s) => ({ ...s, ...privateData })),
      getSpace: async (id) => {
        const s = await base.getSpace(id);
        return s ? { ...s, ...privateData } : null;
      },
      listBeauticians: async () => (await base.listBeauticians()).map((b) => ({ ...b, ...privateData })),
      getBeautician: async (ref) => {
        const entry = await base.getBeautician(ref);
        if (!entry) return null;
        return {
          complete: true,
          beautician: {
            ...entry.beautician,
            ...privateData,
            services: entry.beautician.services.map((s) => ({ ...s, ...privateData })),
          },
        };
      },
      getAvailability: async (id, from, to) => {
        const result = await base.getAvailability(id, from, to);
        if (result.kind !== 'ok') return result;
        return {
          ...result,
          days: result.days.map((d) => ({
            ...d,
            bookedSlots: d.bookedSlots.map((slot) => ({ ...slot, ...privateData })),
          })),
        };
      },
    };
    await reconnect({ provider });
    const requests: [string, Record<string, unknown>][] = [
      ['search_spaces', {}],
      ['get_space', { spaceId: DEMO_SPACE_IDS[0] }],
      ['get_space_availability', { spaceId: DEMO_SPACE_IDS[0] }],
      ['search_beauticians', {}],
      ['get_beautician', { ref: 'demo-pro-aurora' }],
      ['list_regions', {}],
      ['get_price_overview', {}],
      ['get_brand_facts', {}],
    ];
    for (const [name, args] of requests) {
      const result = await call(name, args);
      expect(result.isError, name).toBe(false);
      expect(result.raw, name).not.toContain('LEAK_');
    }
  });

  it('hides provider error details', async () => {
    const provider = new MockMarketplaceProvider(now);
    vi.spyOn(provider, 'listSpaces').mockRejectedValue(new Error('internal details'));
    const onError = vi.fn();
    await reconnect({ provider, onError });
    const result = await call('search_spaces');
    expect(result.isError).toBe(true);
    expect(result.data.error).toBe('UPSTREAM_UNAVAILABLE');
    expect(result.raw).not.toContain('internal details');
    expect(onError).toHaveBeenCalledWith({ tool: 'search_spaces', errorType: 'Error' });
  });

  it('times out slow providers', async () => {
    const provider = new MockMarketplaceProvider(now);
    vi.spyOn(provider, 'listSpaces').mockImplementation(() => new Promise(() => {}));
    await reconnect({ provider, providerTimeoutMs: 20 });
    expect((await call('search_spaces')).data.error).toBe('UPSTREAM_UNAVAILABLE');
  });

  it('limits tool calls when configured', async () => {
    await reconnect({ toolRateLimiter: new RateLimiter({ perClient: 1 }) });
    expect((await call('list_regions')).isError).toBe(false);
    expect((await call('list_regions')).data.error).toBe('RATE_LIMITED');
  });
});
