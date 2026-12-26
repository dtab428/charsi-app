import { toPublic, type IndexedCatalog } from "./catalog";
import { listAllInBucket, listCollection } from "./collection-store";
import { matchCollectionEntry, prefillFromCollection } from "./collection-match";
import { buildCompsSnapshot } from "./comps-snapshot";
import { buildAlertDMComponents, buildAlertDMEmbeds, buildAlertDMLead, discordConfigured, sendDiscordDM } from "./discord";
import { enrichDiscordPlan, planDiscordImport, type DraftCandidate } from "./discord-import";
import { messageToTradePost, type DiscordMessage } from "./discord-scrape";
import { isMessageImported, recordImport } from "./discord-scrape-store";
import { logSaleSeenFromUrl, logSaleUrlsFromText, type LogSaleSeenFn } from "./sale-url-parser";
import { wishlistMatchesForDrafts, type DraftedPostListing } from "./discord-wishlist";
import {
  channelSendsDiscord,
  clearDiscordDmFailures,
  DISCORD_DM_MAX_FAILURES,
  favoritesFromEntries,
  getAlertChannels,
  getSentListingIds,
  listEnabledAlertUsers,
  recordDiscordDmFailure,
  recordSentAlerts,
} from "./favorites-store";
import { createListing, findExistingSellerListing, getListingPhotoUrls, updateListing, type ExistingSellerListing } from "./marketplace-store";
import { printLabel } from "./prints";
import type { ImportMatch } from "./reddit-import";

/**
 * One Discord post → draft listings, shared by the 15-minute pull
 * (the backstop) and the gateway worker (the instant path, Dec 24).
 * Both paths run the same parse/match/slice rules — no-price →
 * Best Offer, multi-price → one listing per card, many cards + one
 * price → one lot, fuzzy text → OCR → vision → unmatched draft —
 * so a post drafts the same way however it arrives. Draft-first,
 * never auto-publish.
 *
 * Dedupe: a message is imported once (discord_imports). A failed
 * candidate leaves a 'failed' import row for itself (Dec 25: before
 * this, a failed candidate left NO row at all — no trace in Neon, no
 * log, just a `failed` count — so a whole pull could fail every
 * candidate and look like nothing happened). The 'failed' row is
 * visible in Neon and is NOT part of the seen set, so the next run
 * (or a backfill) retries the message instead of losing it. A failed
 * candidate's landed siblings still mark the message seen, so
 * retrying the whole message would re-draft the landed candidates —
 * that is why only the failed candidate, not the message, retries.
 * A draft whose import row itself fails to record is still counted
 * as drafted (the listing exists) and logged loudly — the next run
 * may re-draft it until the row lands.
 *
 * Repost rule (Dec 22, ~10:26pm — "one listing per seller per card;
 * reposts refresh/bump the existing one"): a NEW message from the
 * same seller for the same card identity (seller + card + print +
 * kind + company + grade) does NOT create a second listing. It
 * refreshes the seller's existing draft or live listing — new price
 * when the repost states one, the repost's photos first with the old
 * ones behind them, grade/cert/wear on drafts — and bumps its
 * updated_at, so it reads as fresh. The repost's message gets a
 * 'reposted' import row pointing at the same listing (never 'draft':
 * the Trades drafts list renders one row per 'draft' import row, so
 * a 'draft' repost row would show the same listing twice). No
 * wishlist DM fires for a refresh — it is not a new listing. Two
 * different cert numbers are two different slabs and never merge.
 * Lots (several cards, one price) and unmatched drafts (no card)
 * have no single-card identity, so they keep the old behavior: one
 * new draft per post.
 */

export type DiscordImportSource = "pull" | "gateway";

export type DiscordImportRunInput = {
  catalog: IndexedCatalog;
  message: DiscordMessage;
  guildId: string;
  channelId: string;
  origin: string;
  source: DiscordImportSource;
  /**
   * Messages already known-imported for this channel (the pull's
   * per-run set). When given, the fresh single-row check is skipped —
   * the pull already loaded the set. The gateway passes none and gets
   * the fresh check, so a message the pull just drafted is never
   * drafted twice.
   */
  seenIds?: Set<string>;
};

