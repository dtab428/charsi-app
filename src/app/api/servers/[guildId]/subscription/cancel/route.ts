import { NextResponse } from "next/server";
import { getGuildConfig } from "@/lib/guild-config";
import { appOrigin, currentUser } from "@/lib/session";
import { cancelServerSubscription, StripeNotTestModeError } from "@/lib/server-subscription";
import { stripeStatus } from "@/lib/stripe";

/**
 * POST /api/servers/[guildId]/subscription/cancel — cancel the $19/month
 * server plan at the end of its current paid period (migration 039,
 * Dec 25, 2026 — Dan: the owner must be able to cancel, and the cancel
 * must say plainly what happens next).
 *
 * What happens: the storefront stays live until the end of the current
 * paid period, then it goes inactive; the $19/month never bills again
 * after that. This is NOT "remove server" — unenlisting ends the plan
 * at once and the storefront goes dark immediately; cancelling keeps
 * paid access until period end. The settings page shows the confirm
 * step with those words before this route is ever called.
 *
 * Guards: signed in, caller owns the server, server is enlisted.
 * A pilot has no paid plan to cancel; an already-cancelled plan can't
 * cancel again; an already-canceling plan returns its stored end date
 * (idempotent). When a Stripe subscription id is on file, the cancel
 * goes through Stripe's cancel_at_period_end in TEST MODE ONLY — the
 * same guard as creation — so outside test mode the route refuses
 * rather than letting local state diverge from a still-charging
 * subscription. The Stripe Billing Portal is the documented next step
 * for live: a hosted page the owner opens from settings that calls
 * this same cancel. No live payments in the pilot.
 */
export async function POST(request: Request, { params }: { params: Promise<{ guildId: string }> }) {
  const { guildId } = await params;
  const origin = appOrigin(request);
  const user = await currentUser();
  const wantsJson = (request.headers.get("accept") ?? "").includes("application/json");
  const settingsUrl = (query: Record<string, string>) => {
    const url = new URL(`/servers/${guildId}/settings`, origin);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
    return url;
  };
  const fail = (status: number, message: string) => {
    if (wantsJson) return NextResponse.json({ ok: false, error: message }, { status });
    return NextResponse.redirect(settingsUrl({ error: message }), 303);
  };
  if (!user) return fail(401, "Sign in with Discord first.");

  const config = await getGuildConfig(guildId).catch(() => null);
  if (!config || !config.enabled) return fail(404, "That server is not enlisted on Charsi yet.");
  if (config.ownerId !== user.id) return fail(403, "Only the server owner can cancel its plan.");

  try {
    const result = await cancelServerSubscription({ guildId });
    if (!result.ok) {
      const message =
        result.reason === "no-plan"
          ? "This server is still on its free 30-day pilot — there is no paid plan to cancel yet."
          : result.reason === "already-cancelled"
            ? "This plan is already cancelled."
            : result.reason === "not-found"
              ? "That server is not enlisted on Charsi yet."
              : "The plan database is not set up yet — cancelling is not available until the migration is applied.";
      return fail(result.reason === "not-setup" ? 503 : 409, message);
    }
    if (wantsJson) {
      return NextResponse.json({
        ok: true,
        alreadyCanceling: result.alreadyCanceling,
        status: "canceling",
        cancelAt: result.cancelAt ? result.cancelAt.toISOString() : null,
        guildId,
      });
    }
    return NextResponse.redirect(settingsUrl({ cancelled: "1" }), 303);
  } catch (error) {
    if (error instanceof StripeNotTestModeError) {
      const status = stripeStatus();
      return fail(503, `${error.message} (Stripe here: ${status}.)`);
    }
    return fail(500, "Could not cancel the plan. Your storefront stays live — try again, or set it up from Preview.");
  }
}
