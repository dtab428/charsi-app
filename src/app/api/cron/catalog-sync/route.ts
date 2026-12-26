import { runCatalogSync } from "@/lib/catalog-sync";
import { cronGuard, noStore } from "@/lib/market-guard";

/**
 * Vercel Cron: the new-set auto-index (catalog sync). Called by Vercel
 * Cron with `Authorization: Bearer <CRON_SECRET>`.
 *
 * - Polls the upstream set lists — EN from PokemonTCG/pokemon-tcg-data
 *   (sets/en.json), JA from TCGdex /v2/ja/sets + /v2/ja/cards — and
 *   diffs set ids against the sets in data/catalog/pokemon.json and
 *   the JA shards.
 * - Any set id upstream but not in the catalog is ingested: all its
 *   cards (numbers, variants, images) plus the set entry with its
 *   logo/symbol (EN from pokemon-tcg-data images.symbol; JA from the
 *   TCGdex set detail when it carries one, otherwise "" — never
 *   invented). A set already listed with zero local cards whose
 *   upstream cards list now has cards is backfilled the same way.
 * - The catalog is file-based and baked into the deployment bundle,
 *   so the run cannot write data/catalog/*.json at runtime. Instead
 *   it builds the updated files in memory and opens a GitHub PR with
 *   them (branch catalog-sync/<set>-<date>); merging the PR lands the
 *   cards in the next deploy. JA is re-sharded before the push.
 * - At most 2 sets / 500 cards per run; only sets in the diff are
 *   fetched, never the whole upstream on every run.
 *
 * Query params:
 * - ?dryRun=1 — do the diff + ingest build and report what would
 *   happen, without opening a PR.
 * - ?set=<id> — limit the run to one upstream set id (EN id like
 *   "me7", or JA id like "ja-M7").
 *
 * Schedule is daily 14:00 UTC in vercel.json (after sales-import
 * 13:00). Until CRON_SECRET is set, cronGuard answers 503. Until
 * GITHUB_CATALOG_TOKEN is set in Vercel, the run still diffs and
 * builds but reports pr: "not-configured" instead of opening a PR —
 * the token is a human step (Dan provides it via the Secure Vault;
 * it is never in chat, code, or a command line).
 */

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const blocked = cronGuard(request);
  if (blocked) return blocked;
  const url = new URL(request.url);
  const dryRun = url.searchParams.get("dryRun") === "1";
  const onlySet = url.searchParams.get("set") ?? undefined;
  try {
    const result = await runCatalogSync({ dryRun, onlySet });
    return Response.json(result, { headers: noStore });
  } catch (error) {
    return Response.json(
      { ok: false, error: error instanceof Error ? error.message : "Catalog sync failed." },
      { status: 503, headers: noStore },
    );
  }
}
