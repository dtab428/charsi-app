import type { IndexedCatalog } from "./catalog";
import { dbConfigured, dbOne, dbQuery, isDbNotSetupError } from "./db";
import { fetchChannelMessages, type DiscordMessage } from "./discord-scrape";
import { importDiscordPost } from "./discord-import-run";
import { listImportedMessageIds } from "./discord-scrape-store";

/**
 * Onboarding backfill (Dan Dec 25, ~01:28am): when a server is first
 * onboarded, the owner can opt to also import the last week (7 days)
 * or last month (30 days) of posts from the opted-in channels — as
 * drafts, through the same pipeline as live posts. Default stays
 * forward-only: no backfill unless the owner picks it.
 *
 * Execution: a backfill is a row in discord_backfills (migration
 * 038). The 15-minute Discord pull processes one bounded chunk per
 * pending run per pull run — one page of 100 messages — so a backfill
 * survives serverless time limits and stays polite to Discord (small
 * batches, back off on 429/5xx via the fetch's own retry, never
 * hammer). The UI reads the row for progress + the result summary.
 *
 * Rules the runner keeps:
 * - Same pipeline as live posts (`importDiscordPost`): no-price →
 *   Best Offer draft, multi-card/multi-price splits, several cards
 *   for one price is a lot, fuzzy + vision matching. Results are
 *   drafts under the same visibility as live imports.
 * - Dedupe: a message already in discord_imports is skipped, never
 *   drafted twice — the pull's seen set is loaded once per chunk.
 * - The pull's last_message_id high-water mark is NEVER touched by a
 *   backfill: forward-only pulling keeps working from where it was,
 *   and messages the backfill already imported are skipped by the
 *   pull's dedupe instead of re-drafting.
 * - No wishlist DMs for backfill drafts: they are old posts, not new
 *   listings — pinging "new listing" for a week-old post would be a
 *   lie. The drafts still land for the author to review.
 * - Honesty: a window that can't be fully covered (page budget hit)
 *   ends 'partial' with incomplete_reason in plain words; what was
 *   reached stays imported, never silently pretended complete.
 */

export const BACKFILL_WINDOW_DAYS = [7, 30] as const;
export type BackfillWindowDays = (typeof BACKFILL_WINDOW_DAYS)[number];
export type BackfillStatus = "queued" | "running" | "complete" | "partial" | "failed";

/** One page (100 messages) per pending run per pull run; at most 2 channels per pull run. */
export const BACKFILL_PAGE_LIMIT = 100;
export const BACKFILL_MAX_CHANNELS_PER_PULL = 2;
/** A runaway backfill in a huge channel stops here and reports partial, instead of running forever. */
export const BACKFILL_MAX_PAGES_PER_RUN = 100;

export function isBackfillWindowDays(value: unknown): value is BackfillWindowDays {
  return value === 7 || value === 30;
}

export type BackfillRun = {
  id: string;
  guildId: string;
  channelId: string;
  windowDays: BackfillWindowDays;
  cutoff: string;
  status: BackfillStatus;
  cursorBefore: string | null;
  pagesFetched: number;
  scanned: number;
  drafted: number;
  skipped: number;
  alreadyImported: number;
  failed: number;
  incompleteReason: string | null;
  error: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
};

type BackfillRow = {
  id: string;
  guild_id: string;
  channel_id: string;
  window_days: number;
  cutoff: string;
  status: string;
  cursor_before: string | null;
  pages_fetched: number;
  scanned: number;
  drafted: number;
  skipped: number;
  already_imported: number;
  failed: number;
  incomplete_reason: string | null;
  error: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
};

function toRun(row: BackfillRow): BackfillRun {
  return {
    id: row.id,
    guildId: row.guild_id,
    channelId: row.channel_id,
    windowDays: row.window_days as BackfillWindowDays,
    cutoff: row.cutoff,
    status: row.status as BackfillStatus,
    cursorBefore: row.cursor_before,
    pagesFetched: row.pages_fetched,
    scanned: row.scanned,
    drafted: row.drafted,
    skipped: row.skipped,
    alreadyImported: row.already_imported,
    failed: row.failed,
    incompleteReason: row.incomplete_reason,
    error: row.error,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    finishedAt: row.finished_at,
  };
}

