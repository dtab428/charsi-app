import { after } from "next/server";
import { verifyDiscordInteraction } from "@/lib/discord";
import {
  BOT_STAGE_TIMEOUT_MS,
  cardSummary,
  parseBotGrader,
  parseBotSort,
  parseGradeAsk,
  printsForBotCard,
  publicCardForSummary,
  resolveCardQuery,
  runAsk,
  runAskForCard,
  runCardDetail,
  runCardDetailForCard,
  runLastsoldForCard,
  runLastsoldLookup,
  runListingsLookup,
  runPriceForCard,
  runPriceLookup,
  searchListingsForCard,
  soldPrintSlug,
  type BotGrader,
  type BotSort,
} from "@/lib/discord-commands";
import {
  ASK_FAILED,
  buildAskBody,
  buildAskEmbed,
  buildCardEmbed,
  buildFavoriteButton,
  buildFavoritesEmbed,
  buildHelpBody,
  buildLastsoldEmbeds,
  buildListingsEmbeds,
  buildNoMatchBody,
  buildPopcountEmbeds,
  buildPriceEmbed,
  decodeClaimButtonId,
  decodeDisambiguationId,
  decodeFavoriteButtonId,
  decodeSaleRemovalButtonId,
  decodeTicketButtonId,
  decodeWatchDisambiguationId,
  editOriginalBestEffort,
  favoriteButtonIsYours,
  interactionUserId,
  parseInteractionOptions,
  runWithDeadline,
  saleRemovalButtonIsYours,
  sendFollowupBestEffort,
  ticketButtonIsYours,
  type DiscordInteraction,
} from "@/lib/discord-interactions";
import {
  announceDropLive,
  claimDropUnit,
  claimErrorMessage,
  createDrop,
  dropClaimMessage,
  dropScheduledMessage,
  parseDropListingRef,
  parseDropStart,
  DROP_MAX_STOCK,
  DropSetupError,
} from "@/lib/drops";
import { dollarsToCents } from "@/lib/marketplace";
import { withTimeout } from "@/lib/timeout";
import { defaultTicketStore, parseTicketListingRef, parseTicketMessage } from "@/lib/tickets";
import { buildBugTicketMessage, bugTicketSubject, notifyDanOfBugReport, parseBugWhere } from "@/lib/bug-report";
import { snapshotForOrder } from "@/lib/order-ticket";
import { formatTicketPrefill, isTicketCategory, orderTicketSubject, ticketCategoryNeedsPhotos } from "@/lib/ticket-categories";
import { listCollection, removeFromCollection } from "@/lib/collection-store";
import { decodeDigestRemoveButtonId } from "@/lib/wishlist-digest";
import { getListing } from "@/lib/marketplace-store";
import { decrementCollectionForSale } from "@/lib/sale-sync";
import { parsePopGrader, runPopcountForCard, runPopcountLookup, type PopGrader } from "@/lib/popcount";
import type { GradeAsk } from "@/lib/listing-match";
import { appOrigin } from "@/lib/session";
import { getCatalog } from "@/lib/catalog";
import { cardHref } from "@/lib/printing";
import { discordLimited } from "@/lib/discord-rate-limit";
import {
  alertsStatusLine,
  applyAlertsSetting,
  defaultAlertStore,
  defaultWatchStore,
  detectFavoriteIntent,
  favoriteCard,
  favoriteConfirmation,
  favoriteEntryLabel,
  favoriteLabel,
  gradeFromQuery,
  listFavorites,
  parseAlertsSetting,
  parseMaxPrice,
  removeConfirmation,
  removeFavorite,
  watchCard,
  watchConfirmation,
  type WatchAction,
} from "@/lib/discord-watch";
import { getAlertSettings } from "@/lib/favorites-store";
import { parseEbayItemUrl } from "@/lib/ebay-import";
import {
  createListingWatch,
  listingWatchReplyText,
  watchLabel,
} from "@/lib/ebay-listing-watch";
import { defaultListingWatchStore } from "@/lib/ebay-listing-watch-store";

/**
 * Discord interactions endpoint (slice 2: /listings + /card, hardened
 * after Dan's Dec 21 live test). Discord POSTs every slash command
 * and button click here; the endpoint verifies the Ed25519 signature
 * before doing any work, answers PINGs, and dispatches. Every command
 * and button that does a lookup acks deferred first (type 5 for
 * commands, type 6 for components) and answers by follow-up in
 * after() — on a Vercel cold start even the catalog load can exceed
 * Discord's 3-second ack window, which is what timed Dan's first
 * /card out. The only inline (type 4) answers are instant static
 * rejections — empty input, bad grade/sort, unknown command, expired
 * button — which do no lookup at all.
 *
 * Deferred replies are guaranteed, never left on "Thinking": every
 * after() runs through runWithDeadline with a hard 12s deadline
 * (stage deadlines inside the lookup functions bound the known slow
 * calls to 5s each), the follow-up/edit is best-effort with a retry,
 * and the first delivery wins so a late answer never double-posts
 * after the timeout message. This is the fix for the 2026-12-21 /ask
 * hang, where the Neon DB query had no timeout and the follow-up
 * never arrived.
 *
 * No bot token is needed here: follow-ups use the interaction token.
 * DISCORD_PUBLIC_KEY must be set in Vercel or every call 503s.
 */

export async function POST(request: Request) {
  const raw = await request.text();
  const publicKey = process.env.DISCORD_PUBLIC_KEY?.trim() ?? "";
  if (!publicKey) {
    return Response.json({ error: "Discord bot is not configured. Set DISCORD_PUBLIC_KEY in Vercel." }, { status: 503 });
  }
  const signature = request.headers.get("x-signature-ed25519") ?? "";
  const timestamp = request.headers.get("x-signature-timestamp") ?? "";
  if (!verifyDiscordInteraction(publicKey, signature, timestamp, raw)) {
    return Response.json({ error: "Bad signature." }, { status: 401 });
  }
  let interaction: DiscordInteraction;
  try {
    interaction = JSON.parse(raw) as DiscordInteraction;
  } catch {
    return Response.json({ error: "Bad JSON." }, { status: 400 });
  }
  if (interaction.type === 1) return Response.json({ type: 1 });
  const origin = appOrigin(request);
  const appId = process.env.DISCORD_CLIENT_ID?.trim() ?? "";
  const token = interaction.token ?? "";
  if (interaction.type === 2) return handleCommand(interaction, origin, appId, token);
  if (interaction.type === 3) return handleComponent(interaction, origin, appId, token);
  return Response.json({ error: "Unknown interaction type." }, { status: 400 });
}

const BAD_GRADE = "Grade looks like 'PSA 8', 'BGS 9.5', or '8'.";
const BAD_SORT = "Sort is 'newest' or 'ending-soonest'.";
const BAD_GRADER = "Grader is 'PSA', 'BGS', or 'CGC'.";
const LOOKUP_FAILED = "Something went wrong looking that up. Try again in a moment.";
/** Hard deadline for a deferred command/button's work (see runWithDeadline). Stage deadlines inside the lookups are 5s each, so 12s leaves room for detail + Gemini back to back. */
const DEFERRED_TIMEOUT_MS = 12_000;
const DEFERRED_TIMEOUT = "That took too long — try again in a moment.";

type Deliver = (body: Record<string, unknown>) => Promise<boolean>;

/** Run deferred command work in after() with the hard deadline; the reply goes by follow-up. */
function afterCommand(run: (send: Deliver) => Promise<void>, appId: string, token: string): void {
  after(() =>
    runWithDeadline(
      run,
      (body) => sendFollowupBestEffort(appId, token, body),
      { content: DEFERRED_TIMEOUT },
      { content: LOOKUP_FAILED },
      DEFERRED_TIMEOUT_MS,
    ),
  );
}

/** Same, for button clicks: the reply edits the original message instead of following up. */
function afterComponent(run: (send: Deliver) => Promise<void>, appId: string, token: string, failedContent: string): void {
  after(() =>
    runWithDeadline(
      run,
      (body) => editOriginalBestEffort(appId, token, body),
      { content: DEFERRED_TIMEOUT, components: [] },
      { content: failedContent, components: [] },
      DEFERRED_TIMEOUT_MS,
    ),
  );
}

