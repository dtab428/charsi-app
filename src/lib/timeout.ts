/**
 * Bounded waits. Every external call in the Discord bot's deferred
 * commands must go through one of these, because a single unbounded
 * await anywhere in the chain leaves the user stuck on "Thinking":
 * on 2026-12-21 a /ask hung forever after the deferred ack, and the
 * Vercel logs showed only the pg SSL warning — the Neon DB query in
 * getLatestSold has no timeout at all (see src/lib/db.ts).
 *
 * withTimeout only bounds the *wait*: the underlying promise keeps
 * running in the background (it cannot be cancelled), so callers must
 * still make the underlying call bounded too (pool timeouts in db.ts,
 * AbortSignal.timeout on fetches) to avoid leaking work.
 */

export class TimeoutError extends Error {
  readonly label: string;
  readonly ms: number;

  constructor(label: string, ms: number) {
    super(`${label} timed out after ${ms}ms`);
    this.name = "TimeoutError";
    this.label = label;
    this.ms = ms;
  }
}

/**
 * Race `work` against a timer. Resolves/rejects with whatever `work`
 * does if it finishes first; rejects with a TimeoutError otherwise.
 * The timer is always cleared, so a fast `work` leaves no handle
 * behind to keep a serverless function alive.
 */
export async function withTimeout<T>(work: Promise<T>, ms: number, label = "operation"): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new TimeoutError(label, ms)), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
