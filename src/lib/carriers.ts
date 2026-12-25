/**
 * Carrier tracking + delivery estimates (Dec 25, 2026): the tracking
 * layer for pre-filled tickets and the delivery watch. One interface,
 * one honest answer shape — a carrier either answers or it doesn't,
 * and "no carrier lookup configured" is a real answer, never a
 * guessed status.
 *
 * How it works without keys: every provider is env-gated. With no
 * keys for a carrier, getTrackingStatus returns { status: "unknown",
 * source: "none" } — the ticket still shows the tracking number and
 * a link to the carrier's public tracking page, and the delivery
 * watch falls back to days-since-shipped. Nothing here invents a
 * delivery date or a tracking event.
 *
 * Keys needed for live lookups (none are set today; report them,
 * never invent them):
 * - USPS: USPS_CLIENT_ID + USPS_CLIENT_SECRET (OAuth2 client
 *   credentials, api.usps.com /tracking/v3). Legacy USPS_USER_ID
 *   (Web Tools API) is NOT supported — it was retired.
 * - UPS: UPS_CLIENT_ID + UPS_CLIENT_SECRET (OAuth2, onlinetools.ups.com
 *   /track/v1/details/{tracking}).
 * - FedEx: FEDEX_CLIENT_ID + FEDEX_CLIENT_SECRET (OAuth2,
 *   apis.fedex.com /track/v1/trackingnumbers).
 * Each provider caches its OAuth token in memory until expiry and
 * never throws — a carrier failure reads as "unknown", and the caller
 * decides what to tell the user.
 */

export type CarrierId = "usps" | "ups" | "fedex" | "unknown";

export type TrackingStatusValue = "unknown" | "in_transit" | "out_for_delivery" | "delivered" | "exception";

export type TrackingStatus = {
  status: TrackingStatusValue;
  /** Carrier's estimated delivery date (YYYY-MM-DD) when it gives one. Null otherwise — never guessed. */
  estimatedDelivery: string | null;
  /** The carrier's latest event text, when it gives one. */
  lastEvent: string | null;
  /** "carrier" when a live API answered, "none" when no lookup ran. */
  source: "carrier" | "none";
  /** Public tracking page for this number — works with no keys. */
  trackingUrl: string | null;
};

/** Pure: guess the carrier off the tracking number's shape. Best-effort — returns "unknown" when unsure. */
export function detectCarrier(trackingNumber: string | null | undefined): CarrierId {
  if (!trackingNumber) return "unknown";
  const value = trackingNumber.trim().toUpperCase().replace(/[\s-]/g, "");
  if (!value) return "unknown";
  // UPS: 1Z + 16 alphanumerics.
  if (/^1Z[0-9A-Z]{16}$/.test(value)) return "ups";
  // USPS: 22 digits (9400/9500/9200…), or 20 digits, or EC/CP + 9 digits + US.
  if (/^(94|95|92|93|91)\d{20}$/.test(value) || /^\d{20}$/.test(value) || /^(EC|CP|RA|CJ|LC)\d{9}US$/.test(value)) return "usps";
  // FedEx: 12, 15, or 20 digits (not matching a USPS prefix above).
  if (/^\d{12}$/.test(value) || /^\d{15}$/.test(value) || /^\d{20}$/.test(value)) return "fedex";
  return "unknown";
}

/** Pure: the carrier's public tracking page for a number — no keys needed, safe to show on a ticket. */
export function carrierTrackingUrl(carrier: CarrierId, trackingNumber: string | null | undefined): string | null {
  if (!trackingNumber) return null;
  const encoded = encodeURIComponent(trackingNumber.trim());
  if (carrier === "usps") return `https://tools.usps.com/go/TrackConfirmAction?tLabels=${encoded}`;
  if (carrier === "ups") return `https://www.ups.com/track?tracknum=${encoded}`;
  if (carrier === "fedex") return `https://www.fedex.com/fedextrack/?trknbr=${encoded}`;
  return null;
}

/** Pure: human words for a tracking status value — what the ticket and the flag show. */
export function trackingStatusLabel(status: TrackingStatusValue): string {
  if (status === "in_transit") return "In transit";
  if (status === "out_for_delivery") return "Out for delivery";
  if (status === "delivered") return "Delivered";
  if (status === "exception") return "Delivery exception";
  return "Unknown";
}

