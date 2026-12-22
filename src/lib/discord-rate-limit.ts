/**
 * Per-user rate limiting for Discord commands (slice 5). The HTTP
 * `limited()` helper in rate-limit.ts keys by client IP, which is
 * useless here — every Discord interaction arrives from Discord's
 * servers, and the caller that matters is the Discord user id. This
 * limiter keys by user + command instead, in memory: one process,
 * one map, no new infra. A busy server's users each get their own
 * budget, so one spammer never throttles anyone else.
 *
 * Limits are deliberately generous (a human tapping buttons will not
 * hit them) and the check is cheap — it runs before any lookup or
 * store write, so a limited user costs nothing.
 */

/** Max mutating Discord commands (watch/favorite/alerts/…) per user per minute. */
export const DISCORD_USER_LIMIT = 20;
/** Window for DISCORD_USER_LIMIT, in milliseconds. */
export const DISCORD_USER_WINDOW_MS = 60_000;

type Bucket = { stamps: number[] };
const buckets = new Map<string, Bucket>();

/**
 * True when this user has used up their budget for this command in
 * the window — the caller replies with the slow-down message and does
 * no work. `now` is injectable so tests can move time without waiting.
 */
export function discordLimited(userId: string, command: string, now: number = Date.now()): boolean {
  const key = `${userId}:${command}`;
  const bucket = buckets.get(key) ?? { stamps: [] };
  const recent = bucket.stamps.filter((stamp) => now - stamp < DISCORD_USER_WINDOW_MS);
  if (recent.length >= DISCORD_USER_LIMIT) {
    buckets.set(key, { stamps: recent });
    return true;
  }
  recent.push(now);
  buckets.set(key, { stamps: recent });
  return false;
}

/** Test hook — drop every bucket. */
export function clearDiscordRateLimits(): void {
  buckets.clear();
}
