import { describe, expect, it, vi } from 'vitest';
import { freeSlotsForDay, resolveAvailabilityRange, taipeiNow } from '../src/availability.js';
import { withCache } from '../src/cache.js';
import { DEMO_SPACE_IDS, MockMarketplaceProvider } from '../src/providers/mock.js';
import { RateLimiter } from '../src/rate-limit.js';
import type { AvailabilityDay } from '../src/types.js';

const now = () => new Date('2026-12-29T02:00:00Z');

describe('mock provider', () => {
  const provider = new MockMarketplaceProvider(now);

  it('contains unique, clearly fictional records', async () => {
    const spaces = await provider.listSpaces();
    const people = await provider.listBeauticians();
    expect(new Set(spaces.map((s) => s.id)).size).toBe(spaces.length);
    expect(spaces.every((s) => s.title.startsWith('Demo Studio'))).toBe(true);
    expect(people.every((p) => p.displayName.startsWith('Demo Professional'))).toBe(true);
    for (const person of people) {
      expect((await provider.getBeautician(person.slug!))?.beautician.id).toBe(person.id);
    }
  });

  it('returns copies so callers cannot change stored data', async () => {
    const first = await provider.getSpace(DEMO_SPACE_IDS[0]!);
    first!.title = 'Changed';
    expect((await provider.getSpace(DEMO_SPACE_IDS[0]!))?.title).toContain('Demo Studio A');
  });

  it('handles missing spaces, closed days and invalid ranges', async () => {
    expect(await provider.getSpace('missing')).toBeNull();
    expect(await provider.getBeautician('missing')).toBeNull();
    expect(await provider.getAvailability('missing', '2026-12-29', '2026-12-29')).toEqual({ kind: 'not_found' });
    expect(await provider.getAvailability(DEMO_SPACE_IDS[0]!, '2027-03-01', '2027-03-01')).toEqual({ kind: 'invalid_range' });

    const sunday = await provider.getAvailability(DEMO_SPACE_IDS[2]!, '2027-01-03', '2027-01-03');
    expect(sunday.kind).toBe('ok');
    if (sunday.kind === 'ok') expect(sunday.days[0]?.isOpen).toBe(false);
  });
});

describe('availability calculation', () => {
  const day: AvailabilityDay = {
    date: '2026-12-29',
    isOpen: true,
    openTime: '10:00',
    closeTime: '20:00',
    bookedSlots: [
      { startTime: '12:00', endTime: '14:00' },
      { startTime: '13:00', endTime: '15:00' },
    ],
    blockedSlots: [{ startTime: '16:00', endTime: '17:00' }],
  };

  it('subtracts overlapping occupied intervals and drops short gaps', () => {
    expect(freeSlotsForDay(day, 2, { date: '2026-12-29', minutes: 0 })).toEqual([
      { startTime: '10:00', endTime: '12:00' },
      { startTime: '17:00', endTime: '20:00' },
    ]);
  });

  it('rounds the current time up and removes past days', () => {
    expect(freeSlotsForDay(day, 2, { date: '2026-12-29', minutes: 10 * 60 + 5 })).toEqual([
      { startTime: '17:00', endTime: '20:00' },
    ]);
    expect(freeSlotsForDay(day, 2, { date: '2026-12-30', minutes: 0 })).toEqual([]);
  });

  it('fails closed on malformed provider times', () => {
    const broken = { ...day, bookedSlots: [{ startTime: 'bad', endTime: '14:00' }] };
    expect(() => freeSlotsForDay(broken, 2, { date: '2026-12-29', minutes: 0 })).toThrow();
  });

  it('uses Taipei time across the UTC date boundary', () => {
    const instant = new Date('2026-12-29T16:30:00Z');
    expect(taipeiNow(instant)).toEqual({ date: '2026-12-30', minutes: 30 });
  });

  it('clamps the default end date to the advance limit', () => {
    expect(resolveAvailabilityRange({ from: '2027-01-28' }, now())).toEqual({
      from: '2027-01-28',
      to: '2027-01-28',
    });
  });
});

describe('cache and rate limiter', () => {
  it('deduplicates concurrent loads, expires entries and does not cache errors', async () => {
    let time = 0;
    const provider = new MockMarketplaceProvider(now);
    const spy = vi.spyOn(provider, 'listSpaces');
    const cached = withCache(provider, 1000, 10, () => time);
    await Promise.all([cached.listSpaces(), cached.listSpaces()]);
    expect(spy).toHaveBeenCalledTimes(1);

    time = 1001;
    spy.mockRejectedValueOnce(new Error('temporary'));
    await expect(cached.listSpaces()).rejects.toThrow('temporary');
    expect(await cached.listSpaces()).toHaveLength(8);
    expect(spy).toHaveBeenCalledTimes(3);
  });

  it('enforces per-client and global limits and resets windows', () => {
    let time = 0;
    const limiter = new RateLimiter({ perClient: 2, global: 4, now: () => time });
    expect(limiter.check('a').ok).toBe(true);
    expect(limiter.check('a').ok).toBe(true);
    expect(limiter.check('a')).toEqual({ ok: false, retryAfterSeconds: 60 });
    expect(limiter.check('b').ok).toBe(true);
    expect(limiter.check('c').ok).toBe(false);
    time = 60_000;
    expect(limiter.check('a').ok).toBe(true);
  });
});
