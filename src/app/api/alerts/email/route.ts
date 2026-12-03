import { dbErrorResponse, guardAuthed, guardWrite, noStore, readBody } from "@/lib/market-guard";
import { getAlertSettings, setAlertsEnabled, upsertAlertSettings, validateAlertEmail } from "@/lib/favorites-store";

/**
 * The signed-in user's alert email settings. Discord sign-in carries no
 * email, so the user opts in by typing one on the account page.
 * GET returns { email, enabled } or null when nothing is saved yet.
 */
export async function GET(request: Request) {
  const guard = await guardAuthed(request, "alerts-email");
  if ("response" in guard) return guard.response;
  try {
    return Response.json(await getAlertSettings(guard.user.id), { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}

/**
 * POST { email, enabled? } saves (or updates) the alert email; enabled
 * defaults to true. POST { enabled: false } turns alerts off without
 * changing the saved email, and needs an email saved already.
 */
export async function POST(request: Request) {
  const guard = await guardWrite(request, "alerts-email");
  if ("response" in guard) return guard.response;
  const body = await readBody(request);
  if (!body) return Response.json({ error: "Send an email address." }, { status: 400, headers: noStore });
  try {
    if (body.enabled === false && body.email === undefined) {
      const updated = await setAlertsEnabled(guard.user.id, false);
      if (!updated) return Response.json({ error: "No alert email saved yet." }, { status: 400, headers: noStore });
      return Response.json(updated, { headers: noStore });
    }
    const email = validateAlertEmail(body.email);
    if (!email) return Response.json({ error: "Enter a valid email address." }, { status: 400, headers: noStore });
    const settings = await upsertAlertSettings(guard.user.id, email, body.enabled !== false);
    return Response.json(settings, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