/**
 * Same, for button clicks whose reply is a new message instead of an
 * edit: the Favorite button confirms in a follow-up so the /card or
 * /ask embed it sits on stays put.
 */
function afterComponentFollowup(run: (send: Deliver) => Promise<void>, appId: string, token: string, failedContent: string): void {
  after(() =>
    runWithDeadline(
      run,
      (body) => sendFollowupBestEffort(appId, token, body),
      { content: DEFERRED_TIMEOUT },
      { content: failedContent },
      DEFERRED_TIMEOUT_MS,
    ),
  );
}

function parseGradeOption(value: string | undefined): { grade: GradeAsk | "raw" | null; error: string | null } {
  if (value === undefined) return { grade: null, error: null };
  const grade = parseGradeAsk(value);
  if (value.trim() !== "" && grade === null) return { grade: null, error: BAD_GRADE };
  return { grade, error: null };
}

function parseGraderOption(value: string | undefined): { grader: BotGrader | null; error: string | null } {
  if (value === undefined) return { grader: null, error: null };
  const grader = parseBotGrader(value);
  if (value.trim() !== "" && !grader) return { grader: null, error: BAD_GRADER };
  return { grader, error: null };
}

function parseSortOption(value: string | undefined): { sort: BotSort; error: string | null } {
  const sort = parseBotSort(value ?? "newest");
  if (!sort) return { sort: "newest", error: BAD_SORT };
  return { sort, error: null };
}

