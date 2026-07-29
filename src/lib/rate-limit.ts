export type RateLimitResult = {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
};

type RateLimitBucket = {
  count: number;
  windowStartedAt: number;
};

export class MemoryRateLimiter {
  private readonly buckets = new Map<string, RateLimitBucket>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number
  ) {}

  check(key: string) {
    const now = Date.now();
    const bucket = this.buckets.get(key);

    if (!bucket || now - bucket.windowStartedAt >= this.windowMs) {
      this.buckets.set(key, {
        count: 1,
        windowStartedAt: now
      });

      return {
        allowed: true,
        remaining: Math.max(this.limit - 1, 0),
        retryAfterSeconds: 0
      } satisfies RateLimitResult;
    }

    if (bucket.count >= this.limit) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.max(Math.ceil((this.windowMs - (now - bucket.windowStartedAt)) / 1000), 1)
      } satisfies RateLimitResult;
    }

    bucket.count += 1;

    return {
      allowed: true,
      remaining: Math.max(this.limit - bucket.count, 0),
      retryAfterSeconds: 0
    } satisfies RateLimitResult;
  }
}
