import { NextResponse } from "next/server";
import { getGuildConfig } from "@/lib/guild-config";
import { appOrigin, currentUser } from "@/lib/session";
import { createServerSubscription, StripeNotTestModeError } from "@/lib/server-subscription";
import { stripeStatus } from "@/lib/stripe";

/**
 * POST /api/servers/[guildId]/subscription — set up the $19/month
 * server subscription (slice §35, spec §35 step 4). Creates a Stripe
 * customer + $19/month price + subscription with a 30-day trial
 * (the free pilot), in TEST MODE ONLY. The webhook records the state
 * Stripe reports; nothing here ever charges a card — the trial means
 * the first charge is 30 days out, and no live payments move until
 * the §17.4 dispute/chargeback design is decided.
 *
 * Guards: signed in, caller owns the server, server is enlisted.
 * Outside test mode (Stripe unconfigured, or "mismatched" on
 * Production until Dan narrows the test keys to Preview-only) the
 * route refuses with 503 and the pilot keeps running — the owner is
 * told to set the subscription up from Preview instead. Idempotent:
 * a server that already has a subscription returns it.
 */
export async function POST(request: Request, { params }: { params: Promise<{ guildId: string }> }) {
  const { guildId } = await params;
  const origin = appOrigin(request);
  const user = await currentUser();
  const wantsJson = (request.headers.get("accept") ?? "").includes("application/json");
  const fail = (status: number, message: string) => {
    if (wantsJson) return NextResponse.json({ ok: false, error: message }, { status });
    const url = new URL("/servers/join", origin);
    url.searchParams.set("step", "4");
    url.searchParams.set("guild", guildId);
    url.searchParams.set("error", message);
    return NextResponse.redirect(url, 303);
  };
  if (!user) return fail(401, "Sign in with Discord first.");

  const config = await getGuildConfig(guildId).catch(() => null);
  if (!config || !config.enabled) return fail(404, "That server is not enlisted on Charsi yet. Enlist it first, then set up the subscription.");
  if (config.ownerId !== user.id) return fail(403, "Only the server owner can set up its subscription.");

  try {
    const result = await createServerSubscription({ guildId, ownerId: user.id, guildName: config.name });
    if (wantsJson) {
      return NextResponse.json({ ok: true, created: result.created, subscriptionId: result.subscriptionId, guildId });
    }
    const url = new URL("/servers/join", origin);
    url.searchParams.set("step", "done");
    url.searchParams.set("guild", guildId);
    return NextResponse.redirect(url, 303);
  } catch (error) {
    if (error instanceof StripeNotTestModeError) {
      const status = stripeStatus();
      return fail(503, `${error.message} (Stripe here: ${status}.)`);
    }
    return fail(500, "Could not set up the subscription. Your 30-day pilot still runs — try again, or set it up from Preview.");
  }
}