async function handleCommand(interaction: DiscordInteraction, origin: string, appId: string, token: string): Promise<Response> {
  const name = interaction.data?.name ?? "";
  // Slice 5 commands are per-user rate-limited (discord-rate-limit):
  // a busy channel's users each get their own budget, and a limited
  // user costs no lookup or store write. Older commands keep their
  // existing behavior.
  if (name === "watch" || name === "unwatch" || name === "favorite" || name === "unfavorite" || name === "favorites" || name === "alerts" || name === "help" || name === "drop" || name === "claim" || name === "ticket" || name === "report" || name === "watch-listing" || name === "unwatch-listing" || name === "watches") {
    const callerId = interactionUserId(interaction);
    if (callerId && discordLimited(callerId, name)) {
      return Response.json({ type: 4, data: { content: "Slow down — give it a minute before another one." } });
    }
  }
  if (name === "card") {
    const { card } = parseInteractionOptions(interaction.data);
    if (!card.trim()) {
      return Response.json({ type: 4, data: { content: "Tell me which card — /card needs a card name." } });
    }
    const callerId = interactionUserId(interaction);
    const run = async (send: Deliver) => {
      try {
        const result = await runCardDetail(card);
        const body = result.ok
          ? { embeds: [buildCardEmbed(result, origin)], components: buildFavoriteButton(result.card, result.finish, callerId) }
          : buildNoMatchBody(card, result, "card", null, "newest", result.finish, origin);
        await send(body);
      } catch (error) {
        const content = error instanceof RangeError ? "Keep it to one card — /card takes a single card name." : LOOKUP_FAILED;
        await send({ content });
      }
    };
    // Without an interaction token there is no follow-up to send, so
    // answer inline and accept the wait instead of answering nothing.
    if (!token) {
      try {
        const result = await runCardDetail(card);
        const data = result.ok
          ? { embeds: [buildCardEmbed(result, origin)], components: buildFavoriteButton(result.card, result.finish, callerId) }
          : buildNoMatchBody(card, result, "card", null, "newest", result.finish, origin);
        return Response.json({ type: 4, data });
      } catch (error) {
        const content = error instanceof RangeError ? "Keep it to one card — /card takes a single card name." : LOOKUP_FAILED;
        return Response.json({ type: 4, data: { content } });
      }
    }
    afterCommand(run, appId, token);
    return Response.json({ type: 5 });
  }
  if (name === "listings") {
    const options = parseInteractionOptions(interaction.data);
    if (!options.card.trim()) {
      return Response.json({ type: 4, data: { content: "Tell me which card — /listings needs a card name." } });
    }
    const parsedGrade = parseGradeOption(options.grade);
    if (parsedGrade.error) return Response.json({ type: 4, data: { content: parsedGrade.error } });
    const parsedSort = parseSortOption(options.sort);
    if (parsedSort.error) return Response.json({ type: 4, data: { content: parsedSort.error } });
    const grade = parsedGrade.grade;
    const sort = parsedSort.sort;
    const run = async (send: Deliver) => {
      try {
        const result = await runListingsLookup(options.card, grade, sort);
        const body = result.ok
          ? { embeds: buildListingsEmbeds(result, origin) }
          : buildNoMatchBody(options.card, result, "listings", grade, sort, result.finish, origin);
        await send(body);
      } catch (error) {
        const content = error instanceof RangeError ? "Keep it to one card — /listings takes a single card name." : LOOKUP_FAILED;
        await send({ content });
      }
    };
    // Without an interaction token there is no follow-up to send, so
    // answer inline and accept the wait instead of answering nothing.
    if (!token) {
      try {
        const result = await runListingsLookup(options.card, grade, sort);
        const data = result.ok
          ? { embeds: buildListingsEmbeds(result, origin) }
          : buildNoMatchBody(options.card, result, "listings", grade, sort, result.finish, origin);
        return Response.json({ type: 4, data });
      } catch (error) {
        const content = error instanceof RangeError ? "Keep it to one card — /listings takes a single card name." : LOOKUP_FAILED;
        return Response.json({ type: 4, data: { content } });
      }
    }
    afterCommand(run, appId, token);
    return Response.json({ type: 5 });
  }
  if (name === "ask") {
    const { question } = parseInteractionOptions(interaction.data);
    if (!question.trim()) {
      return Response.json({ type: 4, data: { content: "Ask me about a card — /ask needs a question with a card in it." } });
    }
    const callerId = interactionUserId(interaction);
    const run = async (send: Deliver) => {
      try {
        const result = await runAsk(question, { userId: callerId });
        await send(buildAskBody(result, origin, question, callerId));
      } catch (error) {
        const content = error instanceof RangeError ? "Keep it to one question — /ask takes a single question." : ASK_FAILED;
        await send({ content });
      }
    };
    // Without an interaction token there is no follow-up to send, so
    // answer inline and accept the wait instead of answering nothing.
    if (!token) {
      try {
        const result = await runAsk(question, { userId: callerId });
        return Response.json({ type: 4, data: buildAskBody(result, origin, question, callerId) });
      } catch (error) {
        const content = error instanceof RangeError ? "Keep it to one question — /ask takes a single question." : ASK_FAILED;
        return Response.json({ type: 4, data: { content } });
      }
    }
    afterCommand(run, appId, token);
    return Response.json({ type: 5 });
  }
  if (name === "lastsold") {
    const options = parseInteractionOptions(interaction.data);
    if (!options.card.trim()) {
      return Response.json({ type: 4, data: { content: "Tell me which card — /lastsold needs a card name." } });
    }
    const parsedGrade = parseGradeOption(options.grade);
    if (parsedGrade.error) return Response.json({ type: 4, data: { content: parsedGrade.error } });
    const parsedGrader = parseGraderOption(options.grader);
    if (parsedGrader.error) return Response.json({ type: 4, data: { content: parsedGrader.error } });
    const grade = parsedGrade.grade;
    const grader = parsedGrader.grader;
    if (grade === "raw" && grader) {
      return Response.json({ type: 4, data: { content: "A grader needs a grade — try /lastsold <card> 8 with the grader you want." } });
    }
    const run = async (send: Deliver) => {
      try {
        const result = await runLastsoldLookup(options.card, grade, grader);
        const body = result.ok
          ? { embeds: buildLastsoldEmbeds(result, origin) }
          : buildNoMatchBody(options.card, result, "lastsold", grade, "newest", result.finish, origin, "", grader);
        await send(body);
      } catch (error) {
        const content = error instanceof RangeError ? "Keep it to one card — /lastsold takes a single card name." : LOOKUP_FAILED;
        await send({ content });
      }
    };
    // Without an interaction token there is no follow-up to send, so
    // answer inline and accept the wait instead of answering nothing.
    if (!token) {
      try {
        const result = await runLastsoldLookup(options.card, grade, grader);
        const data = result.ok
          ? { embeds: buildLastsoldEmbeds(result, origin) }
          : buildNoMatchBody(options.card, result, "lastsold", grade, "newest", result.finish, origin, "", grader);
        return Response.json({ type: 4, data });
      } catch (error) {
        const content = error instanceof RangeError ? "Keep it to one card — /lastsold takes a single card name." : LOOKUP_FAILED;
        return Response.json({ type: 4, data: { content } });
      }
    }
    afterCommand(run, appId, token);
    return Response.json({ type: 5 });
  }
  if (name === "price") {
    const options = parseInteractionOptions(interaction.data);
    if (!options.card.trim()) {
      return Response.json({ type: 4, data: { content: "Tell me which card — /price needs a card name." } });
    }
    const parsedGrade = parseGradeOption(options.grade);
    if (parsedGrade.error) return Response.json({ type: 4, data: { content: parsedGrade.error } });
    const grade = parsedGrade.grade;
    const run = async (send: Deliver) => {
      try {
        const result = await runPriceLookup(options.card, grade);
        const body = result.ok
          ? { embeds: [buildPriceEmbed(result, origin)] }
          : buildNoMatchBody(options.card, result, "price", grade, "newest", result.finish, origin);
        await send(body);
      } catch (error) {
        const content = error instanceof RangeError ? "Keep it to one card — /price takes a single card name." : LOOKUP_FAILED;
        await send({ content });
      }
    };
    // Without an interaction token there is no follow-up to send, so
    // answer inline and accept the wait instead of answering nothing.
    if (!token) {
      try {
        const result = await runPriceLookup(options.card, grade);
        const data = result.ok
          ? { embeds: [buildPriceEmbed(result, origin)] }
          : buildNoMatchBody(options.card, result, "price", grade, "newest", result.finish, origin);
        return Response.json({ type: 4, data });
      } catch (error) {
        const content = error instanceof RangeError ? "Keep it to one card — /price takes a single card name." : LOOKUP_FAILED;
        return Response.json({ type: 4, data: { content } });
      }
    }
    afterCommand(run, appId, token);
    return Response.json({ type: 5 });
  }
  if (name === "popcount") {
    const options = parseInteractionOptions(interaction.data);
    if (!options.card.trim()) {
      return Response.json({ type: 4, data: { content: "Tell me which card — /popcount needs a card name." } });
    }
    const parsedGrade = parseGradeOption(options.grade);
    if (parsedGrade.error) return Response.json({ type: 4, data: { content: parsedGrade.error } });
    const grade = parsedGrade.grade;
    if (grade === "raw") {
      return Response.json({ type: 4, data: { content: "Popcount needs a grade like '8', or leave it blank for the full ladder." } });
    }
    const grader: PopGrader = parsePopGrader(options.grader) ?? "PSA";
    const run = async (send: Deliver) => {
      try {
        const result = await runPopcountLookup(options.card, grade, grader);
        const body = result.ok
          ? { embeds: buildPopcountEmbeds(result, origin) }
          : buildNoMatchBody(options.card, result, "popcount", grade, "newest", result.finish, origin, "", grader);
        await send(body);
      } catch (error) {
        const content = error instanceof RangeError ? "Keep it to one card — /popcount takes a single card name." : LOOKUP_FAILED;
        await send({ content });
      }
    };
    // Without an interaction token there is no follow-up to send, so
    // answer inline and accept the wait instead of answering nothing.
    if (!token) {
      try {
        const result = await runPopcountLookup(options.card, grade, grader);
        const data = result.ok
          ? { embeds: buildPopcountEmbeds(result, origin) }
          : buildNoMatchBody(options.card, result, "popcount", grade, "newest", result.finish, origin, "", grader);
        return Response.json({ type: 4, data });
      } catch (error) {
        const content = error instanceof RangeError ? "Keep it to one card — /popcount takes a single card name." : LOOKUP_FAILED;
        return Response.json({ type: 4, data: { content } });
      }
    }
    afterCommand(run, appId, token);
    return Response.json({ type: 5 });
  }
  if (name === "watch" || name === "favorite" || name === "unwatch" || name === "unfavorite") {
    return handleWatchFamily(name, interaction, origin, appId, token);
  }
  if (name === "watch-listing" || name === "unwatch-listing" || name === "watches") {
    return handleListingWatchFamily(name, interaction, origin, appId, token);
  }
  if (name === "favorites") {
    const callerId = interactionUserId(interaction);
    if (!callerId) {
      return Response.json({ type: 4, data: { content: "I couldn't tell who you are — run the command again." } });
    }
    const work = async (): Promise<Record<string, unknown>> => {
      const entries = await listFavorites(defaultWatchStore, callerId);
      const catalog = getCatalog();
      const rows = entries.map((entry) => {
        const card = catalog.cards.find((candidate) => candidate.id === entry.cardId);
        return {
          label: favoriteEntryLabel(entry, card?.name ?? null),
          url: card ? `${origin}${cardHref(card.id)}` : `${origin}/favorites`,
        };
      });
      return { embeds: [buildFavoritesEmbed(rows, origin)] };
    };
    const run = async (send: Deliver) => {
      try {
        await send(await work());
      } catch {
        await send({ content: LOOKUP_FAILED });
      }
    };
    // Without an interaction token there is no follow-up to send, so
    // answer inline and accept the wait instead of answering nothing.
    if (!token) {
      try {
        return Response.json({ type: 4, data: await work() });
      } catch {
        return Response.json({ type: 4, data: { content: LOOKUP_FAILED } });
      }
    }
    afterCommand(run, appId, token);
    return Response.json({ type: 5 });
  }
  if (name === "alerts") {
    const callerId = interactionUserId(interaction);
    if (!callerId) {
      return Response.json({ type: 4, data: { content: "I couldn't tell who you are — run the command again." } });
    }
    const options = parseInteractionOptions(interaction.data);
    const setting = parseAlertsSetting(options.setting);
    if (options.setting !== undefined && !setting) {
      return Response.json({ type: 4, data: { content: "Setting is off, on, email, discord, or both." } });
    }
    // The reply may show the caller's own email, so it is ephemeral:
    // the deferred response carries flags 64 and the follow-up stays
    // ephemeral with it. Nothing about alerts ever shows in-channel.
    const work = async (): Promise<Record<string, unknown>> => {
      if (!setting) {
        const settings = await getAlertSettings(callerId);
        return { content: alertsStatusLine(settings) };
      }
      const applied = await applyAlertsSetting(defaultAlertStore, callerId, setting);
      if (!applied.ok) return { content: applied.error };
      const note = applied.note ? `\n${applied.note}` : "";
      return { content: `${alertsStatusLine(applied.settings)}${note}` };
    };
    const run = async (send: Deliver) => {
      try {
        await send(await work());
      } catch {
        await send({ content: LOOKUP_FAILED });
      }
    };
    // Without an interaction token there is no follow-up to send, so
    // answer inline (still ephemeral) and accept the wait instead of
    // answering nothing.
    if (!token) {
      try {
        return Response.json({ type: 4, data: { ...(await work()), flags: 64 } });
      } catch {
        return Response.json({ type: 4, data: { content: LOOKUP_FAILED, flags: 64 } });
      }
    }
    afterCommand(run, appId, token);
    return Response.json({ type: 5, data: { flags: 64 } });
  }
  if (name === "help") {
    // Static — no lookup, no store, no defer. The rate limit above is
    // the only guard, so a help spam costs nothing.
    return Response.json({ type: 4, data: buildHelpBody() });
  }
  if (name === "drop") {
    // Slice 13: schedule a live drop. The seller is the caller; the
    // announcement goes to the channel the command ran in. The drop
    // is created as a DRAFT — the seller publishes it on Charsi with
    // photos before the set time, or it never goes live (the normal
    // publish gate, including the slice-9 timestamp attestation).
    const options = parseInteractionOptions(interaction.data);
    const callerId = interactionUserId(interaction);
    const callerName = interaction.member?.user?.username ?? interaction.user?.username ?? "seller";
    if (!callerId) {
      return Response.json({ type: 4, data: { content: "I couldn't tell who you are — run the command again." } });
    }
    if (!options.card.trim()) {
      return Response.json({ type: 4, data: { content: "Tell me which card — /drop needs a card name." } });
    }
    if (options.price === undefined) {
      return Response.json({ type: 4, data: { content: "Tell me the price — /drop needs a price per unit, e.g. $50." } });
    }
    if (options.stock === undefined) {
      return Response.json({ type: 4, data: { content: "Tell me the stock — /drop needs how many units, 1–100." } });
    }
    if (!options.starts?.trim()) {
      return Response.json({ type: 4, data: { content: "Tell me when it goes live — /drop needs a start like 'in 2h'." } });
    }
    const parsedGrade = parseGradeOption(options.grade);
    if (parsedGrade.error) return Response.json({ type: 4, data: { content: parsedGrade.error } });
    const grade = gradeFromQuery(options.card, parsedGrade.grade);
    const priceCents = dollarsToCents(options.price.replace(/^\$\s?/, "").replace(/,/g, ""));
    if (priceCents === null) {
      return Response.json({ type: 4, data: { content: "Price looks like $50 — between $0.50 and $100,000 per unit." } });
    }
    const stock = options.stock;
    if (!Number.isInteger(stock) || stock < 1 || stock > DROP_MAX_STOCK) {
      return Response.json({ type: 4, data: { content: `Stock is 1–${DROP_MAX_STOCK} units.` } });
    }
    const startsAt = parseDropStart(options.starts);
    if (!startsAt) {
      return Response.json({ type: 4, data: { content: "Starts looks like 'in 2h' or '2026-12-23T18:00:00Z' — within the next 30 days." } });
    }
    const channelId = interaction.channel_id ?? null;
    const guildId = interaction.guild_id ?? null;
    const work = async (): Promise<Record<string, unknown>> => {
      const resolved = resolveCardQuery(options.card);
      if (!resolved.card) {
        // No disambiguation buttons: the drop's price/stock/starts
        // don't fit on a button, so the reply names the candidates
        // and the seller runs /drop again with the exact card.
        if (resolved.alternatives.length === 0) {
          return { content: `I couldn't find a card matching “${options.card}”. Try the full card name, e.g. “Karen's Umbreon”.` };
        }
        const names = resolved.alternatives.map((card) => `${card.name} · ${card.setName} #${card.number}`).join("\n");
        return { content: `I found a few cards matching “${options.card}” — run /drop again with the exact card name:\n${names}` };
      }
      const card = cardSummary(resolved.card);
      const prints = await withTimeout(printsForBotCard(resolved.card), BOT_STAGE_TIMEOUT_MS, "prints").catch((): never[] => []);
      const printSlug = soldPrintSlug(prints, resolved.finish);
      try {
        const listing = await createDrop({
          sellerId: callerId,
          sellerName: callerName,
          cardId: card.id,
          printSlug,
          kind: grade && grade !== "raw" ? "graded" : "raw",
          company: grade && grade !== "raw" ? grade.company : null,
          grade: grade && grade !== "raw" ? grade.grade : null,
          priceCents,
          stock,
          startsAt,
          channelId,
          guildId,
        });
        return {
          content: dropScheduledMessage({
            cardName: card.name,
            priceCents,
            stock,
            startsAt,
            listingUrl: `${origin}/listings/${listing.id}`,
            channelName: null,
          }),
        };
      } catch (error) {
        if (error instanceof DropSetupError) return { content: error.message };
        throw error;
      }
    };
    const run = async (send: Deliver) => {
      try {
        await send(await work());
      } catch {
        await send({ content: LOOKUP_FAILED });
      }
    };
    if (!token) {
      try {
        return Response.json({ type: 4, data: await work() });
      } catch {
        return Response.json({ type: 4, data: { content: LOOKUP_FAILED } });
      }
    }
    afterCommand(run, appId, token);
    return Response.json({ type: 5 });
  }
  if (name === "claim") {
    // Slice 13: claim one unit of a live drop. The reply is
    // ephemeral — the pay link is the buyer's private checkout.
    const options = parseInteractionOptions(interaction.data);
    const callerId = interactionUserId(interaction);
    if (!callerId) {
      return Response.json({ type: 4, data: { content: "I couldn't tell who you are — run the command again." } });
    }
    const listingId = parseDropListingRef(options.listing ?? "");
    if (!listingId) {
      return Response.json({ type: 4, data: { content: "Give me the listing from the drop announcement — a Charsi link or the listing id." } });
    }
    const work = async (): Promise<Record<string, unknown>> => {
      const result = await claimDropUnit(listingId, callerId);
      if (!result.ok) return { content: claimErrorMessage(result.reason), flags: 64 };
      const listing = await getListing(listingId);
      // The claim may have lazily gone live — announce it so the
      // channel hears, best-effort, never blocking the reply.
      await announceDropLive(listingId, origin).catch(() => undefined);
      return {
        content: dropClaimMessage({
          cardName: listing?.card?.name ?? "that card",
          priceCents: listing?.priceCents ?? 0,
          listingUrl: `${origin}/listings/${listingId}`,
          unitsLeft: result.unitsLeft,
        }),
        flags: 64,
      };
    };
    const run = async (send: Deliver) => {
      try {
        await send(await work());
      } catch {
        await send({ content: LOOKUP_FAILED, flags: 64 });
      }
    };
    if (!token) {
      try {
        return Response.json({ type: 4, data: { ...(await work()), flags: 64 } });
      } catch {
        return Response.json({ type: 4, data: { content: LOOKUP_FAILED, flags: 64 } });
      }
    }
    afterCommand(run, appId, token);
    return Response.json({ type: 5, data: { flags: 64 } });
  }
  if (name === "ticket") {
    // Slice 10: open a support ticket. The reply is ephemeral — the
    // ticket text is the caller's own business, not channel chat.
    const callerId = interactionUserId(interaction);
    if (!callerId) {
      return Response.json({ type: 4, data: { content: "I couldn't tell who you are — run the command again.", flags: 64 } });
    }
    const options = parseInteractionOptions(interaction.data);
    const message = parseTicketMessage(options.message);
    if (!message) {
      return Response.json({ type: 4, data: { content: "Tell me what's wrong — /ticket needs a message between 1 and 1,000 characters.", flags: 64 } });
    }
    const callerName = interaction.member?.user?.username ?? interaction.user?.username ?? "Discord user";
    const listingId = parseTicketListingRef(options.listing);
    const orderId = parseTicketListingRef(options.order);
    const category = isTicketCategory(options.category) ? options.category : null;
    const work = async (): Promise<Record<string, unknown>> => {
      let linked = false;
      if (listingId) {
        const listing = await getListing(listingId).catch(() => null);
        linked = listing !== null;
      }
      // Migration 036: an order id pre-fills the ticket with the exact
      // order — card, grade, buyer, seller, price, tracking — and a
      // category routes it through the right funnel. An order the
      // caller is not a party to is not linked, same as a bad listing.
      let finalMessage = message;
      let finalSubject = "";
      let orderSnapshot = null;
      let orderLinked = false;
      if (orderId && category) {
        const built = await snapshotForOrder(orderId, callerId).catch(() => null);
        if (built) {
          orderLinked = true;
          orderSnapshot = built.snapshot;
          finalMessage = formatTicketPrefill(built.snapshot, category, message);
          finalSubject = orderTicketSubject(built.snapshot, category);
        }
      }
      // One open ticket per order — or per listing, when there is
      // no order: a repeat /ticket for the same thing points at the
      // open ticket instead of opening another one.
      if (orderLinked && orderId) {
        const existing = await defaultTicketStore.findOpenForOrder(orderId, callerId);
        if (existing) {
          return {
            content: `You already have an open ticket for this order — see it at ${origin}/support/tickets?id=${existing.id}. Add to that one instead of opening another.`,
            flags: 64,
          };
        }
      } else if (linked && listingId) {
        const existing = await defaultTicketStore.findOpenForListing(listingId, callerId);
        if (existing) {
          return {
            content: `You already have an open ticket for this listing — see it at ${origin}/support/tickets?id=${existing.id}. Add to that one instead of opening another.`,
            flags: 64,
          };
        }
      }
      const ticket = await defaultTicketStore.create({
        reporterId: callerId,
        reporterName: callerName,
        subject: finalSubject,
        message: finalMessage,
        listingId: linked ? listingId : null,
        orderId: orderLinked ? orderId : null,
        source: "discord",
        category,
        orderSnapshot,
      });
      const linkNote = listingId && !linked ? " (that listing link didn't match a Charsi listing, so the ticket is unlinked)" : "";
      const orderNote = orderId && !orderLinked ? " (that order id didn't match one of your orders, so the ticket is not order-linked — add the order id on the ticket page)" : "";
      const photoNote =
        category && ticketCategoryNeedsPhotos(category)
          ? " Add photos of the card as you received it from the ticket page — front, back, and every flaw up close."
          : "";
      return {
        content: `Ticket opened${linkNote}${orderNote}${orderLinked ? " — pre-filled with your order, so support already has the card, price, and tracking." : ""} — see it at ${origin}/support/tickets?id=${ticket.id}. Dan works through tickets there and will reply.${photoNote}`,
        flags: 64,
      };
    };
    const run = async (send: Deliver) => {
      try {
        await send(await work());
      } catch {
        await send({ content: LOOKUP_FAILED, flags: 64 });
      }
    };
    if (!token) {
      try {
        return Response.json({ type: 4, data: await work() });
      } catch {
        return Response.json({ type: 4, data: { content: LOOKUP_FAILED, flags: 64 } });
      }
    }
    afterCommand(run, appId, token);
    return Response.json({ type: 5, data: { flags: 64 } });
  }
  if (name === "report") {
    // Bug reports (Dec 25): a ticket with category "bug", same
    // store as /ticket — then Dan gets pinged (DM + feed) so the
    // report reaches him instead of sitting in the queue. The reply
    // is ephemeral, like /ticket, and says plainly when the ping
    // didn't go through.
    const callerId = interactionUserId(interaction);
    if (!callerId) {
      return Response.json({ type: 4, data: { content: "I couldn't tell who you are — run the command again.", flags: 64 } });
    }
    const options = parseInteractionOptions(interaction.data);
    const message = parseTicketMessage(options.message);
    if (!message) {
      return Response.json({ type: 4, data: { content: "Tell me what broke — /report needs a message between 1 and 1,000 characters.", flags: 64 } });
    }
    const callerName = interaction.member?.user?.username ?? interaction.user?.username ?? "Discord user";
    const where = parseBugWhere(options.where);
    const work = async (): Promise<Record<string, unknown>> => {
      const ticket = await defaultTicketStore.create({
        reporterId: callerId,
        reporterName: callerName,
        subject: bugTicketSubject(where),
        message: buildBugTicketMessage(message, where),
        listingId: null,
        orderId: null,
        source: "discord",
        category: "bug",
      });
      const notified = await notifyDanOfBugReport(ticket, origin);
      const pingNote = notified.dm?.ok
        ? "Dan's been pinged about it."
        : "The ping to Dan didn't go through, but it's in the queue on the site either way.";
      return {
        content: `Bug report filed — ${pingNote} See it at ${origin}/support/tickets?id=${ticket.id}.`,
        flags: 64,
      };
    };
    const run = async (send: Deliver) => {
      try {
        await send(await work());
      } catch {
        await send({ content: LOOKUP_FAILED, flags: 64 });
      }
    };
    if (!token) {
      try {
        return Response.json({ type: 4, data: await work() });
      } catch {
        return Response.json({ type: 4, data: { content: LOOKUP_FAILED, flags: 64 } });
      }
    }
    afterCommand(run, appId, token);
    return Response.json({ type: 5, data: { flags: 64 } });
  }
  return Response.json({ type: 4, data: { content: "I don't know that command yet." } });
}