function unknownStatus(carrier: CarrierId, trackingNumber: string | null | undefined): TrackingStatus {
  return {
    status: "unknown",
    estimatedDelivery: null,
    lastEvent: null,
    source: "none",
    trackingUrl: carrierTrackingUrl(carrier, trackingNumber),
  };
}

/** Which carrier keys are configured right now — the reportable answer for "what works". */
export function configuredCarriers(): CarrierId[] {
  const out: CarrierId[] = [];
  if (process.env.USPS_CLIENT_ID?.trim() && process.env.USPS_CLIENT_SECRET?.trim()) out.push("usps");
  if (process.env.UPS_CLIENT_ID?.trim() && process.env.UPS_CLIENT_SECRET?.trim()) out.push("ups");
  if (process.env.FEDEX_CLIENT_ID?.trim() && process.env.FEDEX_CLIENT_SECRET?.trim()) out.push("fedex");
  return out;
}

type TokenCache = { token: string; expiresAt: number };
const tokenCache = new Map<string, TokenCache>();

async function fetchOAuthToken(key: string, tokenUrl: string, clientId: string, clientSecret: string): Promise<string | null> {
  const cached = tokenCache.get(key);
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;
  try {
    const response = await fetch(tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "client_credentials", client_id: clientId, client_secret: clientSecret }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { access_token?: unknown; expires_in?: unknown };
    if (typeof body.access_token !== "string") return null;
    const expiresIn = typeof body.expires_in === "number" ? body.expires_in : 3600;
    tokenCache.set(key, { token: body.access_token, expiresAt: Date.now() + expiresIn * 1000 });
    return body.access_token;
  } catch {
    return null;
  }
}

function toDateOnly(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const match = value.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
}

