import { dbErrorResponse, guardAuthed, guardWrite, noStore, readBody } from "@/lib/market-guard";
import {
  connectAccount,
  getConnectedAccount,
  listConnectedAccounts,
  normalizeHandle,
  SOCIAL_PROVIDERS,
  unlinkAccount,
  type SocialProvider,
} from "@/lib/social-accounts";

export const dynamic = "force-dynamic";

function isProvider(value: unknown): value is SocialProvider {
  return typeof value === "string" && SOCIAL_PROVIDERS.some((p) => p.id === value);
}

/**
 * Connected social accounts (spec §36.2): GET lists the caller's own
 * connections; POST starts one (handle normalized, claim code issued);
 * DELETE removes one. No OAuth tokens are stored anywhere in Phase 1 —
 * verification is a public claim code, reviewed by Dan where no public
 * read exists.
 */
export async function GET(request: Request) {
  const checked = await guardAuthed(request, "connected-accounts");
  if ("response" in checked) return checked.response;
  try {
    const accounts = await listConnectedAccounts(checked.user.id);
    return Response.json({ accounts }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}

export async function POST(request: Request) {
  const checked = await guardWrite(request, "connected-accounts");
  if ("response" in checked) return checked.response;
  const body = await readBody(request);
  if (!body || !isProvider(body.provider) || typeof body.handle !== "string") {
    return Response.json({ error: "Send { provider, handle }." }, { status: 400, headers: noStore });
  }
  const handle = normalizeHandle(body.provider, body.handle);
  if (!handle) {
    return Response.json({ error: `That doesn't look like a ${body.provider} handle.` }, { status: 400, headers: noStore });
  }
  try {
    const result = await connectAccount(checked.user.id, body.provider, handle);
    if ("error" in result) return Response.json({ error: result.error }, { status: 409, headers: noStore });
    return Response.json({ account: result.account }, { status: 201, headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}

export async function DELETE(request: Request) {
  const checked = await guardWrite(request, "connected-accounts");
  if ("response" in checked) return checked.response;
  const body = await readBody(request);
  if (!body || !isProvider(body.provider) || typeof body.handle !== "string") {
    return Response.json({ error: "Send { provider, handle }." }, { status: 400, headers: noStore });
  }
  try {
    const handle = normalizeHandle(body.provider, body.handle);
    if (!handle) return Response.json({ error: `That doesn't look like a ${body.provider} handle.` }, { status: 400, headers: noStore });
    const account = await getConnectedAccount(checked.user.id, body.provider, handle);
    if (!account) return Response.json({ error: "No such connected account." }, { status: 404, headers: noStore });
    const removed = await unlinkAccount(checked.user.id, account.id);
    if (!removed) return Response.json({ error: "No such connected account." }, { status: 404, headers: noStore });
    return Response.json({ ok: true }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
