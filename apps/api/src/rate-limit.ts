export interface RateLimitConfig {
  maxTurnsPerIpPerHour: number;
  maxGlobalTurnsPerDay: number;
  now?: () => number;
}

export interface RateLimitCheck {
  allowed: boolean;
  retryAfterSeconds?: number;
  reason?: string;
}

/**
 * Lightweight stateless in-memory sliding-window rate limiter protecting shared server-side Gemini quota.
 * Requests carrying a user-supplied BYOK key bypass shared quota checks cleanly.
 */
export class SharedQuotaLimiter {
  private readonly maxPerIpHour: number;
  private readonly maxGlobalDay: number;
  private readonly now: () => number;
  private readonly ipWindows = new Map<string, number[]>();
  private globalWindow: number[] = [];

  constructor(config: Partial<RateLimitConfig> = {}) {
    this.maxPerIpHour = config.maxTurnsPerIpPerHour ?? 60;
    this.maxGlobalDay = config.maxGlobalTurnsPerDay ?? 1200;
    this.now = config.now ?? (() => Date.now());
  }

  consume(clientIp: string, units = 1): RateLimitCheck {
    const nowMs = this.now();
    const hourCutoff = nowMs - 3_600_000;
    const dayCutoff = nowMs - 86_400_000;

    this.globalWindow = this.globalWindow.filter((ts) => ts > dayCutoff);
    if (this.globalWindow.length + units > this.maxGlobalDay) {
      return {
        allowed: false,
        retryAfterSeconds: 300,
        reason:
          'Shared daily demo quota reached. Supply your own Google AI Studio key via the BYOK button for unlimited live runs.',
      };
    }

    const existing = (this.ipWindows.get(clientIp) ?? []).filter((ts) => ts > hourCutoff);
    if (existing.length + units > this.maxPerIpHour) {
      const oldest = existing[0] ?? nowMs;
      const retryAfterSeconds = Math.max(15, Math.ceil((oldest + 3_600_000 - nowMs) / 1000));
      return {
        allowed: false,
        retryAfterSeconds,
        reason: `Per-IP hourly demo limit reached (${this.maxPerIpHour} turns/hr). Wait ${retryAfterSeconds}s or use your own Gemini API key via BYOK.`,
      };
    }

    for (let i = 0; i < units; i++) {
      existing.push(nowMs);
      this.globalWindow.push(nowMs);
    }
    this.ipWindows.set(clientIp, existing);
    return { allowed: true };
  }
}