/** USPS Tracking API v3 — needs USPS_CLIENT_ID + USPS_CLIENT_SECRET. Never throws. */
async function uspsStatus(trackingNumber: string): Promise<TrackingStatus | null> {
  const clientId = process.env.USPS_CLIENT_ID?.trim();
  const clientSecret = process.env.USPS_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  const token = await fetchOAuthToken("usps", "https://api.usps.com/oauth2/v3/token", clientId, clientSecret);
  if (!token) return null;
  try {
    const response = await fetch(`https://api.usps.com/tracking/v3/tracking/${encodeURIComponent(trackingNumber)}`, {
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as {
      expectedDeliveryDate?: unknown;
      status?: unknown;
      statusCategory?: unknown;
      event?: unknown;
    };
    const statusText = `${String(body.status ?? "")} ${String(body.statusCategory ?? "")}`.toLowerCase();
    const status: TrackingStatusValue = /delivered/.test(statusText)
      ? "delivered"
      : /out for delivery/.test(statusText)
        ? "out_for_delivery"
        : /exception|held|undeliverable|return/.test(statusText)
          ? "exception"
          : /in transit|departed|arrived|accepted|processed|in-transit/.test(statusText)
            ? "in_transit"
            : "unknown";
    return {
      status,
      estimatedDelivery: toDateOnly(body.expectedDeliveryDate),
      lastEvent: typeof body.event === "string" ? body.event : null,
      source: "carrier",
      trackingUrl: carrierTrackingUrl("usps", trackingNumber),
    };
  } catch {
    return null;
  }
}

/** UPS Tracking API — needs UPS_CLIENT_ID + UPS_CLIENT_SECRET. Never throws. */
async function upsStatus(trackingNumber: string): Promise<TrackingStatus | null> {
  const clientId = process.env.UPS_CLIENT_ID?.trim();
  const clientSecret = process.env.UPS_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  const token = await fetchOAuthToken("ups", "https://onlinetools.ups.com/security/v1/oauth/token", clientId, clientSecret);
  if (!token) return null;
  try {
    const response = await fetch(`https://onlinetools.ups.com/api/track/v1/details/${encodeURIComponent(trackingNumber)}`, {
      headers: { authorization: `Bearer ${token}`, accept: "application/json", transId: "charsi", transactionSrc: "charsi" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as {
      trackResponse?: { shipment?: Array<{ package?: Array<{ activity?: Array<{ status?: { type?: unknown; description?: unknown } }> }> }> };
    };
    const activity = body.trackResponse?.shipment?.[0]?.package?.[0]?.activity?.[0];
    const type = typeof activity?.status?.type === "string" ? activity.status.type : "";
    const description = typeof activity?.status?.description === "string" ? activity.status.description : "";
    const statusText = `${type} ${description}`.toLowerCase();
    const status: TrackingStatusValue = type === "D"
      ? "delivered"
      : /out for delivery/.test(statusText)
        ? "out_for_delivery"
        : /exception|held/.test(statusText)
          ? "exception"
          : "in_transit";
    return {
      status,
      // UPS's track details carry a delivery date on the shipment, not
      // the activity — this slice reports status only; the ETA field
      // stays null until the shipment-level date is wired.
      estimatedDelivery: null,
      lastEvent: description || null,
      source: "carrier",
      trackingUrl: carrierTrackingUrl("ups", trackingNumber),
    };
  } catch {
    return null;
  }
}

/** FedEx Track API — needs FEDEX_CLIENT_ID + FEDEX_CLIENT_SECRET. Never throws. */
async function fedexStatus(trackingNumber: string): Promise<TrackingStatus | null> {
  const clientId = process.env.FEDEX_CLIENT_ID?.trim();
  const clientSecret = process.env.FEDEX_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  const token = await fetchOAuthToken("fedex", "https://apis.fedex.com/oauth/token", clientId, clientSecret);
  if (!token) return null;
  try {
    const response = await fetch("https://apis.fedex.com/track/v1/trackingnumbers", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "X-locale": "en_US" },
      body: JSON.stringify({ includeDetailedScans: false, trackingInfo: [{ trackingNumberInfo: { trackingNumber } }] }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as {
      output?: { completeTrackResults?: Array<{ trackResults?: Array<{ latestStatusDetail?: { code?: unknown; description?: unknown }; dateAndTimes?: Array<{ type?: unknown; dateTime?: unknown }> }> }> } };
    const result = body.output?.completeTrackResults?.[0]?.trackResults?.[0];
    const code = typeof result?.latestStatusDetail?.code === "string" ? result.latestStatusDetail.code : "";
    const description = typeof result?.latestStatusDetail?.description === "string" ? result.latestStatusDetail.description : "";
    const status: TrackingStatusValue = code === "DL"
      ? "delivered"
      : code === "OD"
        ? "out_for_delivery"
        : /exception|delay|hold/.test(`${code} ${description}`.toLowerCase())
          ? "exception"
          : "in_transit";
    const eta = result?.dateAndTimes?.find((entry) => entry.type === "ESTIMATED_DELIVERY");
    return {
      status,
      estimatedDelivery: toDateOnly(eta?.dateTime),
      lastEvent: description || null,
      source: "carrier",
      trackingUrl: carrierTrackingUrl("fedex", trackingNumber),
    };
  } catch {
    return null;
  }
}

/**
 * Look a tracking number up with its carrier. `carrier` may be the
 * seller's recorded carrier string ("USPS", "UPS", "FedEx", …) — it is
 * matched loosely, and the number's own shape is the fallback. With
 * no keys for that carrier (the case today), the answer is honestly
 * unknown with source "none" — the ticket still gets the tracking
 * number + public tracking link. Never throws.
 */
export async function getTrackingStatus(
  carrier: string | null | undefined,
  trackingNumber: string | null | undefined,
): Promise<TrackingStatus> {
  const normalized = (carrier ?? "").trim().toLowerCase();
  const detected = detectCarrier(trackingNumber);
  const resolved: CarrierId =
    normalized.includes("usps") || normalized === "us postal service"
      ? "usps"
      : normalized.includes("ups")
        ? "ups"
        : normalized.includes("fedex") || normalized.includes("fed ex")
          ? "fedex"
          : detected;
  if (!trackingNumber || resolved === "unknown") return unknownStatus(resolved, trackingNumber);
  const live =
    resolved === "usps"
      ? await uspsStatus(trackingNumber.trim())
      : resolved === "ups"
        ? await upsStatus(trackingNumber.trim())
        : await fedexStatus(trackingNumber.trim());
  return live ?? unknownStatus(resolved, trackingNumber);
}
