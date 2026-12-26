/**
 * Native-venue URL backfill runner (Dan Dec 25 ~11:52pm): rewrite
 * price_sales.url from the aggregator citation to the native sale
 * link (ebay.com/itm/<id>?nordt=true) wherever the aggregator page
 * actually publishes the native id.
 *
 *   npx tsx scripts/backfill-native-urls.ts --cards pop5-16,ecard3-H30
 *   npx tsx scripts/backfill-native-urls.ts --cards pop5-16 --db --apply
 *
 * Modes:
 * - Seeds (default): read the stored rows from the seed JSONs in
 *   --seeds (the goal's hidden_files dir — the same files that were
 *   loaded into Neon), fetch each aggregator card page once, match,
 *   and write the UPDATEs to --out. Nothing touches the database.
 *   This is the dry run: the SQL file is what the Neon route applies
 *   after its read-only verification.
 * - --db: read the stored rows from Neon (DATABASE_URL) instead of
 *   the seed files. Still a dry run unless --apply is passed, in
 *   which case the updates run in one transaction and the script
 *   re-reads the touched rows to verify.
 *
 * Politeness: one fetch per (card, aggregator) page, --delay-ms
 * between fetches (default 2500), the same fetch + backoff the free
 * lane uses. A walled / 404 page is a miss for its rows, never an
 * error — those rows stay aggregator-linked and are reported.
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { dbQuery, getPool } from "../src/lib/db";
import { fetchFreeLanePage, parseFreeLanePage, type FreeLaneSource } from "../src/lib/free-lane-ebay";
import {
  aggregatorSourceForUrl,
  backfillUpdateSql,
  isAlreadyNativeUrl,
  planBackfillForCard,
  type BackfillPlan,
  type StoredSaleRow,
} from "../src/lib/native-url-backfill";

const DEFAULT_CARDS = ["pop5-16", "ecard3-H30", "dpp-DP38", "ja-VS1-091", "dpp-DP47"];
const DEFAULT_SEEDS = path.join(process.env.HOME ?? "~", "workspace/goals/charsi-app-marketplace-development/hidden_files");

function argValue(argv: string[], name: string): string | null {
  const index = argv.indexOf(name);
  return index >= 0 && index + 1 < argv.length ? (argv[index + 1] ?? null) : null;
}

function hasFlag(argv: string[], name: string): boolean {
  return argv.includes(name);
}

type SeedRow = Record<string, unknown>;

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asInt(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? Math.round(value) : null;
}

/** The seed JSONs are { sales: [...] } (or a bare array); rows carry the price_sales columns. */
async function loadSeedRows(seedsDir: string, cardIds: Set<string>): Promise<StoredSaleRow[]> {
  const rows: StoredSaleRow[] = [];
  const files = (await fs.readdir(seedsDir)).filter((file) => file.endsWith("-sales.json"));
  for (const file of files) {
    const parsed: unknown = JSON.parse(await fs.readFile(path.join(seedsDir, file), "utf8"));
    const list: unknown[] = Array.isArray(parsed) ? parsed : Array.isArray((parsed as { sales?: unknown }).sales)
      ? ((parsed as { sales: unknown[] }).sales as unknown[])
      : [];
    for (const entry of list) {
      const row = entry as SeedRow;
      const cardId = asString(row.card_id);
      if (!cardId || !cardIds.has(cardId)) continue;
      rows.push({
        itemId: asString(row.item_id) ?? "",
        cardId,
        marketplace: asString(row.marketplace) ?? "",
        gradeScope: asString(row.grade_scope) ?? "raw",
        priceCents: asInt(row.price_cents) ?? 0,
        soldAt: asString(row.sold_at),
        certNumber: asString(row.cert_number),
        url: asString(row.url),
      });
    }
  }
  return rows.filter((row) => row.itemId && row.priceCents > 0);
}

