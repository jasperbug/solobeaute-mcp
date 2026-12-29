export type RateLimitResult = { ok: true } | { ok: false; retryAfterSeconds: number };

interface Window {
  start: number;
  count: number;
}

export interface RateLimitOptions {
  perClient?: number;
  global?: number;
  windowMs?: number;
  maxClients?: number;
  now?: () => number;
}

/** Fixed-window limiter for a single process. Use a shared store when running multiple instances. */
export class RateLimiter {
  private readonly clients = new Map<string, Window>();
  private globalWindow: Window;
  private readonly perClient: number;
  private readonly global: number;
  private readonly windowMs: number;
  private readonly maxClients: number;
  private readonly now: () => number;

  constructor(options: RateLimitOptions = {}) {
    this.perClient = options.perClient ?? 60;
    this.global = options.global ?? 300;
    this.windowMs = options.windowMs ?? 60_000;
    this.maxClients = options.maxClients ?? 5_000;
    this.now = options.now ?? Date.now;
    for (const n of [this.perClient, this.global, this.windowMs, this.maxClients]) {
      if (!Number.isSafeInteger(n) || n <= 0) throw new Error('Rate limits must be positive integers');
    }
    this.globalWindow = { start: this.now(), count: 0 };
  }

  check(client: string): RateLimitResult {
    const now = this.now();
    if (now - this.globalWindow.start >= this.windowMs) this.globalWindow = { start: now, count: 0 };
    if (this.globalWindow.count >= this.global) return this.blocked(this.globalWindow, now);
    this.globalWindow.count += 1;

    let window = this.clients.get(client);
    if (window && now - window.start >= this.windowMs) {
      this.clients.delete(client);
      window = undefined;
    }
    if (!window) {
      if (this.clients.size >= this.maxClients) {
        for (const [key, value] of this.clients) {
          if (now - value.start >= this.windowMs) this.clients.delete(key);
        }
        // Fail closed rather than evicting an active client's counter.
        if (this.clients.size >= this.maxClients) return this.blocked(this.globalWindow, now);
      }
      window = { start: now, count: 0 };
      this.clients.set(client, window);
    }
    if (window.count >= this.perClient) return this.blocked(window, now);
    window.count += 1;
    return { ok: true };
  }

  private blocked(window: Window, now: number): RateLimitResult {
    return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((window.start + this.windowMs - now) / 1000)) };
  }
}