const COLUMNS = `id, guild_id, channel_id, window_days, cutoff, status, cursor_before, pages_fetched,
  scanned, drafted, skipped, already_imported, failed, incomplete_reason, error,
  created_by, created_at, updated_at, finished_at`;

/**
 * Start a backfill for one channel, or return the live run already
 * queued/running for that channel + window — a re-request while one
 * is in flight returns the same run instead of a duplicate. Returns
 * null when the database or migration 038 isn't there yet (the route
 * answers 503 with the migration name).
 */
export async function createBackfillRun(input: {
  guildId: string;
  channelId: string;
  windowDays: BackfillWindowDays;
  createdBy: string;
  now?: Date;
}): Promise<BackfillRun | null> {
  if (!dbConfigured()) return null;
  const cutoff = new Date((input.now ?? new Date()).getTime() - input.windowDays * 24 * 60 * 60 * 1000);
  try {
    const live = await dbQuery<BackfillRow>(
      `SELECT ${COLUMNS} FROM discord_backfills
        WHERE channel_id = $1 AND window_days = $2 AND status IN ('queued', 'running')
        ORDER BY created_at DESC LIMIT 1`,
      [input.channelId, input.windowDays],
    );
    if (live[0]) return toRun(live[0]);
    const rows = await dbQuery<BackfillRow>(
      `INSERT INTO discord_backfills (guild_id, channel_id, window_days, cutoff, status, created_by)
       VALUES ($1, $2, $3, $4, 'queued', $5)
       RETURNING ${COLUMNS}`,
      [input.guildId, input.channelId, input.windowDays, cutoff.toISOString(), input.createdBy],
    );
    return rows[0] ? toRun(rows[0]) : null;
  } catch (error) {
    if (isDbNotSetupError(error)) return null;
    throw error;
  }
}

/** Pending runs, oldest first — the pull works them in request order. */
export async function listPendingBackfills(limit = BACKFILL_MAX_CHANNELS_PER_PULL): Promise<BackfillRun[]> {
  if (!dbConfigured()) return [];
  try {
    const rows = await dbQuery<BackfillRow>(
      `SELECT ${COLUMNS} FROM discord_backfills
        WHERE status IN ('queued', 'running')
        ORDER BY created_at ASC LIMIT $1`,
      [limit],
    );
    return rows.map(toRun);
  } catch (error) {
    if (isDbNotSetupError(error)) return [];
    throw error;
  }
}

/** Recent runs for one server, newest first — the join + settings pages read this for the summary. */
export async function listBackfillRuns(guildId: string, limit = 10): Promise<BackfillRun[]> {
  if (!dbConfigured()) return [];
  try {
    const rows = await dbQuery<BackfillRow>(
      `SELECT ${COLUMNS} FROM discord_backfills
        WHERE guild_id = $1 ORDER BY created_at DESC LIMIT $2`,
      [guildId, limit],
    );
    return rows.map(toRun);
  } catch (error) {
    if (isDbNotSetupError(error)) return [];
    throw error;
  }
}

export type BackfillRunPatch = {
  status?: BackfillStatus;
  cursorBefore?: string | null;
  pagesFetched?: number;
  scanned?: number;
  drafted?: number;
  skipped?: number;
  alreadyImported?: number;
  failed?: number;
  incompleteReason?: string | null;
  error?: string | null;
};

/** Partial update; a terminal status stamps finished_at. Never throws on a missing table. */
export async function updateBackfillRun(id: string, patch: BackfillRunPatch): Promise<void> {
  if (!dbConfigured()) return;
  const sets: string[] = ["updated_at = now()"];
  const values: unknown[] = [];
  const push = (sql: string, value: unknown) => {
    values.push(value);
    sets.push(`${sql} = $${values.length}`);
  };
  if (patch.status !== undefined) push("status", patch.status);
  if (patch.cursorBefore !== undefined) push("cursor_before", patch.cursorBefore);
  if (patch.pagesFetched !== undefined) push("pages_fetched", patch.pagesFetched);
  if (patch.scanned !== undefined) push("scanned", patch.scanned);
  if (patch.drafted !== undefined) push("drafted", patch.drafted);
  if (patch.skipped !== undefined) push("skipped", patch.skipped);
  if (patch.alreadyImported !== undefined) push("already_imported", patch.alreadyImported);
  if (patch.failed !== undefined) push("failed", patch.failed);
  if (patch.incompleteReason !== undefined) push("incomplete_reason", patch.incompleteReason);
  if (patch.error !== undefined) push("error", patch.error);
  if (patch.status === "complete" || patch.status === "partial" || patch.status === "failed") sets.push("finished_at = now()");
  if (sets.length === 1) return;
  values.push(id);
  try {
    await dbQuery(`UPDATE discord_backfills SET ${sets.join(", ")} WHERE id = $${values.length}`, values);
  } catch (error) {
    if (isDbNotSetupError(error)) return;
    throw error;
  }
}