export type DiscordImportRunResult = {
  outcome: "drafted" | "skipped" | "ignored-bot" | "already-imported" | "failed" | "reposted";
  drafted: number;
  skipped: number;
  /** Always 0 now — no-price posts draft as Best Offer, never skip. Kept so run stats keep their shape. */
  skippedNoPrice: number;
  failed: number;
  /** Repost rule (Dec 22): reposts that refreshed an existing listing instead of drafting a new one. */
  reposted: number;
  collectionMatched: number;
  /** Slice 3b (log every sale seen): NEW price_sales rows logged from sale URLs in this message. Optional so older callers keep compiling. */
  salesLogged?: number;
  draftedListings: DraftedPostListing[];
  error?: string;
};

export type DiscordImportRunDeps = {
  planFn: typeof planDiscordImport;
  enrichFn: typeof enrichDiscordPlan;
  isImportedFn: typeof isMessageImported;
  recordImportFn: typeof recordImport;
  listCollectionFn: typeof listCollection;
  createListingFn: typeof createListing;
  buildCompsSnapshotFn: typeof buildCompsSnapshot;
  /** Repost rule (Dec 22): the seller's existing listing for this card identity, if any. */
  findExistingFn: typeof findExistingSellerListing;
  /** Repost rule (Dec 22): refreshes the existing listing in place (price, photos, bump). */
  updateListingFn: typeof updateListing;
  /** Slice 3b: the sale-URL logger for the bot hook — defaults to the real funnel. */
  logSaleFn?: LogSaleSeenFn;
};

export const defaultDiscordImportRunDeps: DiscordImportRunDeps = {
  planFn: planDiscordImport,
  enrichFn: enrichDiscordPlan,
  isImportedFn: isMessageImported,
  recordImportFn: recordImport,
  listCollectionFn: listCollection,
  createListingFn: createListing,
  buildCompsSnapshotFn: buildCompsSnapshot,
  findExistingFn: findExistingSellerListing,
  updateListingFn: updateListing,
  logSaleFn: logSaleSeenFromUrl,
};

/** The collection matcher only reads cardId/kind/company/grade/printSlug — the rest is filler from the catalog card. */
function matchForCandidate(catalog: IndexedCatalog, candidate: DraftCandidate): ImportMatch {
  const card = catalog.cards.find((entry) => entry.id === candidate.cardId);
  return {
    cardId: candidate.cardId ?? "",
    name: card?.alias ?? card?.name ?? "",
    setName: card?.set ?? "",
    number: card?.num ?? "",
    printedTotal: 0,
    printSlug: candidate.printSlug,
    kind: candidate.itemKind,
    company: candidate.company,
    grade: candidate.grade,
  };
}

