import { editChannelMessage, sendChannelMessage } from "./discord";
import { fetchChannelMessage } from "./discord-scrape";
import { createMemoryListingFlowStore, type ListingFlowStore } from "./discord-listing-flow";
import { detectNaturalIntent, formatNaturalReply, runNaturalLanguage, stripBotAddressing, type NaturalDeps } from "./discord-nl";
import { detectListingWatchIntent } from "./ebay-listing-watch";

/**
 * Natural-language replies on the gateway (Dan, Dec 24 ~11:52pm) —
 * the second half of `worker/discord-gateway.ts`, next to the import
 * handler (`src/lib/discord-gateway.ts`). One MESSAGE_CREATE event
 * runs the import first, then this: when the bot is mentioned or
 * clearly addressed (or any DM), it answers in the channel with the
 * same lookups the slash commands use, plus the general-AI agent.
 *
 * This module is pure event handling — no socket. The worker entry
 * owns the WebSocket, heartbeat, and resume, and calls this per
 * dispatch, after the import step.
 *
 * No Message Content intent is required, by the same design as the
 * import handler: the dispatch carries no content without it, so an
 * addressed message is fetched back over REST (REST message objects
 * always include content). When content IS present in the dispatch
 * (intent on), the fetch is skipped. DMs need the DIRECT_MESSAGES
 * intent, or they never arrive at all.
 *
 * Guardrails: the bot answers a message that is mentioned or
 * clearly addressed (a leading "charsi" counts, any DM counts) —
 * AND, since Dan's Dec 25 ~01:47am acceptance test, a plain-typed
 * lookup question with no mention at all ("what's the pop count PSA
 * 8 Karen's Umbreon"): the question itself addresses the bot. What
 * stays silent is general chatter with no lookup in it — the
 * general-AI "ask" fallback only fires on addressed messages, never
 * on an unaddressed one, so the bot never replies to every message
 * in a channel. An in-progress listing walkthrough also eats the
 * user's next message, addressed or not — that is their answer to
 * the bot's question.
 * Replies are ordinary channel messages (sendChannelMessage posts a
 * normal message, no reply reference, no ephemeral flag), so they
 * are visible in the channel and importable like any other message
 * — that is what the digest mock conversation counts on (Dan, Dec 25
 * ~00:12am): Dan chats, the bot answers in-channel.
 */

export type GatewayNlEvent = {
  id: string;
  channel_id: string;
  guild_id?: string | null;
  author?: { id: string; username?: string; avatar?: string | null; bot?: boolean };
  /** Present only when the Message Content intent is on. */
  content?: string;
  /** Present even without the intent — the mention check reads this. */
  mentions?: { id: string }[];
  attachments?: { url: string }[];
};

export type GatewayNlOutcome = "replied" | "ignored-not-addressed" | "ignored-bot" | "fetch-failed" | "reply-failed";

export type GatewayNlDeps = {
  fetchMessageFn: typeof fetchChannelMessage;
  runNlFn: (text: string, userId: string | null, deps: NaturalDeps, context: Parameters<typeof runNaturalLanguage>[3]) => ReturnType<typeof runNaturalLanguage>;
  sendFn: typeof sendChannelMessage;
  /** Edit for the progress→result flow; defaults to the real editChannelMessage. */
  editFn?: typeof editChannelMessage;
  /** Defaults to a fresh in-memory store per call — pass the worker's shared one in production. */
  flowStore?: ListingFlowStore;
};

export const defaultGatewayNlDeps: GatewayNlDeps = {
  fetchMessageFn: fetchChannelMessage,
  runNlFn: (text, userId, deps, context) => runNaturalLanguage(text, userId, deps, context),
  sendFn: sendChannelMessage,
  editFn: editChannelMessage,
};

