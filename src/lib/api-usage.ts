import { dbOne, dbQuery, isDbNotSetupError } from "./db";

/**
 * API usage meters (spec §37, Dec 22 ~11:13pm) — the numbers the weekly
 * capacity watch checks, visible on the admin panel whenever Dan wants
 * them, not just when the weekly check reports.
 *
 * How counting works: every provider call site records AFTER a successful
 * call (failed calls are not billed by the providers, so they never
 * count). One row per provider per UTC day; the panel sums the days in
 * the current calendar month for monthly limits and reads today's row
 * for daily limits. Recording never throws and never blocks the caller —
 * a missing table (migration 055 not applied yet) or a DB outage just
 * means the panel reads "not tracked yet".
 *
 * Limits are only asserted when the repo itself states them (see
 * .env.example and the provider modules). A provider whose limit is not
 * known in-repo shows limit: null — "unknown, set it here when known" —
 * instead of an invented number.
 */

export type ApiProvider =
  | "soldcomps"
  | "gemini"
  | "compsapi"
  | "reefapi"
  | "ebay"
  | "scrydex"
  | "resend"
  | "vercel-blob";

/** Monthly limits are per calendar month; daily limits per UTC day. */
export type ApiLimit = {
  provider: ApiProvider;
  label: string;
  /** Billing unit the limit counts. */
  unit: "credits" | "calls" | "emails";
  period: "month" | "day";
  /** Null when the repo does not state the limit — never invented. */
  limit: number | null;
  /** Where the limit is documented, so the next person can check it. */
  source: string;
};

export const API_LIMITS: ApiLimit[] = [
  {
    provider: "soldcomps",
    label: "SoldComps (eBay solds)",
    unit: "credits",
    period: "month",
    limit: 2000,
    source: "Free tier — 2,000 credits/month (src/lib/soldcomps.ts: 20 credits per search + 1 per sale returned). The 100/month figure is CompsAPI's, not SoldComps' — never confuse the two.",
  },
  {
    provider: "gemini",
    label: "Gemini (/ask, digests, bot)",
    unit: "calls",
    period: "month",
    limit: null,
    source: "Free-tier limit not stated in-repo — set it here when known",
  },
  {
    provider: "compsapi",
    label: "CompsAPI (pop counts)",
    unit: "calls",
    period: "month",
    limit: 100,
    source: "Free plan, 100 requests/month, 10/minute — src/lib/compsapi.ts",
  },
  {
    provider: "reefapi",
    label: "ReefAPI (Alt data, pop counts)",
    unit: "calls",
    period: "month",
    limit: null,
    source: "Limit not stated in-repo — set it here when known",
  },
  {
    provider: "ebay",
    label: "eBay Browse API",
    unit: "calls",
    period: "month",
    limit: null,
    source: "Limit not stated in-repo — set it here when known",
  },
  {
    provider: "scrydex",
    label: "Scrydex (live prices)",
    unit: "calls",
    period: "month",
    limit: null,
    source: "Limit not stated in-repo — set it here when known",
  },
  {
    provider: "resend",
    label: "Resend (alert emails)",
    unit: "emails",
    period: "day",
    limit: 100,
    source: "Free tier, 100/day — .env.example",
  },
  {
    provider: "vercel-blob",
    label: "Vercel Blob (listing photos)",
    unit: "calls",
    period: "month",
    limit: null,
    source: "Hobby free tier: 1 GB storage, 10 GB transfer/mo, 10,000 simple + 2,000 advanced ops/mo — .env.example. Storage/transfer are not countable from the app; uploads are counted here.",
  },
];

export type MeterStatus = "ok" | "warning" | "critical" | "untracked" | "unconfigured";

export type ApiMeter = ApiLimit & {
  used: number;
  /** Null when no calls have been recorded in this period yet. */
  tracked: boolean;
  configured: boolean;
  status: MeterStatus;
  /** Share of the limit used, null when the limit is unknown. */
  pct: number | null;
};

/** Warning at 70% of a limit, critical at 90% — the same thresholds the weekly capacity watch uses. */
export function meterStatus(used: number, limit: number | null, tracked: boolean): MeterStatus {
  if (!tracked) return "untracked";
  if (limit === null) return "ok";
  if (limit <= 0) return "ok";
  const pct = used / limit;
  if (pct >= 0.9) return "critical";
  if (pct >= 0.7) return "warning";
  return "ok";
}

/**
 * Record a successful provider call. `credits` is the provider's billing
 * unit when it differs from requests (SoldComps); otherwise it equals
 * `calls`. Never throws — callers await this inside their own flow and a
 * meter failure must never fail the API call it is measuring.
 */
