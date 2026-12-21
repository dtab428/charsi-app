import { dbErrorResponse, guardAuthed, guardWrite, noStore, readBody } from "@/lib/market-guard";
import { getAlertChannel, getAlertSettings, parseAlertChannel, setAlertChannel, setAlertsEnabled, upsertAlertSettings, validateAlertEmail, type AlertChannel, type AlertSettings } from "@/lib/favorites-store";

/**
 * The signed-in user's alert settings. Discord sign-in carries no
 * email, so the user opts in by typing one on the account page.
 * GET returns { email, enabled, channel } or null when nothing is saved
 * yet. Channel is 'email' until migration 010 is applied (see
 * getAlertChannel) — the email save never depends on it.
 */
export async function GET(request: Request) {
  const guard = await guardAuthed(request, "alerts-email");
  if ("response" in guard) return guard.response;
  try {
    const settings = await getAlertSettings(guard.user.id);
    if (!settings) return Response.json(null, { headers: noStore });
    return Response.json({ ...settings, channel: await getAlertChannel(guard.user.id) }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}

/**
 * POST { email, enabled?, channel? } saves (or updates) the alert
 * settings; enabled defaults to true. POST { enabled: false } turns
 * alerts off without changing the saved email, and needs an email saved
 * already. Channel is optional — when given it must be 'email',
 * 'discord', or 'both' — and a missing migration 010 column never
 * blocks the email save: the user just stays on email.
 */
export async function POST(request: Request) {
  const guard = await guardWrite(request, "alerts-email");
  if ("response" in guard) return guard.response;
  const body = await readBody(request);
  if (!body) return Response.json({ error: "Send an email address." }, { status: 400, headers: noStore });
  const channel: AlertChannel | null = body.channel === undefined ? null : parseAlertChannel(body.channel);
  if (body.channel !== undefined && !channel) {
    return Response.json({ error: "Channel must be email, discord, or both." }, { status: 400, headers: noStore });
  }
  try {
    let settings: AlertSettings;
    if (body.enabled === false && body.email === undefined) {
      const updated = await setAlertsEnabled(guard.user.id, false);
      if (!updated) return Response.json({ error: "No alert email saved yet." }, { status: 400, headers: noStore });
      settings = updated;
    } else {
      const email = validateAlertEmail(body.email);
      if (!email) return Response.json({ error: "Enter a valid email address." }, { status: 400, headers: noStore });
      settings = await upsertAlertSettings(guard.user.id, email, body.enabled !== false);
    }
    if (!channel) return Response.json(settings, { headers: noStore });
    const channelSaved = await setAlertChannel(guard.user.id, channel);
    return Response.json({ ...settings, channel: channelSaved ? channel : "email", channelSaved }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
