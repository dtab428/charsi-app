import { after } from "next/server";
import { verifyDiscordInteraction } from "@/lib/discord";
import {
  cardSummary,
  parseBotGrader,
  parseBotSort,
  parseGradeAsk,
  publicCardForSummary,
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
  type BotGrader,
  type BotSort,
} from "@/lib/discord-commands";
import {
  ASK_FAILED,
  buildAskBody,
  buildCardEmbed,
  buildLastsoldEmbeds,
  buildListingsEmbeds,
  buildNoMatchBody,
  buildPopcountEmbeds,
  buildPriceEmbed,
  decodeDisambiguationId,
  editOriginalBestEffort,
  parseInteractionOptions,
  runWithDeadline,
  sendFollowupBestEffort,
  type DiscordInteraction,
} from "@/lib/discord-interactions";
import { parsePopGrader, runPopcountForCard, runPopcountLookup, type PopGrader } from "@/lib/popcount";
import type { GradeAsk } from "@/lib/listing-match";
import { appOrigin } from "@/lib/session";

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
  if (name === "card") {
    const { card } = parseInteractionOptions(interaction.data);
    if (!card.trim()) {
      return Response.json({ type: 4, data: { content: "Tell me which card — /card needs a card name." } });
    }
    const run = async (send: Deliver) => {
      try {
        const result = await runCardDetail(card);
        const body = result.ok
          ? { embeds: [buildCardEmbed(result, origin)] }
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
          ? { embeds: [buildCardEmbed(result, origin)] }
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
    const run = async (send: Deliver) => {
      try {
        const result = await runAsk(question);
        await send(buildAskBody(result, origin, question));
      } catch (error) {
        const content = error instanceof RangeError ? "Keep it to one question — /ask takes a single question." : ASK_FAILED;
        await send({ content });
      }
    };
    // Without an interaction token there is no follow-up to send, so
    // answer inline and accept the wait instead of answering nothing.
    if (!token) {
      try {
        const result = await runAsk(question);
        return Response.json({ type: 4, data: buildAskBody(result, origin, question) });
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
  return Response.json({ type: 4, data: { content: "I don't know that command yet." } });
}

async function handleComponent(interaction: DiscordInteraction, origin: string, appId: string, token: string): Promise<Response> {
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
    const run = async (send: Deliver) => {
      try {
        const detail = await runCardDetailForCard(pub, decoded.finish);
        await send({ embeds: [buildCardEmbed(detail, origin)], components: [] });
      } catch {
        await send({ content: LOOKUP_FAILED, components: [] });
      }
    };
    if (!token) {
      try {
        const detail = await runCardDetailForCard(pub, decoded.finish);
        return Response.json({ type: 4, data: { embeds: [buildCardEmbed(detail, origin)] } });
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
    const question = decoded.question ?? "";
    const run = async (send: Deliver) => {
      try {
        const result = await runAskForCard(pub, decoded.finish, question);
        await send({ ...buildAskBody(result, origin, question), components: [] });
      } catch {
        await send({ content: ASK_FAILED, components: [] });
      }
    };
    if (!token) {
      try {
        const result = await runAskForCard(pub, decoded.finish, question);
        return Response.json({ type: 4, data: buildAskBody(result, origin, question) });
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
