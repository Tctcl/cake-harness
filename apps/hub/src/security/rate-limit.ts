export interface RateLimitResult {
  readonly allowed: boolean;
  readonly retryAfterSeconds: number;
}

/**
 * In-memory per-IP sliding-window rate limiter for auth endpoints.
 */
export class IpRateLimiter {
  readonly #windowMs: number;
  readonly #maxAttempts: number;
  readonly #hits = new Map<string, number[]>();

  constructor(maxAttempts = 10, windowMs = 60_000) {
    this.#maxAttempts = maxAttempts;
    this.#windowMs = windowMs;
  }

  check(ip: string, now = Date.now()): RateLimitResult {
    const cutoff = now - this.#windowMs;
    const prev = this.#hits.get(ip) ?? [];
    const recent = prev.filter((ts) => ts > cutoff);
    if (recent.length >= this.#maxAttempts) {
      const oldest = recent[0] ?? now;
      const retryAfterMs = Math.max(1000, oldest + this.#windowMs - now);
      this.#hits.set(ip, recent);
      return {
        allowed: false,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
      };
    }
    recent.push(now);
    this.#hits.set(ip, recent);
    return { allowed: true, retryAfterSeconds: 0 };
  }

  reset(ip?: string): void {
    if (ip === undefined) {
      this.#hits.clear();
    } else {
      this.#hits.delete(ip);
    }
  }
}