/** Fetch failures that retrying won't fix: a dead token or no permission need a human, not another attempt. */
export function isBackfillTerminalError(error: string): boolean {
  return /401|403/.test(error);
}

export type BackfillChunkDeps = {
  fetchFn?: typeof fetchChannelMessages;
  importFn?: typeof importDiscordPost;
  listImportedFn?: typeof listImportedMessageIds;
  updateFn?: typeof updateBackfillRun;
};

export type BackfillChunkResult = {
  runId: string;
  status: BackfillStatus;
  scanned: number;
  drafted: number;
  skipped: number;
  alreadyImported: number;
  failed: number;
  reachedCutoff: boolean;
  incompleteReason: string | null;
  error?: string;
};

/**
 * One bounded chunk of a backfill run: one page of history, walked
 * backwards from the run's cursor, importing only messages inside
 * the window, oldest first. Returns the run's new totals. Never
 * throws — a failure is a result, so one bad run never fails the
 * pull that called it.
 */
export async function runBackfillChunk(
  run: BackfillRun,
  input: { catalog: IndexedCatalog; origin: string },
  deps: BackfillChunkDeps = {},
): Promise<BackfillChunkResult> {
  const fetchFn = deps.fetchFn ?? fetchChannelMessages;
  const importFn = deps.importFn ?? importDiscordPost;
  const listImportedFn = deps.listImportedFn ?? listImportedMessageIds;
  const updateFn = deps.updateFn ?? updateBackfillRun;
  const cutoffMs = new Date(run.cutoff).getTime();
  const base: BackfillChunkResult = {
    runId: run.id,
    status: run.status,
    scanned: run.scanned,
    drafted: run.drafted,
    skipped: run.skipped,
    alreadyImported: run.alreadyImported,
    failed: run.failed,
    reachedCutoff: false,
    incompleteReason: run.incompleteReason,
  };
  const save = async (patch: BackfillRunPatch) => {
    await updateFn(run.id, patch).catch(() => undefined);
  };

  let fetched: Awaited<ReturnType<typeof fetchChannelMessages>>;
  try {
    fetched = await fetchFn(run.channelId, { before: run.cursorBefore ?? undefined, limit: BACKFILL_PAGE_LIMIT });
  } catch {
    await save({ status: "running", error: "Discord did not answer in time." });
    return { ...base, status: "running", error: "Discord did not answer in time." };
  }
  if (!fetched.ok) {
    const error = fetched.error ?? "Discord did not return the channel history.";
    if (isBackfillTerminalError(error)) {
      await save({ status: "failed", error });
      return { ...base, status: "failed", error };
    }
    await save({ status: "running", error });
    return { ...base, status: "running", error };
  }

  const pagesFetched = run.pagesFetched + 1;
  // Discord returns newest first; the window boundary sits somewhere
  // in the page. Everything older than the first out-of-window
  // message is out of the window too — that page is the last one.
  const inWindow: DiscordMessage[] = [];
  let reachedCutoff = false;
  for (const message of fetched.messages) {
    if (new Date(message.timestamp).getTime() < cutoffMs) {
      reachedCutoff = true;
      break;
    }
    inWindow.push(message);
  }
  const exhausted = fetched.messages.length < BACKFILL_PAGE_LIMIT;
  const oldestFetched = fetched.messages[fetched.messages.length - 1];

  const seen = await listImportedFn(run.channelId).catch(() => new Set<string>());
  // Oldest first, so drafts land in post order.
  const ordered = [...inWindow].reverse();
  let drafted = 0;
  let skipped = 0;
  let alreadyImported = 0;
  let failed = 0;
  for (const message of ordered) {
    const result = await importFn({
      catalog: input.catalog,
      message,
      guildId: run.guildId,
      channelId: run.channelId,
      origin: input.origin,
      source: "pull",
      seenIds: seen,
    }).catch(() => null);
    if (!result) {
      failed += 1;
      continue;
    }
    if (result.outcome === "already-imported") alreadyImported += 1;
    else if (result.outcome === "ignored-bot") skipped += 1;
    else {
      drafted += result.drafted;
      skipped += result.skipped;
      failed += result.failed;
    }
  }

  const totals = {
    scanned: run.scanned + ordered.length,
    drafted: run.drafted + drafted,
    skipped: run.skipped + skipped,
    alreadyImported: run.alreadyImported + alreadyImported,
    failed: run.failed + failed,
  };
  const done = reachedCutoff || exhausted;
  if (done) {
    await save({ status: "complete", pagesFetched, cursorBefore: oldestFetched?.id ?? run.cursorBefore, ...totals, error: null });
    return { ...base, ...totals, status: "complete", reachedCutoff };
  }
  if (pagesFetched >= BACKFILL_MAX_PAGES_PER_RUN) {
    const incompleteReason = `Stopped after ${BACKFILL_MAX_PAGES_PER_RUN * BACKFILL_PAGE_LIMIT} messages — older posts in this window were not reached. Run it again for more.`;
    await save({
      status: "partial",
      pagesFetched,
      cursorBefore: oldestFetched?.id ?? run.cursorBefore,
      ...totals,
      incompleteReason,
      error: null,
    });
    return { ...base, ...totals, status: "partial", reachedCutoff: false, incompleteReason };
  }
  await save({ status: "running", pagesFetched, cursorBefore: oldestFetched?.id ?? run.cursorBefore, ...totals, error: null });
  return { ...base, ...totals, status: "running", reachedCutoff: false };
}

