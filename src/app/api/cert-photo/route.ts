import { asCertNumber, certLookupUrl } from "@/lib/cert";
import { guardRead, noStore } from "@/lib/market-guard";
import { fetchPsaCertImage } from "@/lib/psa-cert";

export const runtime = "nodejs";

/**
 * GET /api/cert-photo?company=PSA&cert=12345678 — the official slab
 * photo for one cert, fetched live from the PSA Cert API.
 *
 * Terms: PSA Data is never cached (portal §4(b)(viii), §5) — the
 * response is `no-store` and the browser fetch uses `cache:
 * "no-store"`; nothing here is stored in the DB or passed to an LLM.
 * Without PSA_CERT_API_KEY (not set in Vercel yet — the live spike
 * has not run, and no key goes in until one succeeds) this answers
 * 404 and the UI falls back to the catalog picture. A cert whose
 * `imaging` section carries no photo answers 404 the same way.
 */
export async function GET(request: Request) {
  const checked = await guardRead(request, "cert-photo");
  if ("response" in checked) return checked.response;
  const url = new URL(request.url);
  const company = (url.searchParams.get("company") ?? "").trim().toUpperCase();
  const cert = asCertNumber(url.searchParams.get("cert") ?? "", company);
  if (company !== "PSA" || !cert) {
    return Response.json({ error: "Only PSA cert photos are supported — pass company=PSA and a PSA cert number." }, { status: 400, headers: noStore });
  }
  const imageUrl = await fetchPsaCertImage(cert);
  if (!imageUrl) {
    return Response.json({ error: "No slab photo from PSA for this cert." }, { status: 404, headers: noStore });
  }
  return Response.json({ imageUrl, lookupUrl: certLookupUrl("PSA", cert) }, { headers: noStore });
}
