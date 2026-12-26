/**
 * The Discord pull's time budget (Dec 25, 2026): Vercel kills the
 * function at 300s; a run that dies mid-flight leaves its row on "run
 * started" with no completion (Dec 25, the 04:11:55 pull). Stop
 * starting new work at 240s so the run always finishes its row:
 * unprocessed messages retry on the next run, and the row says the run
 * was partial instead of vanishing.
 *
 * This lives here, not in the cron route module: Next.js route files
 * may only export handlers and segment config — any other export
 * (these were in route.ts) breaks the generated route types
 * (.next/types) with TS2344 and fails the production build's type
 * check. The route and its test import from here instead.
 */
export const PULL_TIME_BUDGET_MS = 240_000;

/** Pure: has this run spent its time budget? The route checks it between messages, channels, and backfills. */
export function pullBudgetExceeded(startedAt: number, now: number, budgetMs: number = PULL_TIME_BUDGET_MS): boolean {
  return now - startedAt > budgetMs;
}