/**
 * The four watch-family commands share one handler: resolve the card
 * (grade from the option, or from the card text when only it names
 * one), then favorite/unfavorite it. An ambiguous card gets the same
 * disambiguation buttons the other commands show — the button
 * completes the same watch/favorite instead of showing the card.
 * Only the caller's own wishlist is ever read or written.
 */
async function handleWatchFamily(
  action: WatchAction,
  interaction: DiscordInteraction,
  origin: string,
  appId: string,
  token: string,
): Promise<Response> {
  const options = parseInteractionOptions(interaction.data);
  const callerId = interactionUserId(interaction);
  if (!callerId) {
    return Response.json({ type: 4, data: { content: "I couldn't tell who you are — run the command again." } });
  }
  if (!options.card.trim()) {
    return Response.json({ type: 4, data: { content: `Tell me which card — /${action} needs a card name.` } });
  }
  const parsedGrade = parseGradeOption(options.grade);
  if (parsedGrade.error) return Response.json({ type: 4, data: { content: parsedGrade.error } });
  const grade = gradeFromQuery(options.card, parsedGrade.grade);
  let maxPriceCents: number | null = null;
  if (action === "watch") {
    const parsedMax = parseMaxPrice(options.maxPrice);
    if (parsedMax.error) return Response.json({ type: 4, data: { content: parsedMax.error } });
    maxPriceCents = parsedMax.cents;
  }
  const work = async (): Promise<Record<string, unknown>> => {
    const resolved = resolveCardQuery(options.card);
    if (!resolved.card) {
      return buildNoMatchBody(
        options.card,
        {
          ok: false as const,
          reason: resolved.status === "ambiguous" ? ("ambiguous" as const) : ("unmatched" as const),
          alternatives: resolved.alternatives.map(cardSummary),
          finish: resolved.finish,
        },
        action,
        grade,
        "newest",
        resolved.finish,
        origin,
        "",
        null,
        maxPriceCents,
      );
    }
    const card = cardSummary(resolved.card);
    if (action === "watch") {
      const watched = await watchCard(defaultWatchStore, defaultAlertStore, callerId, card, grade, maxPriceCents);
      return { content: watchConfirmation(watched.label, card.name, watched.already, watched.alertsOn) };
    }
    if (action === "favorite") {
      const favorited = await favoriteCard(defaultWatchStore, callerId, card, grade);
      return { content: favoriteConfirmation(favorited.label, card.name, favorited.already) };
    }
    const removed = await removeFavorite(defaultWatchStore, callerId, card.id, grade);
    return { content: removeConfirmation(favoriteLabel(card.name, grade, null), card.name, removed, action) };
  };
  const run = async (send: Deliver) => {
    try {
      await send(await work());
    } catch {
      await send({ content: LOOKUP_FAILED });
    }
  };
  // Without an interaction token there is no follow-up to send, so
  // answer inline and accept the wait instead of answering nothing.
  if (!token) {
    try {
      return Response.json({ type: 4, data: await work() });
    } catch {
      return Response.json({ type: 4, data: { content: LOOKUP_FAILED } });
    }
  }
  afterCommand(run, appId, token);
  return Response.json({ type: 5 });
}