export async function handleGatewayNaturalLanguage(
  input: { event: GatewayNlEvent; botUserId: string | null; origin: string },
  depsInput: Partial<GatewayNlDeps> = {},
): Promise<{ outcome: GatewayNlOutcome; error?: string }> {
  const deps: GatewayNlDeps = { ...defaultGatewayNlDeps, ...depsInput };
  const event = input.event;
  const authorId = event.author?.id ?? "";
  // The bot's own messages (and other bots') are never answered.
  if (!authorId || event.author?.bot === true || (input.botUserId && authorId === input.botUserId)) {
    return { outcome: "ignored-bot" };
  }
  const isDM = !event.guild_id;
  const mentioned =
    !!input.botUserId && Array.isArray(event.mentions) && event.mentions.some((mention) => mention.id === input.botUserId);
  // Without content in the dispatch, only a mention or a DM can
  // address the bot — a leading "charsi" needs the text to check.
  const dispatchContent = typeof event.content === "string" ? event.content : "";
  if (!isDM && !mentioned && !dispatchContent) return { outcome: "ignored-not-addressed" };

  // Content: prefer the dispatch, fetch over REST when it is empty.
  let content = dispatchContent;
  let attachments = (event.attachments ?? []).map((a) => a.url).filter((url) => url !== "");
  if (!content.trim()) {
    const fetched = await deps.fetchMessageFn(event.channel_id, event.id).catch(() => null);
    if (!fetched?.ok || !fetched.message) {
      return { outcome: "fetch-failed", error: fetched?.error ?? "Discord did not return that message." };
    }
    content = fetched.message.content;
    attachments = (fetched.message.attachments ?? []).map((a) => a.url).filter((url) => url !== "");
  }

  const { addressed, text } = stripBotAddressing(content, input.botUserId, isDM);
  const flowStore = deps.flowStore ?? createMemoryListingFlowStore();
  // Plain typing (Dan, Dec 25 ~01:47am): a lookup question with no
  // mention still addresses the bot — "what's the pop count PSA 8
  // Karen's Umbreon" must be answered right away. An in-progress
  // listing walkthrough eats the message the same way. General
  // chatter (no lookup intent) stays silent: the general-AI fallback
  // never fires on an unaddressed message.
  let question = addressed ? text : "";
  if (!addressed && !isDM) {
    if (authorId && flowStore.get(authorId)) {
      question = content.trim();
    } else if (detectNaturalIntent(content.trim()).intent !== "ask") {
      question = content.trim();
    }
  }
  if (!question) return { outcome: "ignored-not-addressed" };

  // A listing watch pulls from eBay, which takes seconds — the user
  // sees "Pulling that listing from eBay…" first, and the same
  // message becomes the extracted details when the pull lands (or
  // the specific reason it failed), instead of a bare spinner or a
  // second message. If the edit fails the reply goes out fresh.
  let progressMessageId: string | undefined;
  const editFn = deps.editFn ?? editChannelMessage;
  try {
    if (detectListingWatchIntent(question)) {
      const progress = await deps.sendFn(event.channel_id, [], undefined, "Pulling that listing from eBay…").catch(() => ({ ok: false as const }));
      if (progress.ok) progressMessageId = progress.messageId;
    }
    const nl = await deps.runNlFn(question, authorId, {}, {
      seller: {
        userId: authorId,
        sellerName: event.author?.username ?? "Discord user",
        sellerAvatar: event.author?.avatar ?? null,
        channelId: event.channel_id,
        guildId: event.guild_id ?? null,
        messageId: event.id,
      },
      attachments,
      flowStore,
      origin: input.origin,
    });
    const reply = formatNaturalReply(nl, input.origin, authorId);
    if (progressMessageId) {
      const edited = await editFn(event.channel_id, progressMessageId, reply.embeds ?? [], reply.components, reply.content).catch(() => ({ ok: false as const }));
      if (edited.ok) return { outcome: "replied" };
    }
    const sent = await deps.sendFn(event.channel_id, reply.embeds ?? [], reply.components, reply.content);
    if (!sent.ok) return { outcome: "reply-failed", error: sent.error ?? "Discord did not send the reply." };
    return { outcome: "replied" };
  } catch (error) {
    const fallback =
      error instanceof RangeError
        ? "Keep it to one question — I take a single question at a time."
        : "Something went wrong looking that up — try /popcount or /ask.";
    if (progressMessageId) {
      const edited = await editFn(event.channel_id, progressMessageId, [], undefined, fallback).catch(() => ({ ok: false as const }));
      if (edited.ok) return { outcome: "replied" };
    }
    const sent = await deps.sendFn(event.channel_id, [], undefined, fallback).catch(() => ({ ok: false as const }));
    if (!sent.ok) return { outcome: "reply-failed", error: "Discord did not send the reply." };
    return { outcome: "replied" };
  }
}
