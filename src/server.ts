import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import * as z from 'zod/v4';
import {
  DEFAULT_AVAILABILITY_DAYS,
  DEFAULT_MIN_BOOKING_HOURS,
  freeSlotsForDay,
  MAX_ADVANCE_DAYS,
  MAX_AVAILABILITY_DAYS,
  resolveAvailabilityRange,
  taipeiNow,
  weekday,
} from './availability.js';
import { CITIES, cityLabel, cityMatches, districtLabel, districtMatches, label, matchesTag } from './labels.js';
import { beauticianDetail, beauticianSummary, demoLinks, SITE_URL, sortedServices, spaceDetail, spaceSummary } from './present.js';
import { priceOverview } from './prices.js';
import { MockMarketplaceProvider } from './providers/mock.js';
import type { RateLimiter } from './rate-limit.js';
import type { Clock, LinkProvider, Locale, MarketplaceProvider } from './types.js';

const READ_ONLY: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const localeParam = z
  .enum(['zh-TW', 'en'])
  .default('zh-TW')
  .describe('Response language: "zh-TW" (Traditional Chinese, default) or "en".');
const limitParam = z.number().int().optional().describe('Max results, 1–20 (default 10).');
const spaceIdParam = z.string().max(64).describe('Space id (UUID) from search_spaces.');

const NOTICE: Record<Locale, string> = {
  en: 'SoloBeauté does not take client orders for beauty professionals; clients contact professionals through their own channels. Beauty professionals apply to rent spaces in the SoloBeauté app, and the host confirms each request. Prices shown in the app prevail.',
  'zh-TW': 'SoloBeauté 不提供客人向職人下單；客人請透過職人自己的管道聯繫。美業職人在 App 內向屋主申請租用空間，由屋主確認。價格以 App 內顯示為準。',
};

const MESSAGES = {
  en: {
    spaceNotFound: 'No public space with this id. Use search_spaces to get a space id.',
    beauticianNotFound: 'No public beautician brand page found. Use a ref returned by search_beauticians.',
    invalidRange: 'Invalid date range: use YYYY-MM-DD dates in Taiwan time. The first date cannot be earlier than yesterday, the last date must be on or after the first and at most 30 days from today, and one request covers at most 14 days.',
    upstream: 'SoloBeauté data is temporarily unavailable. Please try again later.',
    limited: 'Too many requests. Please retry later.',
    notOpen: 'Availability lookup is not open for this space.',
  },
  'zh-TW': {
    spaceNotFound: '找不到這個公開空間。請用 search_spaces 取得空間 id。',
    beauticianNotFound: '找不到這個公開的美業職人品牌頁。請使用 search_beauticians 回傳的 ref。',
    invalidRange: '日期範圍不正確：請使用台灣時間的 YYYY-MM-DD 日期。開始日期不能早於昨天，結束日期不能早於開始日期或晚於今天起 30 天，一次最多查 14 天。',
    upstream: 'SoloBeauté 資料暫時無法取得，請稍後再試。',
    limited: '請求過於頻繁，請稍後再試。',
    notOpen: '這個空間尚未開放查詢空檔。',
  },
};

export interface ServerOptions {
  provider?: MarketplaceProvider;
  links?: LinkProvider;
  now?: Clock;
  /** Identifies synthetic data to the agent. Defaults to true unless a custom provider is supplied. */
  demo?: boolean;
  /** Optional limit on tool calls; HTTP deployments usually limit at the transport level instead. */
  toolRateLimiter?: RateLimiter;
  /** Receives only the tool name and error type, never arguments or raw error messages. */
  onError?: (event: { tool: string; errorType: string }) => void;
  providerTimeoutMs?: number;
}

interface Reply {
  ok(body: Record<string, unknown>): CallToolResult;
  fail(error: string, message: string, extra?: Record<string, unknown>): CallToolResult;
}

function clampLimit(limit: number | undefined): number {
  return limit === undefined ? 10 : Math.min(20, Math.max(1, Math.floor(limit)));
}