export async function importDiscordPost(
  input: DiscordImportRunInput,
  depsInput: Partial<DiscordImportRunDeps> = {},
): Promise<DiscordImportRunResult> {
  const deps = { ...defaultDiscordImportRunDeps, ...depsInput };
  const empty: DiscordImportRunResult = {
    outcome: "skipped",
    drafted: 0,
    skipped: 0,
    skippedNoPrice: 0,
    failed: 0,
    reposted: 0,
    collectionMatched: 0,
    salesLogged: 0,
    draftedListings: [],
  };
  const normalized = messageToTradePost(input.message, input.guildId, input.channelId);
  // Bot messages never become listings — but they ARE conversation,
  // and server digests are built from discord_imports (§27, slice 24),
  // so record them as skipped: the bot's half of a thread (e.g. Dan's
  // Dec 25 mock conversation in the test channel) is digest material,
  // and a pop-count reply must never draft a listing. The gateway
  // handler returns "ignored-bot" before this runner, so in practice
  // the pull (the backstop) is what records them, within 15 minutes.
  // Counters stay 0 — this is not a skipped human post.
  if (normalized.isBot) {
    const alreadyImported = input.seenIds
      ? input.seenIds.has(input.message.id)
      : await deps.isImportedFn(input.message.id).catch(() => false);
    if (!alreadyImported) {
      await deps
        .recordImportFn({
          messageId: input.message.id,
          guildId: input.guildId,
          channelId: input.channelId,
          authorId: normalized.authorId,
          authorName: normalized.authorName,
          listingId: null,
          status: "skipped",
          messageText: input.message.content.slice(0, 2000),
        })
        .catch(() => undefined);
      if (input.seenIds) input.seenIds.add(input.message.id);
    }
    return { ...empty, outcome: "ignored-bot" };
  }
  const alreadyImported = input.seenIds
    ? input.seenIds.has(input.message.id)
    : await deps.isImportedFn(input.message.id).catch(() => false);
  if (alreadyImported) return { ...empty, outcome: "already-imported" };
  const rawText = input.message.content.slice(0, 2000);

  // Slice 3b (log every sale seen): a sale URL in the post — "just
  // sold this, here's the Goldin lot" — is logged into price_sales
  // through the same funnel as the collectors, before any draft
  // work. Additive only: it never touches the draft-insert path
  // below, never throws, and never changes the outcome — a post
  // that is only a sale link still drafts (or skips) exactly as it
  // would have. Both the pull and the gateway run this runner, so
  // one hook covers both arrival paths.
  empty.salesLogged = await logSaleUrlsFromText(input.message.content, input.catalog, deps.logSaleFn ?? logSaleSeenFromUrl).catch(() => 0);

  const plan = deps.planFn(input.catalog, normalized.post);
  if (plan.candidates.length === 0) {
    await deps.recordImportFn({
      messageId: input.message.id,
      guildId: input.guildId,
      channelId: input.channelId,
      authorId: normalized.authorId,
      authorName: normalized.authorName,
      listingId: null,
      status: "skipped",
      messageText: rawText,
    }).catch(() => undefined);
    if (input.seenIds) input.seenIds.add(input.message.id);
    return { ...empty, outcome: "skipped", skipped: 1 };
  }

  // Enrichment (OCR → vision → slicer) is best-effort: a failure
  // leaves the plan exactly as parsed, and the drafts still land.
  const enriched = await deps.enrichFn(input.catalog, plan, normalized.post).catch(() => plan);
  const attributes = plan.candidates[0]?.attributes;
  const result: DiscordImportRunResult = { ...empty, outcome: "drafted" };
  let failures = 0;

  for (const candidate of enriched.candidates) {
    try {
      let kind = candidate.itemKind;
      let company = candidate.company;
      let grade = candidate.grade;
      let printSlug = candidate.printSlug;
      let wear = candidate.itemKind === "raw" ? candidate.wear : null;
      let certNumber = candidate.certNumber;
      let photos = candidate.photos.slice(0, 6);
      let collectionEntryId: string | null = null;
      let compsSnapshot: Awaited<ReturnType<typeof buildCompsSnapshot>> = null;
      // Collection pre-fill + comps are per-card: a lot spans cards
      // and an unmatched draft has no card, so both skip them.
      if (candidate.kind === "card" && candidate.cardId) {
        try {
          const entries = await deps.listCollectionFn(normalized.authorId, "collections");
          const entry = matchCollectionEntry(entries, matchForCandidate(input.catalog, candidate), candidate.certNumber);
          if (entry) {
            const prefill = prefillFromCollection(entry);
            kind = prefill.kind;
            company = prefill.company;
            grade = prefill.grade;
            if (prefill.printSlug) printSlug = prefill.printSlug;
            wear = prefill.wear;
            certNumber = prefill.certNumber ?? candidate.certNumber;
            photos = [...prefill.photos, ...candidate.photos].filter((url, index, all) => all.indexOf(url) === index).slice(0, 6);
            collectionEntryId = entry.id;
            result.collectionMatched += 1;
          }
        } catch {
          // No pre-fill; the draft still builds from the post.
        }
        compsSnapshot = await deps.buildCompsSnapshotFn({ cardId: candidate.cardId, printSlug, company, grade }).catch(() => null);
      }
      const noteParts = [
        `Draft imported from Discord — review before publishing. ${normalized.messageUrl}`,
        candidate.note,
      ];
      if (collectionEntryId) noteParts.push("Matched to your collection — grade, cert, and slab photos came from your collection entry.");
      if (attributes?.shippingNotes) noteParts.push(`Shipping: ${attributes.shippingNotes}`);
      if (attributes?.openToOffers) noteParts.push("Open to offers.");
      // Repost rule (Dec 22): a new post for a card the seller already
      // has an open listing for refreshes that listing instead of
      // drafting a second one. The identity uses the post-prefill
      // values above, so a collection match that settles the grade
      // still reposts onto the same listing. Lots and unmatched drafts
      // skip this: no single-card identity to match on.
      if (candidate.kind === "card" && candidate.cardId) {
        const existing = await deps
          .findExistingFn({
            sellerId: normalized.authorId,
            cardId: candidate.cardId,
            printSlug,
            kind,
            company,
            grade,
          })
          .catch(() => null);
        // Two different cert numbers are two different slabs — the
        // repost is a second copy, not a refresh of the first. A
        // missing cert on either side does not block the match: the
        // repost may just not have named it.
        const certConflict = existing !== null && existing.certNumber !== null && certNumber !== null && existing.certNumber !== certNumber;
        if (existing !== null && !certConflict) {
          const mergedPhotos = [...photos, ...existing.photos]
            .filter((url, index, all) => url.length > 0 && all.indexOf(url) === index)
            .slice(0, 6);
          const patch: Parameters<typeof updateListing>[2] = { photos: mergedPhotos };
          // A priceless repost keeps the existing price — it never
          // wipes a price the first post stated.
          if (candidate.priceCents !== null) patch.priceCents = candidate.priceCents;
          // Grading edits are draft-only in updateListing (a live
          // listing's grade is settled); price + photos + the bump
          // still apply to a live one.
          if (existing.status === "draft") {
            patch.kind = kind;
            patch.company = company;
            patch.grade = grade;
            if (kind === "raw") patch.wear = wear;
            if (certNumber) patch.certNumber = certNumber;
          }
          // The photos patch is always present, so the UPDATE always
          // runs and updated_at always moves — that is the bump, even
          // when the repost states nothing new.
          const refreshed = await deps.updateListingFn(existing.id, normalized.authorId, patch).catch((error) => {
            console.error("[discord-import] repost refresh failed, falling back to a fresh draft", {
              messageId: input.message.id,
              guildId: input.guildId,
              channelId: input.channelId,
              listingId: existing.id,
              error: error instanceof Error ? error.message : String(error),
            });
            return null;
          });
          if (refreshed === null) {
            // The listing went away (sold/cancelled/ended) or the
            // price is locked (auction with bids) between the lookup
            // and the update. Gone → fall through and draft fresh;
            // still there → record the repost against it, never a
            // duplicate listing.
            const stillThere = await deps
              .findExistingFn({
                sellerId: normalized.authorId,
                cardId: candidate.cardId,
                printSlug,
                kind,
                company,
                grade,
              })
              .catch(() => null);
            if (stillThere) {
              await deps
                .recordImportFn({
                  messageId: input.message.id,
                  guildId: input.guildId,
                  channelId: input.channelId,
                  authorId: normalized.authorId,
                  authorName: normalized.authorName,
                  listingId: existing.id,
                  status: "reposted",
                  messageText: rawText,
                  collectionEntryId,
                })
                .catch(() => undefined);
              if (input.seenIds) input.seenIds.add(input.message.id);
              result.reposted += 1;
              continue;
            }
          } else {
            await deps
              .recordImportFn({
                messageId: input.message.id,
                guildId: input.guildId,
                channelId: input.channelId,
                authorId: normalized.authorId,
                authorName: normalized.authorName,
                listingId: existing.id,
                status: "reposted",
                messageText: rawText,
                collectionEntryId,
              })
              .catch(() => undefined);
            if (input.seenIds) input.seenIds.add(input.message.id);
            result.reposted += 1;
            continue;
          }
        }
      }
      // The create is its own step: a throw here is the draft
      // failing, and it must leave a trace — a 'failed' import row
      // (retryable, never in the seen set), a log line with the real
      // error, and the error on the result so the pull's run row can
      // carry it. Before Dec 25 this catch was bare: the error
      // vanished, the message left no row, and the pull reported
      // failed=29 with errors=[] while drafting nothing.
      let listing: Awaited<ReturnType<typeof createListing>>;
      try {
        listing = await deps.createListingFn({
          sellerId: normalized.authorId,
          sellerName: normalized.authorName,
          sellerAvatar: normalized.authorAvatar,
          cardId: candidate.cardId,
          printSlug,
          kind,
          company,
          grade,
          wear,
          quantity: candidate.quantity,
          priceCents: candidate.priceCents,
          notes: noteParts.join(" ").slice(0, 500),
          photos,
          certNumber,
          status: "draft",
          source: "discord",
          originRef: normalized.messageUrl,
          sourceGuildId: input.guildId,
          sourceMessageId: input.message.id,
          sourceChannelId: input.channelId,
          origin: "auto",
          compsSnapshot,
          lotItems: candidate.lotItems,
        });
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        failures += 1;
        result.failed += 1;
        if (!result.error) result.error = detail;
        console.error("[discord-import] draft failed", {
          messageId: input.message.id,
          guildId: input.guildId,
          channelId: input.channelId,
          cardId: candidate.cardId,
          kind: candidate.kind,
          error: detail,
        });
        await deps
          .recordImportFn({
            messageId: input.message.id,
            guildId: input.guildId,
            channelId: input.channelId,
            authorId: normalized.authorId,
            authorName: normalized.authorName,
            listingId: null,
            status: "failed",
            messageText: rawText,
          })
          .catch(() => undefined);
        continue;
      }
      try {
        await deps.recordImportFn({
          messageId: input.message.id,
          guildId: input.guildId,
          channelId: input.channelId,
          authorId: normalized.authorId,
          authorName: normalized.authorName,
          listingId: listing.id,
          status: "draft",
          messageText: rawText,
          collectionEntryId,
        });
      } catch (error) {
        // The draft exists; only its dedupe row is missing. Count it
        // as drafted (it is) and say so loudly — the next run may
        // re-draft this message until the row lands.
        const detail = error instanceof Error ? error.message : String(error);
        console.error("[discord-import] draft created but import row failed", {
          messageId: input.message.id,
          guildId: input.guildId,
          channelId: input.channelId,
          listingId: listing.id,
          error: detail,
        });
      }
      if (input.seenIds) input.seenIds.add(input.message.id);
      result.drafted += 1;
      // Wishlist DMs need a card: unmatched drafts (no card yet) are
      // left out; lots DM on their first card. A null price matches
      // any favorite on card+grade — the DM line reads "price not
      // shown" instead of a number.
      if (candidate.kind !== "unmatched" && candidate.cardId) {
        result.draftedListings.push({
          id: listing.id,
          cardId: candidate.cardId,
          printSlug,
          priceCents: candidate.priceCents,
          sellerName: normalized.authorName,
          sellerId: normalized.authorId,
          company,
          grade,
          createdAt: new Date().toISOString(),
          authorId: normalized.authorId,
        });
      }
    } catch {
      // Defensive: anything else that threw while building the
      // candidate (the build steps are individually caught, so this
      // should not happen). Count it and leave a failed row like a
      // create failure, so the message stays visible and retryable
      // instead of vanishing.
      failures += 1;
      result.failed += 1;
      if (!result.error) result.error = "Draft failed while building the candidate.";
      console.error("[discord-import] draft failed while building the candidate", {
        messageId: input.message.id,
        guildId: input.guildId,
        channelId: input.channelId,
        cardId: candidate.cardId,
        kind: candidate.kind,
      });
      await deps
        .recordImportFn({
          messageId: input.message.id,
          guildId: input.guildId,
          channelId: input.channelId,
          authorId: normalized.authorId,
          authorName: normalized.authorName,
          listingId: null,
          status: "failed",
          messageText: rawText,
        })
        .catch(() => undefined);
    }
  }
  if (result.drafted === 0 && failures > 0) result.outcome = "failed";
  else if (result.drafted === 0 && result.reposted > 0) result.outcome = "reposted";
  return result;
}

