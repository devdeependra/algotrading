/**
 * Minimal token bucket so an adapter stays inside its broker's published
 * limits (Dhan: 5 data requests/s, 1 quote request/s). Callers `await
 * bucket.take()` before each request. No dependency, no timers left running.
 */
export class TokenBucket {
  private tokens: number;
  private last: number;

  constructor(
    private readonly capacity: number,
    private readonly refillPerSecond: number,
    private readonly now: () => number = Date.now,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {
    if (capacity < 1 || refillPerSecond <= 0) throw new Error('TokenBucket needs capacity >= 1 and refill > 0');
    this.tokens = capacity;
    this.last = now();
  }

  private refill(): void {
    const t = this.now();
    const elapsed = (t - this.last) / 1000;
    if (elapsed > 0) {
      this.tokens = Math.min(this.capacity, this.tokens + elapsed * this.refillPerSecond);
      this.last = t;
    }
  }

  async take(): Promise<void> {
    this.refill();
    while (this.tokens < 1) {
      const deficit = 1 - this.tokens;
      await this.sleep(Math.ceil((deficit / this.refillPerSecond) * 1000));
      this.refill();
    }
    this.tokens -= 1;
  }
}
