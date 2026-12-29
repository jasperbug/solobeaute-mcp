import type { MarketplaceProvider } from './types.js';

interface Entry {
  promise: Promise<unknown>;
  expiresAt: number;
}

/** Optional bounded TTL cache. Concurrent requests for the same key share one load. */
export function withCache(provider: MarketplaceProvider, ttlMs = 60_000, maxEntries = 500, now = Date.now): MarketplaceProvider {
  const entries = new Map<string, Entry>();

  async function load<T>(key: unknown[], fn: () => Promise<T>): Promise<T> {
    const id = JSON.stringify(key);
    const existing = entries.get(id);
    if (existing && existing.expiresAt > now()) return structuredClone(await existing.promise) as T;
    if (existing) entries.delete(id);

    if (entries.size >= maxEntries) {
      for (const [k, entry] of entries) {
        if (entry.expiresAt <= now()) entries.delete(k);
      }
      if (entries.size >= maxEntries) {
        const oldest = entries.keys().next().value;
        if (oldest !== undefined) entries.delete(oldest);
      }
    }
    const entry: Entry = { promise: Promise.resolve().then(fn), expiresAt: now() + ttlMs };
    entries.set(id, entry);
    try {
      return structuredClone(await entry.promise) as T;
    } catch (error) {
      if (entries.get(id) === entry) entries.delete(id);
      throw error;
    }
  }

  return {
    listSpaces: () => load(['spaces'], () => provider.listSpaces()),
    getSpace: (id) => load(['space', id], () => provider.getSpace(id)),
    listBeauticians: () => load(['beauticians'], () => provider.listBeauticians()),
    getBeautician: (ref) => load(['beautician', ref], () => provider.getBeautician(ref)),
    getAvailability: (id, from, to) => load(['availability', id, from, to], () => provider.getAvailability(id, from, to)),
  };
}
