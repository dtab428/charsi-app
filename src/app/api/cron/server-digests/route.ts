import { cronGuard, dbErrorResponse, noStore } from "@/lib/market-guard";
import { generateDueDigests } from "@/lib/server-digest";

/**
 * Daily server-digest generation (spec §27, slice 24), called by
 * Vercel Cron with `Authorization: Bearer <CRON_SECRET>`.
 *
 * One run covers every enabled server: yesterday's daily digest;
 * on Mondays the weekly digest for last week; on the 1st the monthly
 * digest for last month. Generation is idempotent (the UNIQUE on
 * server_digests), so a re-run is a no-op read. One bad server never
 * fails the run — its error is counted and reported.
 *
 * Until CRON_SECRET is set, cronGuard answers 503; until migration
 * 032 is applied, generation builds digests but stores nothing (the
 * page still renders them from the on-demand backfill once the
 * migration lands).
 */

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const blocked = cronGuard(request);
  if (blocked) return blocked;
  try {
    const result = await generateDueDigests(new Date());
    return Response.json({ ok: true, ...result }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
