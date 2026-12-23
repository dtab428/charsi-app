import { DatabaseUnavailableError } from "@/lib/db";
import { cronGuard, noStore } from "@/lib/market-guard";
import { retryWebhookDeliveries } from "@/lib/charsi-webhooks";

/**
 * Webhook delivery retry sweep (slice 16, spec §16.3). Daily cron —
 * Vercel Hobby runs at most one cron a day per route, so the sweep
 * runs at 12:00 UTC. Retries due deliveries (failed, under 3
 * attempts, retry time passed) with the same 5-min / 30-min backoff
 * as the immediate attempt. One bad endpoint never stops the sweep.
 */
export async function GET(request: Request) {
  const guard = cronGuard(request);
  if (guard) return guard;
  try {
    const result = await retryWebhookDeliveries();
    return Response.json({ ok: true, ...result }, { headers: noStore });
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) {
      return Response.json({ error: error.message, unconfigured: true }, { status: 503, headers: noStore });
    }
    return Response.json({ error: "Webhook retry sweep failed." }, { status: 500, headers: noStore });
  }
}
