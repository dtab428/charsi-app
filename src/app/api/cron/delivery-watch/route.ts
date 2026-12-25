import { cronGuard, dbErrorResponse, noStore } from "@/lib/market-guard";
import { defaultDeliveryFlagStore, runDeliveryWatch } from "@/lib/delivery-watch";
import { appOrigin } from "@/lib/session";

/**
 * Vercel Cron: proactive late-order flagging (migration 036, Dec 25,
 * 2026 — Dan: "even a couple of days late is definitely too much").
 * Daily 10:00 UTC. For every shipped order: look up tracking, check
 * it against the carrier's delivery estimate (or days since shipped
 * when there is no estimate), flag it when late, and DM Dan, the
 * buyer and the seller once per flag. Flags surface in the admin
 * panel through getAtRiskOrders() — this route never renders them.
 *
 * The run reports itself honestly: migrationApplied false when
 * migration 036 is not applied yet, per-order failures counted, a
 * failed DM retried next run. Nothing here silently drops an order.
 * (Dan's standing rule, Dec 25 ~00:57am: never lose eyes on an
 * enlisted server — the same applies to orders: a dead watch must
 * say so, and the admin panel's cron-health list reads
 * getDeliveryWatchHealth() for exactly that.)
 */

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const blocked = cronGuard(request);
  if (blocked) return blocked;
  try {
    const result = await runDeliveryWatch(defaultDeliveryFlagStore, { origin: appOrigin(request) });
    return Response.json(result, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
