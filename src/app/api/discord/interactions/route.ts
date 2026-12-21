import { after } from "next/server";
import { verifyDiscordInteraction } from "@/lib/discord";
import {
  cardSummary,
  parseBotSort,
  parseGradeAsk,
  publicCardForSummary,
  runCardLookup,
  runListingsLookup,
  searchListingsForCard,
  type BotSort,
} from "@/lib/discord-commands";
import {
  buildCardEmbed,
  buildListingsEmbeds,
  buildNoMatchBody,
  decodeDisambiguationId,
  editOriginal,
  parseInteractionOptions,
  sendFollowup,
  type DiscordInteraction,
} from "@/lib/discord-interactions";
import type { GradeAsk } from "@/lib/listing-match";
import { appOrigin } from "@/lib/session";

/**
 * Discord interactions endpoint (slice 2: /listings + /card). Discord
 * POSTs every slash command and button click here; the endpoint
 * verifies the Ed25519 signature before doing any work, answers PINGs,
 * and dispatches. /card is fast (catalog only) and answers inline.
 * /listings calls eBay, which can take longer than Discord's 3-second
 * ack window, so it acks with a deferred response (type 5) and answers
 * by follow-up in after() — the work runs after the ack is sent.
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
const LOOKUP_FAILED = "Something went wrong looking that up. Try again in a moment.";

function parseGradeOption(value: string | undefined): { grade: GradeAsk | "raw" | null; error: string | null } {
  if (value === undefined) return { grade: null, error: null };
  const grade = parseGradeAsk(value);
  if (value.trim() !== "" && grade === null) return { grade: null, error: BAD_GRADE };
  return { grade, error: null };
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
    try {
      const result = runCardLookup(card);
      if (!result.ok) return Response.json({ type: 4, data: buildNoMatchBody(card, result, "card") });
      return Response.json({ type: 4, data: { embeds: [buildCardEmbed(result.card, origin)] } });
    } catch (error) {
      const content = error instanceof RangeError ? "Keep it to one card — /card takes a single card name." : LOOKUP_FAILED;
      return Response.json({ type: 4, data: { content } });
    }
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
    const run = async () => {
      try {
        const result = await runListingsLookup(options.card, grade, sort);
        const body = result.ok
          ? { embeds: buildListingsEmbeds(result, origin) }
          : buildNoMatchBody(options.card, result, "listings", grade, sort, result.finish);
        await sendFollowup(appId, token, body);
      } catch (error) {
        const content = error instanceof RangeError ? "Keep it to one card — /listings takes a single card name." : LOOKUP_FAILED;
        await sendFollowup(appId, token, { content });
      }
    };
    // Without an interaction token there is no follow-up to send, so
    // answer inline and accept the wait instead of answering nothing.
    if (!token) {
      try {
        const result = await runListingsLookup(options.card, grade, sort);
        const data = result.ok
          ? { embeds: buildListingsEmbeds(result, origin) }
          : buildNoMatchBody(options.card, result, "listings", grade, sort, result.finish);
        return Response.json({ type: 4, data });
      } catch (error) {
        const content = error instanceof RangeError ? "Keep it to one card — /listings takes a single card name." : LOOKUP_FAILED;
        return Response.json({ type: 4, data: { content } });
      }
    }
    after(() => run());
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
    // A button click answers by updating the "which one?" message.
    return Response.json({ type: 7, data: { embeds: [buildCardEmbed(cardSummary(pub), origin)], components: [] } });
  }
  const grade = decoded.grade;
  const sort = decoded.sort;
  const run = async () => {
    try {
      const searched = await searchListingsForCard(pub, grade, sort, decoded.finish);
      const body = {
        embeds: buildListingsEmbeds(
          { ok: true, card: cardSummary(pub), grade, sort, listings: searched.listings, searchUrl: searched.searchUrl, configured: searched.configured },
          origin,
        ),
        components: [],
      };
      await editOriginal(appId, token, body);
    } catch {
      await editOriginal(appId, token, { content: LOOKUP_FAILED, components: [] });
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
  after(() => run());
  return Response.json({ type: 6 });
}
