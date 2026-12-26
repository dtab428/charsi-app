# Catalog sync — new-set auto-index

When a new Pokémon set comes out, the catalog ("our brain") needs its
cards. The catalog is file-based (`data/catalog/pokemon.json` for
English, sharded `data/catalog/pokemon-ja-*.json` for Japanese) and
baked into the deployment bundle, so a Vercel cron cannot update it at
runtime. Instead the daily sync detects new sets upstream, builds the
updated catalog files in memory, and opens a GitHub PR with them.
Merging the PR lands the cards in the next deploy — a newly ingested
card then resolves by name/set/number with no further work.

## How it runs

- Route: `GET /api/cron/catalog-sync` (`src/app/api/cron/catalog-sync/route.ts`),
  guarded by `cronGuard` (`CRON_SECRET` bearer, same as the other crons).
- Schedule: daily 14:00 UTC in `vercel.json` (after sales-import 13:00).
- Sources (same as the hand-run builders):
  - EN: PokemonTCG/pokemon-tcg-data — `sets/en.json` + `cards/en/{id}.json` via GitHub raw.
  - JA: TCGdex `/v2/ja/` — `/sets`, `/cards` (list), `/sets/{id}` and `/cards/{id}` details.
- Diff is by set id: a set id already in the catalog is never re-added;
  per-card dedup is by card id. A set already listed with zero local
  cards whose upstream cards list now has cards is backfilled the same
  way. An upstream set with zero fetchable cards is skipped, never
  ingested empty — TCGdex's set-list `cardCount` is not trusted for
  this (Dec 26: the 80 empty JA sets report `cardCount.total > 0`
  while `/v2/ja/cards` returns none of their cards).
- Bounded: only sets in the diff are fetched (usually zero or one),
  at most 2 sets / 500 cards per run; the rest waits for the next day.
- Set logo/symbol: EN keeps `images.symbol` from pokemon-tcg-data. JA
  takes a logo/symbol from the TCGdex set detail when it carries one;
  TCGdex currently carries none, so JA symbols stay `""` and the PR
  body says so — never invent a URL.
- JA is re-sharded before the push (`shardJaCatalog` in
  `src/lib/catalog-sync.ts`, a port of `scripts/shard-catalog-ja.py`).
  Re-sharding unchanged data reproduces the committed chunks byte for
  byte (covered by the shard-parity test), so a PR only touches chunks
  that actually changed.
- If an open PR already exists for the same head branch
  (`catalog-sync/<set>-<date>`), the run reports it instead of opening
  a duplicate.

## Response

Structured JSON: `{ ok, checked, newSets, filledSets, skipped, cardsAdded, pr, dryRun, errors }`.
`pr` is `"none"` (nothing new), `"dry-run"`, `"not-configured"`, or
`{ status: "created" | "exists", number, url }`. The PR body carries
set, card count, and run time — the PR body is the durable log; the
route also logs structured JSON lines for the Vercel runtime logs.

## Manual use

- `?dryRun=1` — diff + ingest build, no PR. Proves the path end to end.
- `?set=<id>` — limit the run to one upstream set id (`me7`, or `ja-M7`).

## Setup still needed (human steps)

- `GITHUB_CATALOG_TOKEN` in Vercel: a fine-grained token with
  contents:write + pull_requests:write on `dtab428/charsi-app`.
  Dan provides it via the Secure Vault — never in chat, code, or a
  command line. Until it is set, the run still diffs and builds but
  reports `pr: "not-configured"` instead of opening a PR.
  `GITHUB_CATALOG_REPO` overrides the repo (default `dtab428/charsi-app`).
- Each auto-opened set PR still needs a human merge (Dan merges
  promptly when asked).

## Tests

`src/lib/catalog-sync.test.ts` (diff, dedup, EN/JA row builders against
real upstream fixtures, romaji parity with the Python builder, shard
parity against the committed chunks, dry-run / not-configured / PR
creation / duplicate-PR / onlySet runs with stubbed fetch) and
`src/app/api/cron/catalog-sync/route.test.ts` (cron guard + dry-run
against the real catalog with matching upstream).

Live state, Dec 26 2026: no set exists upstream that the catalog lacks
(EN upstream 177 sets = local 177, newest me6 Delta Reign 2026/11/06;
JA upstream 204 sets, all in the catalog; the 80 empty JA sets still
have zero cards in TCGdex's cards list). So the live dry-run reports
nothing to do, and the end-to-end proof is the fixture run: a fake new
EN set + fake new JA set ingested through the real PR path, files
written as a merge would, then loaded via `getCatalog()` — the new
cards resolve by name/set/number through the Desk resolver
(`resolveText`).
