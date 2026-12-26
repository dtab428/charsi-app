import type { IndexedCatalog } from "./catalog";
import { handleBugReportDM } from "./bug-report-dm";
import { fetchChannelMessage } from "./discord-scrape";
import { isDiscordChannelEnabled } from "./discord-scrape-store";
import { importDiscordPost, type DiscordImportRunResult } from "./discord-import-run";

/**
 * The gateway's MESSAGE_CREATE path (Dec 24): the bot is IN the
 * server, so it sees a post the instant it's posted — no waiting for
 * the 15-minute pull. One event → the same shared import runner the
 * pull uses (same parse/match/slice rules), so a post drafts the
 * same way however it arrives.
 *
 * The event itself carries no content without the Message Content
 * intent, so the handler fetches the message back over REST (REST
 * message objects always include content) and imports that. The
 * pull stays as the backstop for what the gateway misses — bot
 * downtime, messages posted before the bot joined, edits (the
 * gateway only handles creates).
 *
 * This module is pure event handling — no socket. The worker entry
 * (`worker/discord-gateway.ts`) owns the WebSocket, heartbeat, and
 * resume, and calls this per dispatch.
 */

/** The MESSAGE_CREATE dispatch data, as far as this handler reads it. */
export type GatewayMessageCreateEvent = {
  id: string;
  guild_id?: string | null;
  channel_id: string;
  author?: { id: string; username: string; bot?: boolean };
};

export type GatewayMessageResult = Omit<DiscordImportRunResult, "outcome"> & {
  outcome:
    | DiscordImportRunResult["outcome"]
    | "ignored-dm"
    | "ignored-channel"
    | "fetch-failed"
    | "bug-report";
};

export type DiscordGatewayDeps = {
  fetchMessageFn: typeof fetchChannelMessage;
  isChannelEnabledFn: typeof isDiscordChannelEnabled;
  importPostFn: typeof importDiscordPost;
  bugReportFn: typeof handleBugReportDM;
};

export const defaultDiscordGatewayDeps: DiscordGatewayDeps = {
  fetchMessageFn: fetchChannelMessage,
  isChannelEnabledFn: isDiscordChannelEnabled,
  importPostFn: importDiscordPost,
  bugReportFn: handleBugReportDM,
};

const emptyResult = (): Omit<GatewayMessageResult, "outcome"> => ({
  drafted: 0,
  skipped: 0,
  skippedNoPrice: 0,
  failed: 0,
  reposted: 0,
  collectionMatched: 0,
  draftedListings: [],
});

export async function handleGatewayMessageCreate(
  input: { catalog: IndexedCatalog; event: GatewayMessageCreateEvent; origin: string },
  depsInput: Partial<DiscordGatewayDeps> = {},
): Promise<GatewayMessageResult> {
  const deps = { ...defaultDiscordGatewayDeps, ...depsInput };
  const empty = emptyResult();
  // The bot's own messages (and other bots') never import.
  if (input.event.author?.bot === true) return { ...empty, outcome: "ignored-bot" };
  // DMs have no guild — the import is a per-server storefront feature.
  // But a DM is where a user reports a bug: fetch the message over
  // REST (same as the guild path — the dispatch carries no content
  // without the Message Content intent) and let the bug-report intake
  // decide. Anything that is not a bug report stays "ignored-dm" —
  // general DM chatting belongs to the general-AI bot (a later
  // slice), never to the import.
  const guildId = input.event.guild_id ?? null;
  const channelId = input.event.channel_id;
  if (!guildId) {
    const fetched = await deps.fetchMessageFn(channelId, input.event.id);
    if (!fetched.ok || !fetched.message) {
      return { ...empty, outcome: "fetch-failed", error: fetched.error ?? "Discord did not return that message." };
    }
    const message = fetched.message;
    const result = await deps.bugReportFn({
      userId: message.author?.id ?? input.event.author?.id ?? "",
      username: message.author?.username ?? input.event.author?.username ?? "Discord user",
      text: message.content ?? "",
      origin: input.origin,
    });
    return { ...empty, outcome: result.handled ? "bug-report" : "ignored-dm" };
  }
  // Only channels the server opted in to the import ever draft.
  const enabled = await deps.isChannelEnabledFn(guildId, channelId).catch(() => false);
  if (!enabled) return { ...empty, outcome: "ignored-channel" };
  // The dispatch has no content without the Message Content intent —
  // fetch the message back over REST, which always includes it.
  const fetched = await deps.fetchMessageFn(channelId, input.event.id);
  if (!fetched.ok || !fetched.message) {
    return { ...empty, outcome: "fetch-failed", error: fetched.error ?? "Discord did not return that message." };
  }
  const result = await deps.importPostFn({
    catalog: input.catalog,
    message: fetched.message,
    guildId,
    channelId,
    origin: input.origin,
    source: "gateway",
  });
  return result;
}