/**
 * The pull's backfill step: one chunk per pending run, at most
 * BACKFILL_MAX_CHANNELS_PER_PULL runs per pull. Never throws and
 * never fails the pull — a bad run is a result, not an exception.
 */
export async function processPendingBackfills(input: {
  catalog: IndexedCatalog;
  origin: string;
  deps?: BackfillChunkDeps;
  listPendingFn?: typeof listPendingBackfills;
}): Promise<BackfillChunkResult[]> {
  const listPendingFn = input.listPendingFn ?? listPendingBackfills;
  let pending: BackfillRun[];
  try {
    pending = await listPendingFn();
  } catch {
    return [];
  }
  const results: BackfillChunkResult[] = [];
  for (const run of pending) {
    try {
      results.push(await runBackfillChunk(run, { catalog: input.catalog, origin: input.origin }, input.deps));
    } catch {
      results.push({
        runId: run.id,
        status: run.status,
        scanned: run.scanned,
        drafted: run.drafted,
        skipped: run.skipped,
        alreadyImported: run.alreadyImported,
        failed: run.failed,
        reachedCutoff: false,
        incompleteReason: run.incompleteReason,
        error: "Backfill chunk failed unexpectedly.",
      });
    }
  }
  return results;
}

/** One-line human summary for the join + settings pages. */
export function backfillSummary(run: BackfillRun): string {
  const counts = `${run.scanned} ${run.scanned === 1 ? "post" : "posts"} scanned, ${run.drafted} ${run.drafted === 1 ? "draft" : "drafts"}`;
  if (run.status === "complete") return `Done — ${counts}.`;
  if (run.status === "partial") return `Partly done — ${counts}. ${run.incompleteReason ?? ""}`.trim();
  if (run.status === "failed") return `Couldn't read the channel history${run.error ? ` — ${run.error}` : ""}.`;
  return `Importing… ${counts} so far.`;
}

/** Test helper — the store's dbOne is only used by create's live-run check in production. */
export async function backfillRunById(id: string): Promise<BackfillRun | null> {
  if (!dbConfigured()) return null;
  try {
    const row = await dbOne<BackfillRow>(`SELECT ${COLUMNS} FROM discord_backfills WHERE id = $1 LIMIT 1`, [id]);
    return row ? toRun(row) : null;
  } catch (error) {
    if (isDbNotSetupError(error)) return null;
    throw error;
  }
}
