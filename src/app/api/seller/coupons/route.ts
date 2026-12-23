import { dbErrorResponse, guardAuthed, noStore, readBody } from "@/lib/market-guard";
import { createCoupon, getCouponForSeller, listCouponsForSeller, validateCouponInput, type CouponKind } from "@/lib/coupons";

/**
 * The seller's coupons (slice 15, spec §16.3). GET lists the caller's
 * own coupons; POST creates one. POST body: { code, kind: "percent" |
 * "fixed", amount, expiresAt?, usageLimit? } — amount is a whole
 * percent (1–100) for percent coupons, cents for fixed ones. The
 * coupon belongs to the caller and only ever discounts their own
 * listings at checkout.
 */
export async function GET(request: Request) {
  const checked = await guardAuthed(request, "seller-coupons");
  if ("response" in checked) return checked.response;
  try {
    return Response.json({ coupons: await listCouponsForSeller(checked.user.id) }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}

export async function POST(request: Request) {
  const checked = await guardAuthed(request, "seller-coupons");
  if ("response" in checked) return checked.response;
  const input = await readBody(request);
  const code = typeof input?.code === "string" ? input.code : "";
  const kind = input?.kind === "percent" || input?.kind === "fixed" ? (input.kind as CouponKind) : null;
  const amount = typeof input?.amount === "number" ? input.amount : Number(input?.amount ?? NaN);
  const expiresAt = typeof input?.expiresAt === "string" && input.expiresAt.trim() ? input.expiresAt : null;
  const usageLimit = input?.usageLimit === null || input?.usageLimit === undefined || input?.usageLimit === "" ? null : Number(input.usageLimit);
  if (!kind) return Response.json({ error: "Pick percent off or a fixed amount off." }, { status: 400 });
  const validation = validateCouponInput({ code, kind, amount, expiresAt, usageLimit });
  if (validation) return Response.json({ error: validation }, { status: 400 });
  try {
    const created = await createCoupon(checked.user.id, { code, kind, amount, expiresAt, usageLimit });
    if (created) return Response.json({ coupon: created }, { status: 201, headers: noStore });
    // Null is either a duplicate code or migration 023 not applied.
    if (await getCouponForSeller(checked.user.id, code)) {
      return Response.json({ error: "You already have a coupon with that code." }, { status: 409 });
    }
    return Response.json(
      { error: "Coupons aren’t set up yet. Apply db/migrations/023_slice15_seller_analytics.sql in the Neon SQL Editor, then redeploy.", unconfigured: true },
      { status: 503 },
    );
  } catch (error) {
    // The route validated first, so a validation throw from
    // createCoupon cannot happen here; anything else is a database
    // error and gets the plain 503.
    return dbErrorResponse(error);
  }
}
