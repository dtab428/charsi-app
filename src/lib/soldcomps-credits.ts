import { dbOne, dbQuery, dbTx } from "./db";
import { SOLD_COMPS_MONTHLY_SPEND_LIMIT } from "./collector-rules";

/**
 * SoldComps monthly credit guard (slice 1 — stop the bleed, Dec 25).
 *
 * The quota is 100 credits/month, NOT 2,000: the code budgeted two
 * searches a day (~1,800/month) against a 2,000 figure that was never
 * real, and at that rate the 100 credits die in ~2 days. There is no
 * SoldComps balance API, so the guard is a persisted monthly spend
 * counter in Neon (`soldcomps_monthly_spend`, migration 052) that
 * every search reserves against BEFORE it spends.
 *
 * How it holds the budget:
 * - One search costs 20 credits + 1 per sale returned (limit=10
 *   costs at most 30; /lastsold at limit=5 costs at most 25). The
 *   guard reserves the MAXIMUM before fetching, then settles down to
 *   the actual cost afterwards — a walled (429/403) or failed call is
 *   never billed, so it refunds the whole reserve. Reserving the max
 *   is what keeps the month from ever passing the limit: a check of
 *   "spent < 90" alone would let a search at 89 spent land at 119.
 * - The ceiling is 90 (100 quota − 10 reserve). A search whose
 *   reserve would pass 90 is refused, and the counter is never
 *   allowed past 90 by a reserve.
 * - FAIL CLOSED: when the counter cannot be read (table missing,
 *   DB down, migration not applied yet), no search runs at all.
 *   A missing row for a new month is normal — it starts at 0 — but
 *   a missing TABLE is not, and that blocks every search until
 *   migration 052 is applied in Neon.
 *
 * Seed (migration 052): December 2026 starts at 40 used — live-
 * verified Dec 25 ~23:11 UTC (40 used / 100 quota). If Dan's
 * SoldComps dashboard disagrees, correct it with:
 *   UPDATE soldcomps_monthly_spend SET credits_spent = <actual>
 *   WHERE month = '2026-12';
 * The same UPDATE is the correction path for any month.
 */

/** "YYYY-MM" in UTC — the counter's month. */
export function soldCompsMonthKey(date: Date = new Date()): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** Credits per search before any sale is returned. */
export const SOLD_COMPS_SEARCH_BASE_CREDITS = 20;

/**
 * Pure: the most one search can cost — 20 + 1 per sale it may
 * return. The guard reserves this before fetching.
 */
export function soldCompsSearchCostEstimate(limit: number): number {
  const clamped = Math.max(1, Math.min(200, Math.floor(limit) || 50));
  return SOLD_COMPS_SEARCH_BASE_CREDITS + clamped;
}

/** Pure: what a completed search actually cost — 20 + sales returned. Walled/failed calls cost 0 (never billed). */
export function soldCompsSearchActualCost(itemsReturned: number): number {
  return SOLD_COMPS_SEARCH_BASE_CREDITS + Math.max(0, Math.floor(itemsReturned) || 0);
}

export type SoldCompsCreditReserve =
  | { ok: true; spent: number }
  | { ok: false; reason: "unreadable" | "over-limit"; spent: number | null };

/**
 * The persisted monthly counter. `reserve` must be atomic — the
 * check and the increment happen in one transaction under a row
 * lock, so two concurrent searches cannot both slip under the
 * ceiling. `release` settles a reserve down to the actual cost
 * (or refunds it whole when the call was walled/failed); a failed
 * release leaves the reserve in place, which is the safe direction.
 */
export interface SoldCompsCreditStore {
  reserve(month: string, estimatedCost: number): Promise<SoldCompsCreditReserve>;
  release(month: string, credits: number): Promise<void>;
  /** Credits spent in the month, or null when the counter is unreadable. A month with no row yet reads 0. */
  spent(month: string): Promise<number | null>;
}

/** The Neon-backed store: `soldcomps_monthly_spend` (migration 052). */
export const neonSoldCompsCreditStore: SoldCompsCreditStore = {
  async reserve(month, estimatedCost) {
    try {
      return await dbTx(async (query) => {
        await query(
          "INSERT INTO soldcomps_monthly_spend (month, credits_spent) VALUES ($1, 0) ON CONFLICT (month) DO NOTHING",
          [month],
        );
        const rows = await query<{ credits_spent: number }>(
          "SELECT credits_spent FROM soldcomps_monthly_spend WHERE month = $1 FOR UPDATE",
          [month],
        );
        const spent = rows[0]?.credits_spent;
        if (typeof spent !== "number") return { ok: false, reason: "unreadable", spent: null } as const;
        if (spent + estimatedCost > SOLD_COMPS_MONTHLY_SPEND_LIMIT) {
          return { ok: false, reason: "over-limit", spent } as const;
        }
        await query(
          "UPDATE soldcomps_monthly_spend SET credits_spent = credits_spent + $2, updated_at = now() WHERE month = $1",
          [month, estimatedCost],
        );
        return { ok: true, spent: spent + estimatedCost } as const;
      });
    } catch {
      // Table missing (migration not applied), DB down, anything else:
      // the counter is unreadable, so the guard fails closed.
      return { ok: false, reason: "unreadable", spent: null };
    }
  },

  async release(month, credits) {
    if (credits <= 0) return;
    try {
      await dbQuery(
        "UPDATE soldcomps_monthly_spend SET credits_spent = GREATEST(0, credits_spent - $2), updated_at = now() WHERE month = $1",
        [month, credits],
      );
    } catch {
      // A failed settle leaves the reserve in place — over-counting
      // is safe, under-counting would spend past the ceiling.
    }
  },

  async spent(month) {
    try {
      const row = await dbOne<{ credits_spent: number }>(
        "SELECT credits_spent FROM soldcomps_monthly_spend WHERE month = $1",
        [month],
      );
      return row ? row.credits_spent : 0;
    } catch {
      return null;
    }
  },
};

/**
 * In-memory store for tests (and for callers that inject a store).
 * `seed` is { "YYYY-MM": creditsSpent } — a test seeds the month it
 * wants to exercise.
 */
export function createMemorySoldCompsCreditStore(seed: Record<string, number> = {}): SoldCompsCreditStore & {
  snapshot(): Record<string, number>;
} {
  const months = new Map<string, number>(Object.entries(seed));
  return {
    async reserve(month, estimatedCost) {
      const spent = months.get(month) ?? 0;
      if (spent + estimatedCost > SOLD_COMPS_MONTHLY_SPEND_LIMIT) {
        return { ok: false, reason: "over-limit", spent };
      }
      months.set(month, spent + estimatedCost);
      return { ok: true, spent: spent + estimatedCost };
    },
    async release(month, credits) {
      if (credits <= 0) return;
      months.set(month, Math.max(0, (months.get(month) ?? 0) - credits));
    },
    async spent(month) {
      return months.get(month) ?? 0;
    },
    snapshot() {
      return Object.fromEntries(months);
    },
  };
}