async function loadDbRows(cardIds: Set<string>): Promise<StoredSaleRow[]> {
  const rows = await dbQuery<{
    item_id: string;
    card_id: string;
    marketplace: string;
    grade_scope: string;
    price_cents: number;
    sold_at: string | null;
    cert_number: string | null;
    url: string | null;
  }>(
    `SELECT item_id, card_id, marketplace, grade_scope, price_cents, sold_at, cert_number, url
     FROM price_sales
     WHERE card_id = ANY($1) AND marketplace = 'ebay'`,
    [[...cardIds]],
  );
  return rows.map((row) => ({
    itemId: row.item_id,
    cardId: row.card_id,
    marketplace: row.marketplace,
    gradeScope: row.grade_scope,
    priceCents: row.price_cents,
    soldAt: row.sold_at,
    certNumber: row.cert_number,
    url: row.url,
  }));
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const cards = new Set((argValue(argv, "--cards") ?? DEFAULT_CARDS.join(",")).split(",").map((id) => id.trim()).filter(Boolean));
  const seedsDir = argValue(argv, "--seeds") ?? DEFAULT_SEEDS;
  const outPath = argValue(argv, "--out") ?? path.join(seedsDir, "native-url-backfill.sql");
  const delayMs = Number(argValue(argv, "--delay-ms") ?? "2500") || 2500;
  const useDb = hasFlag(argv, "--db");
  const apply = hasFlag(argv, "--apply");

  const storedRows = useDb ? await loadDbRows(cards) : await loadSeedRows(seedsDir, cards);
  const ebayRows = storedRows.filter((row) => row.marketplace === "ebay");
  console.log(`Loaded ${storedRows.length} stored rows (${ebayRows.length} eBay) for ${[...cards].join(", ")} from ${useDb ? "Neon" : seedsDir}.`);

  // One fetch per distinct aggregator page: group the stored rows by
  // (source, page URL) — the stored url is the aggregator card page.
  // Every marketplace rides the same pages (one CardTrack page holds
  // the eBay, Fanatics and Alt sales for the card).
  const pages = new Map<string, { source: FreeLaneSource; url: string; rows: StoredSaleRow[] }>();
  for (const row of storedRows) {
    if (isAlreadyNativeUrl(row.url, row.marketplace)) continue;
    const source = aggregatorSourceForUrl(row.url);
    if (!source) continue;
    const key = `${source}::${row.url ?? ""}`;
    const entry = pages.get(key) ?? { source, url: row.url ?? "", rows: [] };
    entry.rows.push(row);
    pages.set(key, entry);
  }
  console.log(`Fetching ${pages.size} aggregator page(s), ${delayMs}ms apart.`);

  const parsedByCard = new Map<string, Map<FreeLaneSource, ReturnType<typeof parseFreeLanePage>>>();
  const unavailableByCard = new Map<string, Set<FreeLaneSource>>();
  let fetched = 0;
  for (const { source, url, rows } of pages.values()) {
    if (fetched > 0) await sleep(delayMs);
    fetched += 1;
    const parsePage = async (html: string): Promise<ReturnType<typeof parseFreeLanePage>> =>
      parseFreeLanePage(source, html, url, null);
    const fetchOnce = async (): Promise<{ ok: boolean; status: number; parsed: ReturnType<typeof parseFreeLanePage> }> => {
      const page = await fetchFreeLanePage(url);
      if (!page.ok) return { ok: false, status: page.status, parsed: [] };
      const html = await page.text().catch(() => "");
      return { ok: true, status: page.status, parsed: await parsePage(html) };
    };
    let attempt = await fetchOnce();
    if (attempt.ok && attempt.parsed.length === 0 && rows.length > 0) {
      // A 200 with an empty table on a page stored rows point at is
      // usually a transient empty / challenge variant, not proof the
      // sales are gone — one retry before giving up on the page.
      await sleep(delayMs);
      attempt = await fetchOnce();
    }
    if (!attempt.ok) {
      const cardId = rows[0]?.cardId ?? "";
      const set = unavailableByCard.get(cardId) ?? new Set<FreeLaneSource>();
      set.add(source);
      unavailableByCard.set(cardId, set);
      console.log(`  [${source}] ${url} -> HTTP ${attempt.status} (rows on this page stay aggregator-linked)`);
      continue;
    }
    if (attempt.parsed.length === 0 && rows.length > 0) {
      const cardId = rows[0]?.cardId ?? "";
      const set = unavailableByCard.get(cardId) ?? new Set<FreeLaneSource>();
      set.add(source);
      unavailableByCard.set(cardId, set);
      console.log(`  [${source}] ${url} -> 200 but 0 parsed rows after a retry (rows on this page stay aggregator-linked)`);
      continue;
    }
    const cardId = rows[0]?.cardId ?? "";
    const bySource = parsedByCard.get(cardId) ?? new Map();
    // A card can have several pages from one aggregator (CardTrack
    // has a page per grade, Gempire one per grade slug) — accumulate,
    // never overwrite the earlier pages' rows.
    bySource.set(source, [...(bySource.get(source) ?? []), ...attempt.parsed]);
    parsedByCard.set(cardId, bySource);
    console.log(`  [${source}] ${url} -> ${attempt.parsed.length} parsed row(s)`);
  }

  const plan: BackfillPlan = { updates: [], skipped: [] };
  const byCard = new Map<string, StoredSaleRow[]>();
  for (const row of storedRows) {
    const list = byCard.get(row.cardId) ?? [];
    list.push(row);
    byCard.set(row.cardId, list);
  }
  for (const [cardId, rows] of byCard) {
    const cardPlan = planBackfillForCard(
      rows,
      parsedByCard.get(cardId) ?? new Map(),
      unavailableByCard.get(cardId) ?? new Set(),
    );
    plan.updates.push(...cardPlan.updates);
    plan.skipped.push(...cardPlan.skipped);
    const skipReasons = new Map<string, number>();
    for (const skip of cardPlan.skipped) skipReasons.set(skip.reason, (skipReasons.get(skip.reason) ?? 0) + 1);
    console.log(
      `${cardId}: ${rows.length} rows -> ${cardPlan.updates.length} native URL(s), ${cardPlan.skipped.length} left (${[...skipReasons].map(([reason, count]) => `${reason} ${count}`).join(", ") || "none"})`,
    );
  }

  const sql = backfillUpdateSql(plan);
  if (apply) {
    if (!useDb) {
      console.log("--apply needs --db (seeds mode only writes the SQL file).");
    } else {
      const pool = getPool();
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        for (const update of plan.updates) {
          await client.query("UPDATE price_sales SET url = $1 WHERE item_id = $2", [update.toUrl, update.itemId]);
        }
        await client.query("COMMIT");
        const check = await dbQuery<{ item_id: string; url: string | null }>(
          `SELECT item_id, url FROM price_sales WHERE item_id = ANY($1)`,
          [plan.updates.map((update) => update.itemId)],
        );
        const verified = check.filter((row) => row.url?.includes("ebay.com/itm/")).length;
        console.log(`Applied ${plan.updates.length} update(s) in Neon; verified ${verified}/${plan.updates.length} rows now link direct.`);
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    }
  }
  await fs.writeFile(outPath, sql, "utf8");
  console.log(`Wrote ${plan.updates.length} UPDATE(s) to ${outPath}.`);
  const reportPath = argValue(argv, "--report");
  if (reportPath) {
    const report = Object.fromEntries(
      [...byCard.keys()].map((cardId) => [
        cardId,
        {
          updates: plan.updates.filter((update) => update.cardId === cardId),
          skipped: plan.skipped.filter((skip) => skip.cardId === cardId),
        },
      ]),
    );
    await fs.writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    console.log(`Wrote the per-row plan to ${reportPath}.`);
  }
  const dumpDir = argValue(argv, "--dump-parsed");
  if (dumpDir) {
    // Audit trail: what each aggregator page actually published at
    // run time, so a no-match can be checked against the page instead
    // of guessed at (Gempire pages in particular vary run to run).
    await fs.mkdir(dumpDir, { recursive: true });
    for (const [cardId, bySource] of parsedByCard) {
      for (const [source, rows] of bySource) {
        const file = path.join(dumpDir, `${cardId}-${source}.json`);
        await fs.writeFile(file, `${JSON.stringify(rows, null, 2)}\n`, "utf8");
      }
    }
    console.log(`Dumped parsed candidates to ${dumpDir}.`);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