/**
 * The listing-watch family: /watch-listing (pull one eBay auction and
 * watch it), /unwatch-listing (stop watching it), /watches (everything
 * you're watching, listings + cards). The pull is the slow part — the
 * eBay fetch can take seconds on a cold start — so these ack deferred
 * like every other lookup command, and the confirmation shows exactly
 * what was pulled (title, bid, end, matched card), never a bare "done".
 */
async function handleListingWatchFamily(
  action: "watch-listing" | "unwatch-listing" | "watches",
  interaction: DiscordInteraction,
  origin: string,
  appId: string,
  token: string,
): Promise<Response> {
  const options = parseInteractionOptions(interaction.data);
  const callerId = interactionUserId(interaction);
  if (!callerId) {
    return Response.json({ type: 4, data: { content: "I couldn't tell who you are — run the command again." } });
  }
  const work = async (): Promise<Record<string, unknown>> => {
    if (action === "watches") {
      const [listingWatches, favorites] = await Promise.all([
        defaultListingWatchStore.listForUser(callerId),
        listFavorites(defaultWatchStore, callerId),
      ]);
      const active = listingWatches.filter((watch) => watch.status === "active");
      const now = new Date();
      const lines = [
        ...(active.length > 0
          ? ["eBay listings I'm watching:", ...active.map((watch) => `• ${watchLabel(watch, now)} — ${watch.listingUrl}`)]
          : []),
        ...(favorites.length > 0 ? [`Cards you're watching: ${favorites.length} — see them at ${origin}/wishlist.`] : []),
      ];
      return {
        content:
          lines.length > 0
            ? lines.join("\n")
            : "You're not watching anything yet. /watch-listing <eBay link> watches one auction; /watch <card> watches a card.",
      };
    }
    if (!options.link?.trim()) {
      return { content: `Tell me which listing — /${action} needs an eBay link.` };
    }
    if (action === "watch-listing") {
      const parsedMax = parseMaxPrice(options.max);
      if (parsedMax.error) return { content: parsedMax.error };
      const result = await createListingWatch(
        callerId,
        { link: options.link, maxBidCents: parsedMax.cents },
        { store: defaultListingWatchStore },
      );
      return { content: listingWatchReplyText(result, parsedMax.cents) };
    }
    const itemId = parseEbayItemUrl(options.link);
    if (!itemId) {
      return { content: "That doesn't look like an eBay listing link — paste the full link from the listing page." };
    }
    const existing = await defaultListingWatchStore.getActive(callerId, itemId);
    if (!existing) return { content: "You're not watching that listing." };
    await defaultListingWatchStore.update(existing.id, { status: "cancelled", closedAt: new Date().toISOString() });
    return {
      content: `Stopped watching “${existing.title}”. Your card watch for it stays on — use /unwatch if you want that off too.`,
    };
  };
  const run = async (send: Deliver) => {
    try {
      await send(await work());
    } catch {
      await send({ content: LOOKUP_FAILED });
    }
  };
  // Without an interaction token there is no follow-up to send, so
  // answer inline and accept the wait instead of answering nothing.
  if (!token) {
    try {
      return Response.json({ type: 4, data: await work() });
    } catch {
      return Response.json({ type: 4, data: { content: LOOKUP_FAILED } });
    }
  }
  afterCommand(run, appId, token);
  return Response.json({ type: 5 });
}

