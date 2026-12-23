import { REFERRER_COOKIE } from "@/lib/referrals";

/**
 * Referral landing (slice 15, spec §16.3): /r/<sellerId> remembers
 * who shared the link, then lands on the marketplace. The cookie lives
 * 30 days; checkout reads it and records the referrer on the order.
 * The code is the seller's Discord user id — the same single identity
 * as everywhere else, already public on their listings.
 */
export async function GET(request: Request, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const referrer = (code ?? "").trim().slice(0, 128);
  const url = new URL("/listings", request.url);
  const response = Response.redirect(url, 302);
  if (referrer) {
    response.headers.set("set-cookie", `${REFERRER_COOKIE}=${encodeURIComponent(referrer)}; Path=/; Max-Age=2592000; SameSite=Lax`);
  }
  return response;
}