/**
 * Wishlist-match DMs for freshly drafted Discord listings — the
 * slice-8 phase, moved out of the pull route so the gateway sends
 * the same DMs for its instant drafts. One DM per user per call, at
 * most; a failed DM is logged, not recorded, and never fails the
 * caller. Best-effort throughout.
 */
export async function sendWishlistDMsForDrafts(input: {
  catalog: IndexedCatalog;
  origin: string;
  draftedListings: DraftedPostListing[];
}): Promise<{ sent: number; failed: number }> {
  const out = { sent: 0, failed: 0 };
  if (input.draftedListings.length === 0 || !discordConfigured()) return out;
  try {
    const users = await listEnabledAlertUsers(50);
    const channelsByUser = await getAlertChannels(users.map((user) => user.userId));
    const wishlists = await listAllInBucket("wishlists");
    const byUser = new Map(wishlists.map((entry) => [entry.userId, entry.entries]));
    const sentIdsByUser = new Map<string, Set<string>>();
    for (const user of users) {
      try {
        sentIdsByUser.set(
          user.userId,
          await getSentListingIds(
            user.userId,
            input.draftedListings.map((listing) => listing.id),
          ),
        );
      } catch {
        sentIdsByUser.set(user.userId, new Set());
      }
    }
    const since = new Date(Date.now() - 25 * 60 * 60 * 1000);
    const matches = wishlistMatchesForDrafts(
      input.draftedListings,
      users.map((user) => ({ userId: user.userId, favorites: favoritesFromEntries(byUser.get(user.userId) ?? []) })),
      sentIdsByUser,
      since,
    );
    for (const [userId, listings] of matches) {
      const preference = channelsByUser.get(userId) ?? { channel: "email" as const, dmFailures: 0 };
      if (!channelSendsDiscord(preference.channel) || preference.dmFailures >= DISCORD_DM_MAX_FAILURES) continue;
      // Rich identity (Dec 25, ~01:28am): set + number from the catalog,
      // the copy's grade, and the draft's own photo first with the
      // catalog art behind it — same shape as the cron's alerts.
      const photos = await getListingPhotoUrls(listings.map((listing) => listing.id)).catch(() => new Map<string, string>());
      const alertListings = listings.map((listing) => {
        const raw = input.catalog.cards.find((card) => card.id === listing.cardId);
        const pub = raw ? toPublic(input.catalog, raw) : null;
        return {
          // English display name (Dec 25, ~01:43am): the catalog alias
          // ("Shining Mew"), never the raw native name ("ひかるミュウ").
          cardName: pub?.name ?? listing.cardId,
          printLabel: printLabel(listing.printSlug),
          // A priceless draft has no price to show — the DM line reads
          // "price not shown" for 0.
          priceCents: listing.priceCents ?? 0,
          url: `${input.origin}/listings/${listing.id}`,
          setName: pub?.setName,
          setNumber: pub?.number,
          gradeLabel: listing.company && listing.grade ? `${listing.company} ${listing.grade}` : "Raw",
          thumbnailUrl: photos.get(listing.id) ?? pub?.small ?? undefined,
          unresolved: raw ? undefined : true,
        };
      });
      // Human lead from the NL bot (main) names the card + price; the
      // link buttons are the rich-alert tap targets (Dec 25, ~01:30am).
      const dm = await sendDiscordDM(
        userId,
        buildAlertDMEmbeds(alertListings),
        buildAlertDMComponents(alertListings),
        buildAlertDMLead(alertListings),
      );
      if (dm.ok) {
        out.sent += 1;
        await clearDiscordDmFailures(userId);
        await recordSentAlerts(
          userId,
          listings.map((listing) => listing.id),
        ).catch(() => undefined);
      } else {
        out.failed += 1;
        await recordDiscordDmFailure(userId);
      }
    }
  } catch {
    // The DM phase never fails the caller.
  }
  return out;
}