export async function recordApiUsage(
  provider: ApiProvider,
  calls: number,
  credits?: number,
  day = new Date(),
): Promise<void> {
  const safeCalls = Math.max(0, Math.floor(calls) || 0);
  const safeCredits = Math.max(0, Math.floor(credits ?? calls) || 0);
  if (safeCalls === 0 && safeCredits === 0) return;
  const dayString = day.toISOString().slice(0, 10);
  try {
    await dbQuery(
      `INSERT INTO api_usage (provider, day, calls, credits)
       VALUES ($1, $2::date, $3, $4)
       ON CONFLICT (provider, day) DO UPDATE
         SET calls = api_usage.calls + EXCLUDED.calls,
             credits = api_usage.credits + EXCLUDED.credits,
             updated_at = now()`,
      [provider, dayString, safeCalls, safeCredits],
    );
  } catch (error) {
    // Missing table (migration 055 not applied) or DB down: the meter
    // just stays untracked. Never let metering break the caller.
    if (isDbNotSetupError(error)) return;
    return;
  }
}

/** Usage in the current calendar month (or today, for daily limits). */
export async function getMonthlyUsage(provider: ApiProvider, now = new Date()): Promise<{ used: number; tracked: boolean }> {
  const limit = API_LIMITS.find((entry) => entry.provider === provider);
  if (!limit) return { used: 0, tracked: false };
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString().slice(0, 10);
  const dayString = now.toISOString().slice(0, 10);
  try {
    if (limit.period === "day") {
      const row = await dbOne<{ total: string | null }>(
        `SELECT COALESCE(SUM(calls), 0)::text AS total FROM api_usage WHERE provider = $1 AND day = $2::date`,
        [provider, dayString],
      );
      const used = Number(row?.total ?? 0);
      const trackedRow = await dbOne<{ n: string }>(`SELECT COUNT(*)::text AS n FROM api_usage WHERE provider = $1 AND day = $2::date`, [
        provider,
        dayString,
      ]);
      return { used, tracked: Number(trackedRow?.n ?? 0) > 0 };
    }
    const valueColumn = limit.unit === "credits" ? "credits" : "calls";
    const row = await dbOne<{ total: string | null }>(
      `SELECT COALESCE(SUM(${valueColumn}), 0)::text AS total FROM api_usage WHERE provider = $1 AND day >= $2::date`,
      [provider, monthStart],
    );
    const trackedRow = await dbOne<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM api_usage WHERE provider = $1 AND day >= $2::date`,
      [provider, monthStart],
    );
    return { used: Number(row?.total ?? 0), tracked: Number(trackedRow?.n ?? 0) > 0 };
  } catch (error) {
    if (isDbNotSetupError(error)) return { used: 0, tracked: false };
    return { used: 0, tracked: false };
  }
}

/** Whether the provider's key is set in this environment (per the provider module's own check). */
export function apiConfigured(provider: ApiProvider): boolean {
  switch (provider) {
    case "soldcomps":
      return Boolean(process.env.SOLDCOMPS_API_KEY?.trim());
    case "gemini":
      return Boolean(process.env.GEMINI_API_KEY?.trim());
    case "compsapi":
      return Boolean(process.env.COMPSAPI_KEY?.trim());
    case "reefapi":
      return Boolean(process.env.REEFAPI_KEY?.trim());
    case "ebay":
      return Boolean(process.env.EBAY_CLIENT_ID?.trim() && process.env.EBAY_CLIENT_SECRET?.trim());
    case "scrydex":
      return Boolean(process.env.SCRYDEX_API_KEY?.trim());
    case "resend":
      return Boolean(process.env.RESEND_API_KEY?.trim());
    case "vercel-blob":
      return Boolean(process.env.BLOB_READ_WRITE_TOKEN?.trim());
    default:
      return false;
  }
}

/** Every meter for the admin panel, in limit-definition order. */
export async function getApiMeters(now = new Date()): Promise<ApiMeter[]> {
  const meters: ApiMeter[] = [];
  for (const limit of API_LIMITS) {
    const { used, tracked } = await getMonthlyUsage(limit.provider, now);
    const pct = limit.limit !== null && limit.limit > 0 ? used / limit.limit : null;
    meters.push({
      ...limit,
      used,
      tracked,
      configured: apiConfigured(limit.provider),
      status: meterStatus(used, limit.limit, tracked),
      pct,
    });
  }
  return meters;
}
