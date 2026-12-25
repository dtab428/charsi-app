import { dbErrorResponse, guardWrite, noStore, readBody } from "@/lib/market-guard";
import { getConnectedAccount, normalizeHandle, SOCIAL_PROVIDERS, verifyAccount, type SocialProvider } from "@/lib/social-accounts";

export const dynamic = "force-dynamic";

function isProvider(value: unknown): value is SocialProvider {
  return typeof value === "string" && SOCIAL_PROVIDERS.some((p) => p.id === value);
}

/**
 * POST { provider, handle } — checks the claim code for that account.
 * Reddit checks the profile description via the official API once
 * REDDIT_CLIENT_ID/SECRET exist; eBay only checks the public seller
 * page exists; X/Instagram/Facebook have no public read without keys,
 * so those claims return needs-review and wait on Dan.
 */
export async function POST(request: Request) {
  const checked = await guardWrite(request, "connected-accounts-verify");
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
    const account = await getConnectedAccount(checked.user.id, body.provider, handle);
    if (!account) return Response.json({ error: "That connected account isn't yours." }, { status: 404, headers: noStore });
    const result = await verifyAccount(checked.user.id, account.id);
    if ("error" in result) {
      const status = result.reason === "needs-review" ? 202 : result.reason === "code-not-found" ? 404 : 400;
      return Response.json({ error: result.error, reason: result.reason }, { status, headers: noStore });
    }
    return Response.json({ account: result }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