async function handleComponent(interaction: DiscordInteraction, origin: string, appId: string, token: string): Promise<Response> {
  const customId = interaction.data?.custom_id ?? "";
  const callerId = interactionUserId(interaction);
  // The sale-removal yes/no button (slice 8): it only ever moves the
  // seller's own collection entry, and only when the entry still holds
  // the quantity it had when the prompt was sent — answering on the
  // site first leaves the entry gone or moved, and the button answers
  // "already taken out" instead of decrementing the same sale twice.
  const saleButton = decodeSaleRemovalButtonId(customId);
  if (saleButton) {
    if (!saleRemovalButtonIsYours(saleButton, callerId)) {
      return Response.json({ type: 4, data: { content: "That button is for the seller — run your own sale to get one.", flags: 64 } });
    }
    if (saleButton.answer === "n") {
      return Response.json({ type: 4, data: { content: "Got it — leaving it in your collection.", flags: 64 } });
    }
    const run = async (send: Deliver) => {
      try {
        const listing = await getListing(saleButton.listingId);
        if (!listing || listing.sellerId !== saleButton.sellerId || listing.status !== "sold") {
          await send({ content: "That listing isn’t sold anymore — nothing to take out.", components: [] });
          return;
        }
        const entries = await listCollection(saleButton.sellerId, "collections");
        const entry = entries.find((current) => current.id === saleButton.entryId);
        if (!entry || entry.quantity !== saleButton.quantityAtPrompt) {
          await send({ content: "Already taken out of your collection.", components: [] });
          return;
        }
        const result = await decrementCollectionForSale(saleButton.sellerId, listing, { quantity: listing.quantity });
        await send({
          content: result
            ? result.removed
              ? `Done — ${listing.card?.name ?? "that card"} is out of your collection.`
              : `Done — ${result.remaining} left in your collection.`
            : "Already taken out of your collection.",
          components: [],
        });
      } catch {
        await send({ content: LOOKUP_FAILED, components: [] });
      }
    };
    if (!token) {
      try {
        const listing = await getListing(saleButton.listingId);
        if (!listing || listing.sellerId !== saleButton.sellerId || listing.status !== "sold") {
          return Response.json({ type: 4, data: { content: "That listing isn’t sold anymore — nothing to take out." } });
        }
        const entries = await listCollection(saleButton.sellerId, "collections");
        const entry = entries.find((current) => current.id === saleButton.entryId);
        if (!entry || entry.quantity !== saleButton.quantityAtPrompt) {
          return Response.json({ type: 4, data: { content: "Already taken out of your collection." } });
        }
        const result = await decrementCollectionForSale(saleButton.sellerId, listing, { quantity: listing.quantity });
        return Response.json({
          type: 4,
          data: {
            content: result
              ? result.removed
                ? `Done — ${listing.card?.name ?? "that card"} is out of your collection.`
                : `Done — ${result.remaining} left in your collection.`
              : "Already taken out of your collection.",
          },
        });
      } catch {
        return Response.json({ type: 4, data: { content: LOOKUP_FAILED } });
      }
    }
    afterComponent(run, appId, token, LOOKUP_FAILED);
    return Response.json({ type: 6 });
  }
  // The Claim button on a go-live drop announcement (slice 13): it
  // claims one unit for whoever presses it — the announcement is
  // public and first come first served, and the claim itself enforces
  // the rules (live drop, stock left, not the seller, one active
  // claim per buyer). The reply is ephemeral with the pay link, and
  // follows up instead of editing the announcement.
  const claimButton = decodeClaimButtonId(customId);
  if (claimButton) {
    if (!callerId) {
      return Response.json({ type: 4, data: { content: "I couldn't tell who you are — run the command again.", flags: 64 } });
    }
    if (discordLimited(callerId, "claim")) {
      return Response.json({ type: 4, data: { content: "Slow down — give it a minute before another one.", flags: 64 } });
    }
    const run = async (send: Deliver) => {
      try {
        const result = await claimDropUnit(claimButton.listingId, callerId);
        if (!result.ok) {
          await send({ content: claimErrorMessage(result.reason), flags: 64 });
          return;
        }
        const listing = await getListing(claimButton.listingId);
        await send({
          content: dropClaimMessage({
            cardName: listing?.card?.name ?? "that card",
            priceCents: listing?.priceCents ?? 0,
            listingUrl: `${origin}/listings/${claimButton.listingId}`,
            unitsLeft: result.unitsLeft,
          }),
          flags: 64,
        });
        // The claim may have lazily gone live — announce it so the
        // channel hears, best-effort, never blocking the reply.
        await announceDropLive(claimButton.listingId, origin).catch(() => undefined);
      } catch {
        await send({ content: LOOKUP_FAILED, flags: 64 });
      }
    };
    if (!token) {
      try {
        const result = await claimDropUnit(claimButton.listingId, callerId);
        if (!result.ok) {
          return Response.json({ type: 4, data: { content: claimErrorMessage(result.reason), flags: 64 } });
        }
        const listing = await getListing(claimButton.listingId);
        return Response.json({
          type: 4,
          data: {
            content: dropClaimMessage({
              cardName: listing?.card?.name ?? "that card",
              priceCents: listing?.priceCents ?? 0,
              listingUrl: `${origin}/listings/${claimButton.listingId}`,
              unitsLeft: result.unitsLeft,
            }),
            flags: 64,
          },
        });
      } catch {
        return Response.json({ type: 4, data: { content: LOOKUP_FAILED, flags: 64 } });
      }
    }
    afterComponentFollowup(run, appId, token, LOOKUP_FAILED);
    return Response.json({ type: 6 });
  }
  // The "Open a ticket" button on an /ask reply the bot could not
  // answer (slice 10): it opens a ticket with the question as the
  // message, for the caller only. Anyone else pressing it gets the
  // not-yours reply and no ticket. The bot never closes a ticket or
  // promises anything here — the reply is a human's job, on the
  // ticket page. Ephemeral follow-up, so the question stays private.
  const ticketButton = decodeTicketButtonId(customId);
  if (ticketButton) {
    if (!ticketButtonIsYours(ticketButton, callerId)) {
      return Response.json({ type: 4, data: { content: "That button is for the person who asked — run /ask yourself to open a ticket.", flags: 64 } });
    }
    if (callerId && discordLimited(callerId, "ticket")) {
      return Response.json({ type: 4, data: { content: "Slow down — give it a minute before another one.", flags: 64 } });
    }
    const callerName = interaction.member?.user?.username ?? interaction.user?.username ?? "Discord user";
    const run = async (send: Deliver) => {
      try {
        const ticket = await defaultTicketStore.create({
          reporterId: callerId as string,
          reporterName: callerName,
          subject: "",
          message: ticketButton.question,
          source: "ask",
        });
        await send({
          content: `Ticket opened — see it at ${origin}/support/tickets?id=${ticket.id}. Dan works through tickets there and will reply.`,
          flags: 64,
        });
      } catch {
        await send({ content: LOOKUP_FAILED, flags: 64 });
      }
    };
    if (!token) {
      try {
        const ticket = await defaultTicketStore.create({
          reporterId: callerId as string,
          reporterName: callerName,
          subject: "",
          message: ticketButton.question,
          source: "ask",
        });
        return Response.json({
          type: 4,
          data: { content: `Ticket opened — see it at ${origin}/support/tickets?id=${ticket.id}. Dan works through tickets there and will reply.`, flags: 64 },
        });
      } catch {
        return Response.json({ type: 4, data: { content: LOOKUP_FAILED, flags: 64 } });
      }
    }
    afterComponentFollowup(run, appId, token, LOOKUP_FAILED);
    return Response.json({ type: 6 });
  }
  // The Favorite button on /card and /ask replies (slice 5): it only
  // ever writes the original caller's wishlist. Anyone else pressing
  // it gets the not-yours reply and no write happens. The reply is a
  // follow-up, not an edit, so the card embed it sits on stays put.
  const favoriteButton = decodeFavoriteButtonId(customId);
  if (favoriteButton) {
    if (!favoriteButtonIsYours(favoriteButton, callerId)) {
      return Response.json({ type: 4, data: { content: "That button is for the person who ran the command — run /card yourself to favorite it.", flags: 64 } });
    }
    if (callerId && discordLimited(callerId, "favorite")) {
      return Response.json({ type: 4, data: { content: "Slow down — give it a minute before another one.", flags: 64 } });
    }
    const pub = publicCardForSummary(favoriteButton.cardId);
    if (!pub) {
      return Response.json({ type: 4, data: { content: "That card is gone from the catalog — run the command again." } });
    }
    const run = async (send: Deliver) => {
      try {
        const favorited = await favoriteCard(defaultWatchStore, callerId as string, cardSummary(pub), null);
        await send({ content: favoriteConfirmation(favorited.label, pub.name, favorited.already) });
      } catch {
        await send({ content: LOOKUP_FAILED });
      }
    };
    if (!token) {
      try {
        const favorited = await favoriteCard(defaultWatchStore, callerId as string, cardSummary(pub), null);
        return Response.json({ type: 4, data: { content: favoriteConfirmation(favorited.label, pub.name, favorited.already) } });
      } catch {
        return Response.json({ type: 4, data: { content: LOOKUP_FAILED } });
      }
    }
    afterComponentFollowup(run, appId, token, LOOKUP_FAILED);
    return Response.json({ type: 6 });
  }
  // The Remove button on a wishlist-digest DM (Dec 25, ~03:34am): it
  // only ever removes the pressing user's own wishlist entry, the
  // copy named on the button. Anyone else pressing it gets the
  // not-yours reply and no write happens. The reply is a follow-up,
  // not an edit, so the digest embed it sits on stays put. Removing
  // the copy also stops its instant alerts (the favorite is gone).
  const digestButton = decodeDigestRemoveButtonId(customId);
  if (digestButton) {
    if (digestButton.userId !== callerId) {
      return Response.json({ type: 4, data: { content: "That button is for the person who got the check-in — your own wishlist has its own.", flags: 64 } });
    }
    if (callerId && discordLimited(callerId, "digest-remove")) {
      return Response.json({ type: 4, data: { content: "Slow down — give it a minute before another one.", flags: 64 } });
    }
    const run = async (send: Deliver) => {
      try {
        const entries = await listCollection(callerId as string, "wishlists");
        const entry = entries.find((current) => current.id === digestButton.entryId);
        if (!entry) {
          await send({ content: "That one's already off your wishlist." });
          return;
        }
        const pub = publicCardForSummary(entry.cardId);
        await removeFromCollection(callerId as string, entry.id, "wishlists");
        await send({ content: `Done — ${pub?.name ?? "that card"} is off your wishlist. Your instant alerts for it stop too.` });
      } catch {
        await send({ content: LOOKUP_FAILED });
      }
    };
    if (!token) {
      try {
        const entries = await listCollection(callerId as string, "wishlists");
        const entry = entries.find((current) => current.id === digestButton.entryId);
        if (!entry) {
          return Response.json({ type: 4, data: { content: "That one's already off your wishlist." } });
        }
        const pub = publicCardForSummary(entry.cardId);
        await removeFromCollection(callerId as string, entry.id, "wishlists");
        return Response.json({ type: 4, data: { content: `Done — ${pub?.name ?? "that card"} is off your wishlist. Your instant alerts for it stop too.` } });
      } catch {
        return Response.json({ type: 4, data: { content: LOOKUP_FAILED } });
      }
    }
    afterComponentFollowup(run, appId, token, LOOKUP_FAILED);
    return Response.json({ type: 6 });
  }
  // A watch-family disambiguation button (slice 5): picking a card
  // completes the same /watch, /favorite, /unwatch, or /unfavorite
  // instead of showing the card. The presser must be the caller —
  // the button only ever writes the caller's own wishlist.
  const watchButton = decodeWatchDisambiguationId(customId);
  if (watchButton) {
    if (!callerId) {
      return Response.json({ type: 4, data: { content: "I couldn't tell who you are — run the command again." } });
    }
    if (discordLimited(callerId, watchButton.action)) {
      return Response.json({ type: 4, data: { content: "Slow down — give it a minute before another one." } });
    }
    const pub = publicCardForSummary(watchButton.cardId);
    if (!pub) {
      return Response.json({ type: 4, data: { content: "That card is gone from the catalog — run the command again." } });
    }
    const run = async (send: Deliver) => {
      try {
        const card = cardSummary(pub);
        let content: string;
        if (watchButton.action === "watch") {
          const watched = await watchCard(defaultWatchStore, defaultAlertStore, callerId, card, watchButton.grade, watchButton.maxPriceCents);
          content = watchConfirmation(watched.label, card.name, watched.already, watched.alertsOn);
        } else if (watchButton.action === "favorite") {
          const favorited = await favoriteCard(defaultWatchStore, callerId, card, watchButton.grade);
          content = favoriteConfirmation(favorited.label, card.name, favorited.already);
        } else {
          const removed = await removeFavorite(defaultWatchStore, callerId, card.id, watchButton.grade);
          content = removeConfirmation(favoriteLabel(card.name, watchButton.grade, null), card.name, removed, watchButton.action);
        }
        await send({ content, components: [] });
      } catch {
        await send({ content: LOOKUP_FAILED, components: [] });
      }
    };
    if (!token) {
      try {
        const card = cardSummary(pub);
        let content: string;
        if (watchButton.action === "watch") {
          const watched = await watchCard(defaultWatchStore, defaultAlertStore, callerId, card, watchButton.grade, watchButton.maxPriceCents);
          content = watchConfirmation(watched.label, card.name, watched.already, watched.alertsOn);
        } else if (watchButton.action === "favorite") {
          const favorited = await favoriteCard(defaultWatchStore, callerId, card, watchButton.grade);
          content = favoriteConfirmation(favorited.label, card.name, favorited.already);
        } else {
          const removed = await removeFavorite(defaultWatchStore, callerId, card.id, watchButton.grade);
          content = removeConfirmation(favoriteLabel(card.name, watchButton.grade, null), card.name, removed, watchButton.action);
        }
        return Response.json({ type: 4, data: { content } });
      } catch {
        return Response.json({ type: 4, data: { content: LOOKUP_FAILED } });
      }
    }
    afterComponent(run, appId, token, LOOKUP_FAILED);
    return Response.json({ type: 6 });
  }
  const decoded = decodeDisambiguationId(interaction.data?.custom_id ?? "");
  if (!decoded) {
    return Response.json({ type: 4, data: { content: "That button has expired — run the command again." } });
  }
  const pub = publicCardForSummary(decoded.cardId);
  if (!pub) {
    return Response.json({ type: 4, data: { content: "That card is gone from the catalog — run the command again." } });
  }
  if (decoded.command === "card") {
    // A button click updates the "which one?" message — but the full
    // card detail (prints, market, solds) can exceed Discord's
    // 3-second window, so defer first and edit the original in after().
    // The Favorite button rides along, bound to the presser.
    const run = async (send: Deliver) => {
      try {
        const detail = await runCardDetailForCard(pub, decoded.finish);
        await send({ embeds: [buildCardEmbed(detail, origin)], components: buildFavoriteButton(detail.card, detail.finish, callerId) });
      } catch {
        await send({ content: LOOKUP_FAILED, components: [] });
      }
    };
    if (!token) {
      try {
        const detail = await runCardDetailForCard(pub, decoded.finish);
        return Response.json({ type: 4, data: { embeds: [buildCardEmbed(detail, origin)], components: buildFavoriteButton(detail.card, detail.finish, callerId) } });
      } catch {
        return Response.json({ type: 4, data: { content: LOOKUP_FAILED } });
      }
    }
    afterComponent(run, appId, token, LOOKUP_FAILED);
    return Response.json({ type: 6 });
  }
  if (decoded.command === "ask") {
    // The button carries the original question, so picking a card
    // completes the same ask — defer first, the Gemini call can exceed
    // Discord's 3-second window, and edit the original in after().
    // The Favorite button rides along, bound to the presser. When the
    // question was a favorite intent, picking the card completes the
    // favorite deterministically — the question never reaches Gemini.
    const question = decoded.question ?? "";
    const askIntent = detectFavoriteIntent(question);
    const run = async (send: Deliver) => {
      try {
        if (askIntent && callerId) {
          const grade = gradeFromQuery(askIntent.cardQuery, null);
          const card = cardSummary(pub);
          const detail = await runCardDetailForCard(pub, decoded.finish);
          let answer: string;
          if (askIntent.action === "watch") {
            const watched = await watchCard(defaultWatchStore, defaultAlertStore, callerId, card, grade, null);
            answer = watchConfirmation(watched.label, card.name, watched.already, watched.alertsOn);
          } else {
            const favorited = await favoriteCard(defaultWatchStore, callerId, card, grade);
            answer = favoriteConfirmation(favorited.label, card.name, favorited.already);
          }
          await send({ embeds: [buildAskEmbed({ ok: true, question, card, detail, answer, favoriteAction: askIntent.action }, origin)] });
          return;
        }
        const result = await runAskForCard(pub, decoded.finish, question);
        await send(buildAskBody(result, origin, question, callerId));
      } catch {
        await send({ content: ASK_FAILED, components: [] });
      }
    };
    if (!token) {
      try {
        if (askIntent && callerId) {
          const grade = gradeFromQuery(askIntent.cardQuery, null);
          const card = cardSummary(pub);
          const detail = await runCardDetailForCard(pub, decoded.finish);
          let answer: string;
          if (askIntent.action === "watch") {
            const watched = await watchCard(defaultWatchStore, defaultAlertStore, callerId, card, grade, null);
            answer = watchConfirmation(watched.label, card.name, watched.already, watched.alertsOn);
          } else {
            const favorited = await favoriteCard(defaultWatchStore, callerId, card, grade);
            answer = favoriteConfirmation(favorited.label, card.name, favorited.already);
          }
          return Response.json({ type: 4, data: { embeds: [buildAskEmbed({ ok: true, question, card, detail, answer, favoriteAction: askIntent.action }, origin)] } });
        }
        const result = await runAskForCard(pub, decoded.finish, question);
        return Response.json({ type: 4, data: buildAskBody(result, origin, question, callerId) });
      } catch {
        return Response.json({ type: 4, data: { content: ASK_FAILED } });
      }
    }
    afterComponent(run, appId, token, ASK_FAILED);
    return Response.json({ type: 6 });
  }
  if (decoded.command === "lastsold") {
    // A button click completes the same lastsold lookup — defer
    // first, the SoldComps call can exceed Discord's 3-second
    // window, and edit the original in after().
    const run = async (send: Deliver) => {
      try {
        const result = await runLastsoldForCard(pub, decoded.finish, decoded.grade, (decoded.grader as BotGrader | null) ?? null);
        await send({ embeds: buildLastsoldEmbeds(result, origin), components: [] });
      } catch {
        await send({ content: LOOKUP_FAILED, components: [] });
      }
    };
    if (!token) {
      try {
        const result = await runLastsoldForCard(pub, decoded.finish, decoded.grade, (decoded.grader as BotGrader | null) ?? null);
        return Response.json({ type: 4, data: { embeds: buildLastsoldEmbeds(result, origin) } });
      } catch {
        return Response.json({ type: 4, data: { content: LOOKUP_FAILED } });
      }
    }
    afterComponent(run, appId, token, LOOKUP_FAILED);
    return Response.json({ type: 6 });
  }
  if (decoded.command === "price") {
    // Same shape as lastsold: the estimate needs the SoldComps call
    // and the eBay market lookup, so defer first.
    const run = async (send: Deliver) => {
      try {
        const result = await runPriceForCard(pub, decoded.finish, decoded.grade);
        await send({ embeds: [buildPriceEmbed(result, origin)], components: [] });
      } catch {
        await send({ content: LOOKUP_FAILED, components: [] });
      }
    };
    if (!token) {
      try {
        const result = await runPriceForCard(pub, decoded.finish, decoded.grade);
        return Response.json({ type: 4, data: { embeds: [buildPriceEmbed(result, origin)] } });
      } catch {
        return Response.json({ type: 4, data: { content: LOOKUP_FAILED } });
      }
    }
    afterComponent(run, appId, token, LOOKUP_FAILED);
    return Response.json({ type: 6 });
  }
  if (decoded.command === "popcount") {
    // Same shape as lastsold: the provider lookup can exceed Discord's
    // 3-second window, so defer first and edit the original in after().
    const popGrader = (decoded.grader as PopGrader | null) ?? "PSA";
    const run = async (send: Deliver) => {
      try {
        const result = await runPopcountForCard(pub, decoded.finish, decoded.grade, popGrader);
        await send({ embeds: buildPopcountEmbeds(result, origin), components: [] });
      } catch {
        await send({ content: LOOKUP_FAILED, components: [] });
      }
    };
    if (!token) {
      try {
        const result = await runPopcountForCard(pub, decoded.finish, decoded.grade, popGrader);
        return Response.json({ type: 4, data: { embeds: buildPopcountEmbeds(result, origin) } });
      } catch {
        return Response.json({ type: 4, data: { content: LOOKUP_FAILED } });
      }
    }
    afterComponent(run, appId, token, LOOKUP_FAILED);
    return Response.json({ type: 6 });
  }
  const grade = decoded.grade;
  const sort = decoded.sort;
  const run = async (send: Deliver) => {
    try {
      const searched = await searchListingsForCard(pub, grade, sort, decoded.finish);
      const body = {
        embeds: buildListingsEmbeds(
          { ok: true, card: cardSummary(pub), grade, sort, listings: searched.listings, searchUrl: searched.searchUrl, configured: searched.configured },
          origin,
        ),
        components: [],
      };
      await send(body);
    } catch {
      await send({ content: LOOKUP_FAILED, components: [] });
    }
  };
  if (!token) {
    try {
      const searched = await searchListingsForCard(pub, grade, sort, decoded.finish);
      return Response.json({
        type: 4,
        data: {
          embeds: buildListingsEmbeds(
            { ok: true, card: cardSummary(pub), grade, sort, listings: searched.listings, searchUrl: searched.searchUrl, configured: searched.configured },
            origin,
          ),
        },
      });
    } catch {
      return Response.json({ type: 4, data: { content: LOOKUP_FAILED } });
    }
  }
  afterComponent(run, appId, token, LOOKUP_FAILED);
  return Response.json({ type: 6 });
}