function knownCities(cities: string[], locale: Locale): string[] {
  return [...new Set(cities)].map((city) => cityLabel(city, locale));
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Tool timed out')), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function createSoloBeauteMcpServer(options: ServerOptions = {}): McpServer {
  const now = options.now ?? (() => new Date());
  const provider = options.provider ?? new MockMarketplaceProvider(now);
  const links = options.links ?? demoLinks;
  const demo = options.demo ?? options.provider === undefined;

  const server = new McpServer(
    { name: 'solobeaute', title: 'SoloBeauté', version: '1.0.0', websiteUrl: SITE_URL },
    {
      instructions:
        (demo ? 'This server returns fictional demonstration data. Tell the user that the listings are not real. ' : '') +
        'Read-only tools for finding hourly beauty workspaces and public beauty professional profiles in Taiwan. ' +
        'Search first to get a space id, then check availability. These tools cannot book, pay, message or contact anyone. ' +
        'Locations are given only by city and district. Do not try to infer personal contact details.',
    },
  );

  function result(locale: Locale, body: Record<string, unknown>, isError = false): CallToolResult {
    const demoNotice =
      locale === 'en'
        ? 'Fictional demonstration data; not actual SoloBeauté listings, prices or availability. '
        : '此為虛構示範資料，並非 SoloBeauté 實際上架內容、價格或空檔。';
    const payload = {
      notice: (demo ? demoNotice : '') + NOTICE[locale],
      ...(demo ? { demo: true } : {}),
      ...body,
      generatedAt: now().toISOString(),
    };
    return {
      content: [{ type: 'text', text: JSON.stringify(payload) }],
      structuredContent: payload,
      ...(isError ? { isError: true } : {}),
    };
  }

  function tool<S extends z.ZodRawShape>(
    name: string,
    title: string,
    description: string,
    shape: S,
    run: (args: z.infer<z.ZodObject<S & { locale: typeof localeParam }>>, reply: Reply) => Promise<CallToolResult>,
  ) {
    const inputSchema: z.ZodObject = z.strictObject({ ...shape, locale: localeParam });
    server.registerTool(name, { title, description, inputSchema, annotations: READ_ONLY }, async (input) => {
      const args = input as unknown as z.infer<z.ZodObject<S & { locale: typeof localeParam }>>;
      const locale: Locale = localeParam.parse((input as Record<string, unknown>).locale);
      const reply: Reply = {
        ok: (body) => result(locale, body),
        fail: (error, message, extra = {}) => result(locale, { error, message, ...extra }, true),
      };
      const limited = options.toolRateLimiter?.check('stdio');
      if (limited && !limited.ok) {
        return reply.fail('RATE_LIMITED', MESSAGES[locale].limited, { retryAfterSeconds: limited.retryAfterSeconds });
      }
      try {
        return await withTimeout(run(args, reply), options.providerTimeoutMs ?? 8_000);
      } catch (error) {
        try {
          options.onError?.({ tool: name, errorType: error instanceof Error ? error.name : 'UnknownError' });
        } catch {
          // Logging must not change the response to the client.
        }
        return reply.fail('UPSTREAM_UNAVAILABLE', MESSAGES[locale].upstream, { links: links.page('/') });
      }
    });
  }

  tool(
    'search_spaces',
    'Search SoloBeauté beauty workspaces',
    'Search public beauty workspaces in Taiwan that hosts rent to beauty professionals by the hour. Filter by city or district (Chinese or English), space type, recommended services, equipment and maximum hourly rate in TWD. Use the returned id with get_space or get_space_availability. Availability is checked separately. Read-only.',
    {
      city: z.string().max(40).optional().describe('City, e.g. "台北市", "台北" or "Taipei".'),
      district: z.string().max(40).optional().describe("District, e.g. \"大安區\" or \"Da'an\"."),
      spaceType: z
        .enum(['OPEN_SPACE', 'CURTAIN_PARTITION', 'PRIVATE_ROOM'])
        .optional()
        .describe('Type of workspace: OPEN_SPACE (shared open area), CURTAIN_PARTITION, or PRIVATE_ROOM.'),
      services: z.array(z.string().max(30)).max(5).optional()
        .describe('Every listed service must be recommended by the host, e.g. ["facial"], ["美睫"], ["lash"] or ["nails"].'),
      equipment: z.array(z.string().max(30)).max(5).optional()
        .describe('Every listed item must be on site, e.g. ["美容床"] or ["beauty bed"].'),
      maxHourlyRate: z.number().positive().optional().describe('Max hourly rate in TWD.'),
      limit: limitParam,
    },
    async (args, reply) => {
      const all = await provider.listSpaces();
      const matches = all
        .filter((s) => !args.city || cityMatches(s.city, args.city))
        .filter((s) => !args.district || districtMatches(s.district, args.district))
        .filter((s) => !args.spaceType || s.spaceType === args.spaceType)
        .filter((s) => (args.services ?? []).every((term) => matchesTag(s.recommendedServices, term)))
        .filter((s) => (args.equipment ?? []).every((term) => matchesTag(s.equipment, term)))
        .filter((s) => !args.maxHourlyRate || (s.hourlyRate !== null && s.hourlyRate <= args.maxHourlyRate))
        .sort((a, b) => b.ratingCount - a.ratingCount || (a.hourlyRate ?? Infinity) - (b.hourlyRate ?? Infinity));
      const limit = clampLimit(args.limit);
      return reply.ok({
        total: matches.length,
        returned: Math.min(limit, matches.length),
        spaces: matches.slice(0, limit).map((s) => spaceSummary(s, args.locale, links)),
        ...(matches.length === 0 ? { citiesWithSpaces: knownCities(all.map((s) => s.city), args.locale) } : {}),
        links: links.page('/spaces'),
      });
    },
  );

  tool(
    'get_space',
    'Get a SoloBeauté beauty workspace',
    'Get details of one public beauty workspace by the id returned by search_spaces: description, prices in TWD, minimum rental hours, equipment, recommended and prohibited services, camera disclosure and links. Location includes city and district only.',
    { spaceId: spaceIdParam },
    async (args, reply) => {
      const space = await provider.getSpace(args.spaceId.trim());
      if (!space) return reply.fail('SPACE_NOT_FOUND', MESSAGES[args.locale].spaceNotFound, { links: links.page('/spaces') });
      return reply.ok({ space: spaceDetail(space, args.locale, links) });
    },
  );

  tool(
    'get_space_availability',
    'Get SoloBeauté workspace free time slots',
    'Get free time slots for one public workspace for up to ' + MAX_AVAILABILITY_DAYS + ' days, using Asia/Taipei dates (UTC+8). Returns only gaps long enough for the minimum rental; occupied times and renter details are never returned. Find the space id with search_spaces first. Read-only: this cannot hold or rent a slot.',
    {
      spaceId: spaceIdParam,
      from: z.string().max(10).optional()
        .describe('First date, YYYY-MM-DD (default: today in Taiwan; not earlier than yesterday, not later than today + ' + MAX_ADVANCE_DAYS + ' days).'),
      to: z.string().max(10).optional()
        .describe('Last date, YYYY-MM-DD (default: from + ' + (DEFAULT_AVAILABILITY_DAYS - 1) + ' days; at most ' + MAX_AVAILABILITY_DAYS + ' days in total; not later than today + ' + MAX_ADVANCE_DAYS + ' days).'),
    },
    async (args, reply) => {
      const messages = MESSAGES[args.locale];
      const current = now();
      const range = resolveAvailabilityRange({ from: args.from, to: args.to }, current);
      if (!range) return reply.fail('INVALID_RANGE', messages.invalidRange, { links: links.page('/spaces') });

      const space = await provider.getSpace(args.spaceId.trim());
      if (!space) return reply.fail('SPACE_NOT_FOUND', messages.spaceNotFound, { links: links.page('/spaces') });

      const spaceUrl = links.space(space.id);
      const availability = await provider.getAvailability(space.id, range.from, range.to);
      switch (availability.kind) {
        case 'ok': {
          const minimum = availability.minBookingHours ?? space.minimumHours;
          const local = taipeiNow(current);
          const shownMinimum = minimum ?? DEFAULT_MIN_BOOKING_HOURS;
          return reply.ok({
            available: true,
            spaceId: space.id,
            title: space.title,
            from: range.from,
            to: range.to,
            timezone: 'Asia/Taipei',
            minBookingHours: minimum,
            ...(availability.maxDate ? { maxDate: availability.maxDate } : {}),
            slotsShown: 'free_slots',
            slotsNote:
              args.locale === 'en'
                ? 'Free gaps are at least ' + shownMinimum + ' hours long and exclude past times. This lookup does not reserve anything.'
                : '空檔至少 ' + shownMinimum + ' 小時，不含已過去的時間。此查詢不會保留時段。',
            days: availability.days
              .filter((day) => day.date >= range.from && day.date <= range.to)
              .map((day) => ({
                date: day.date,
                dayOfWeek: weekday(day.date),
                isOpen: day.isOpen,
                openTime: day.openTime,
                closeTime: day.closeTime,
                freeSlots: freeSlotsForDay(day, minimum, local),
                ...(day.date < local.date ? { isPast: true } : {}),
              })),
            links: spaceUrl,
          });
        }
        case 'not_found':
          return reply.fail('SPACE_NOT_FOUND', messages.spaceNotFound, { links: spaceUrl });
        case 'invalid_range':
          return reply.fail('INVALID_RANGE', messages.invalidRange, { links: spaceUrl });
        case 'not_open':
          return reply.ok({
            available: false,
            status: 'AVAILABILITY_NOT_OPEN',
            message: messages.notOpen,
            spaceId: space.id,
            title: space.title,
            links: spaceUrl,
          });
        default:
          return reply.fail('AVAILABILITY_UNAVAILABLE', messages.upstream, {
            available: false,
            status: 'AVAILABILITY_UNAVAILABLE',
            spaceId: space.id,
            links: spaceUrl,
          });
      }
    },
  );

  tool(
    'search_beauticians',
    'Search SoloBeauté beauty professionals',
    'Search public beauty professional profiles by service-area city or district, specialty (e.g. "facial", "lash", "美甲") and maximum service price in TWD. Returns a ref for get_beautician. These are discovery results only; you cannot book a service here.',
    {
      city: z.string().max(40).optional().describe('Service-area city, e.g. "台北市" or "Taipei".'),
      district: z.string().max(40).optional().describe('Service-area district, e.g. "中山區" or "Zhongshan".'),
      specialty: z.string().max(30).optional().describe('Specialty or service keyword, Chinese or English.'),
      maxServicePrice: z.number().positive().optional().describe('Only beauticians with at least one service at or below this price (TWD).'),
      limit: limitParam,
    },
    async (args, reply) => {
      const all = await provider.listBeauticians();
      const specialty = args.specialty?.trim();
      const matches = all
        .filter((b) => !args.city || cityMatches(b.serviceArea?.city, args.city))
        .filter((b) => !args.district || districtMatches(b.serviceArea?.district, args.district))
        .filter((b) => {
          if (!specialty) return true;
          return matchesTag(
            [...b.specialties, ...b.services.flatMap((s) => [s.name, s.category, label(s.category, 'en')])],
            specialty,
          );
        })
        .filter((b) => !args.maxServicePrice || sortedServices(b).some((s) => s.price <= args.maxServicePrice!))
        .sort((a, b) => b.ratingCount - a.ratingCount || b.serviceCount - a.serviceCount);
      const limit = clampLimit(args.limit);
      return reply.ok({
        total: matches.length,
        returned: Math.min(limit, matches.length),
        beauticians: matches.slice(0, limit).map((b) => beauticianSummary(b, args.locale, links)),
        links: links.page('/search'),
      });
    },
  );

  tool(
    'get_beautician',
    'Get a SoloBeauté beauty professional',
    'Get the public profile of one beauty professional using the ref returned by search_beauticians. Includes bio, specialties, public licenses, service area and services with prices in TWD and durations. Never returns a phone number, email address or street address.',
    {
      ref: z.string().max(100).describe('The ref value from search_beauticians (brand-page slug).'),
    },
    async (args, reply) => {
      const entry = await provider.getBeautician(args.ref.trim());
      if (!entry) return reply.fail('BEAUTICIAN_NOT_FOUND', MESSAGES[args.locale].beauticianNotFound, { links: links.page('/search') });
      return reply.ok({
        beautician: beauticianDetail(entry.beautician, entry.complete, args.locale, links),
        ...(entry.complete
          ? {}
          : { servicesNote: args.locale === 'en' ? 'Only some services are listed here.' : '這裡只列出部分服務項目。' }),
      });
    },
  );

  tool(
    'list_regions',
    'List SoloBeauté regions',
    'List the cities and districts that have public beauty workspaces or beauty professional profiles, with counts. Use this to see which areas are covered.',
    {},
    async (args, reply) => {
      const [spaces, beauticians] = await Promise.all([provider.listSpaces(), provider.listBeauticians()]);
      const cities = new Map<string, { spaces: number; beauticians: number; districts: Map<string, number> }>();
      const get = (city: string) => {
        let row = cities.get(city);
        if (!row) {
          row = { spaces: 0, beauticians: 0, districts: new Map() };
          cities.set(city, row);
        }
        return row;
      };
      for (const s of spaces) {
        const row = get(s.city);
        row.spaces += 1;
        row.districts.set(s.district, (row.districts.get(s.district) ?? 0) + 1);
      }
      for (const b of beauticians) {
        if (b.serviceArea) get(b.serviceArea.city).beauticians += 1;
      }
      const order: string[] = CITIES.map((c) => c.zh);
      const rank = (name: string) => (order.includes(name) ? order.indexOf(name) : order.length);
      return reply.ok({
        cities: [...cities.entries()]
          .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b, 'zh-Hant'))
          .map(([name, row]) => ({
            city: cityLabel(name, args.locale),
            publicSpaces: row.spaces,
            publicBeauticianPages: row.beauticians,
            districts: [...row.districts.entries()]
              .sort(([, a], [, b]) => b - a)
              .map(([district, count]) => ({ district: districtLabel(district, args.locale), publicSpaces: count })),
            url: links.page('/spaces').canonical,
          })),
        links: links.page('/spaces'),
      });
    },
  );

  tool(
    'get_price_overview',
    'SoloBeauté workspace price overview',
    'Summarize workspace rental prices in TWD for all public workspaces or one city: hourly, half-day and full-day statistics, price bands, breakdowns by city and space type, minimum rental hours, and common services and equipment.',
    {
      city: z.string().max(40).optional().describe('Optional city, e.g. "台中市" or "Taichung".'),
    },
    async (args, reply) => {
      const all = await provider.listSpaces();
      const city = args.city;
      const spaces = city ? all.filter((s) => cityMatches(s.city, city)) : all;
      if (spaces.length === 0) {
        return reply.ok({
          publicSpaces: 0,
          citiesWithSpaces: knownCities(all.map((s) => s.city), args.locale),
          links: links.page('/spaces'),
        });
      }
      return reply.ok({
        scope: city ? cityLabel(spaces[0]!.city, args.locale) : args.locale === 'en' ? 'All of Taiwan' : '全台',
        ...priceOverview(spaces, args.locale, links),
        links: links.page('/spaces'),
      });
    },
  );

  tool(
    'get_brand_facts',
    'About SoloBeauté',
    'Explain what SoloBeauté is and how workspace rental works. Includes the official website and a summary of available listings. Use this for questions such as "What is SoloBeauté?"',
    {},
    async (args, reply) => {
      const [spaces, beauticians] = await Promise.all([provider.listSpaces(), provider.listBeauticians()]);
      const rates = spaces.flatMap((s) => (s.hourlyRate !== null ? [s.hourlyRate] : []));
      const en = args.locale === 'en';
      return reply.ok({
        name: 'SoloBeauté',
        summary: en
          ? 'SoloBeauté is a Taiwanese beauty marketplace app for iOS and Android. Hosts offer equipped beauty workspaces, and independent beauty professionals rent them by the hour.'
          : 'SoloBeauté 是台灣的美業市集 App，提供 iOS 和 Android 版本。屋主提供設備齊全的美業空間，獨立美業職人可按小時租用。',
        facts: en
          ? [
              'Hosts list workspaces with rental prices and equipment.',
              'Beauty professionals send hourly rental requests in the SoloBeauté app; hosts confirm the requests.',
              'Beauty professionals can publish profiles showing their services and portfolio.',
              "Clients contact beauty professionals through the professionals' own channels.",
            ]
          : [
              '屋主在 SoloBeauté 刊登美業空間，標示租金和設備。',
              '美業職人在 App 內按小時向屋主申請租用空間，由屋主確認。',
              '美業職人可以建立品牌頁，展示服務項目和作品。',
              '客人透過美業職人自己的管道聯繫。',
            ],
        consumerBookingOpen: false,
        liveCounts: {
          publicSpaces: spaces.length,
          citiesWithSpaces: new Set(spaces.map((s) => s.city)).size,
          hourlyRateRange: rates.length ? { currency: 'TWD', min: Math.min(...rates), max: Math.max(...rates) } : null,
          publicBeauticianPages: beauticians.length,
        },
        officialAccounts: { website: SITE_URL },
        pages: { spaces: links.page('/spaces').canonical, about: links.page('/about').canonical },
        links: links.page('/about'),
      });
    },
  );

  return server;
}
