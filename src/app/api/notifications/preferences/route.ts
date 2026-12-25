import { dbErrorResponse, guardAuthed, noStore, readBody } from "@/lib/market-guard";
import {
  getNotificationPreferences,
  saveNotificationPreferences,
  type NotificationPreferences,
} from "@/lib/notifications";
import { parseDigestCadence } from "@/lib/wishlist-digest";

/**
 * Per-user notification channel toggles (slice 22, spec §25). Discord
 * DM is ON by default; email, browser push and SMS are opt-in. SMS has
 * no sender yet — the settings form keeps its toggle disabled until
 * one exists, so nothing here can turn on a channel that can't deliver.
 */
export async function GET(request: Request) {
  const checked = await guardAuthed(request, "notifications");
  if ("response" in checked) return checked.response;
  try {
    const preferences = await getNotificationPreferences(checked.user.id);
    return Response.json({ preferences }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}

const EVENT_TYPES = [
  "offer_received",
  "offer_accepted",
  "offer_declined",
  "outbid",
  "bid_received",
  "sale_completed",
  "order_shipped",
  "ticket_reply",
  "ticket_assigned",
  "ticket_closed",
  "favorite_listing",
  "favorite_sale",
  "saved_search_listing",
  "saved_search_sale",
];

export async function POST(request: Request) {
  const checked = await guardAuthed(request, "notifications");
  if ("response" in checked) return checked.response;
  const input = await readBody(request);
  if (!input) return Response.json({ error: "That wasn’t readable." }, { status: 400 });
  const prefs: NotificationPreferences = {
    discordDm: input.discordDm !== false,
    email: input.email === true,
    // Browser push is wired in slice 22 part 2 (web-push). Until the
    // subscription plumbing lands, saving push: true would promise a
    // channel that can't deliver — the form never sends it, and the
    // API refuses it here too.
    push: false,
    // SMS has no sender yet — same rule as push.
    sms: false,
    mutedTypes: Array.isArray(input.mutedTypes) ? input.mutedTypes.filter((type): type is string => typeof type === "string" && EVENT_TYPES.includes(type)) : [],
    // Wishlist digest (Dec 25, ~03:34am): opt-in, off unless the
    // caller explicitly asks for it. Last-sent is never accepted
    // from the caller — the save preserves what is stored.
    digestEnabled: input.digestEnabled === true,
    digestCadence: parseDigestCadence(input.digestCadence),
    digestLastSentAt: null,
  };
  try {
    const saved = await saveNotificationPreferences(checked.user.id, prefs);
    if (!saved) return Response.json({ error: "Notifications aren’t set up yet — migration 035 hasn’t been applied.", unconfigured: true }, { status: 503 });
    return Response.json({ preferences: saved }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
