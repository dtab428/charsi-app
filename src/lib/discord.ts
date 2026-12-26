import crypto from "node:crypto";
import { alertDisplayName, alertListingPriceText, alertListingTitle, alertListingUnresolvedNote, type AlertListing } from "./email";
import { SELLER_BADGE_LABEL } from "./seller-badge";
import { TIMESTAMP_BADGE_LABEL, TIMESTAMP_BADGE_NOTE_SHORT } from "./timestamp-photo";

/**
 * Discord bot transport (slice 1: DM alerts; slice 2: interaction
 * verification). Plain fetch — no SDK, no gateway, no discord.js.
 *
 * The bot token lives in DISCORD_BOT_TOKEN and the interaction public
 * key in DISCORD_PUBLIC_KEY (Vercel env). No key value is ever written
 * anywhere; only the env var names appear here. Both send functions
 * return { configured: false } when their credential is unset and never
 * throw, the same pattern as the Resend sender in email.ts — so one bad
 * DM cannot fail a whole cron run.
 */

export type DiscordEmbedField = {
  name: string;
  value: string;
  inline?: boolean;
};

export type DiscordEmbed = {
  title?: string;
  description?: string;
  url?: string;
  color?: number;
  image?: { url: string };
  thumbnail?: { url: string };
  fields?: DiscordEmbedField[];
  footer?: { text: string };
};

export type DiscordComponent = {
  type: number;
  components?: { type: number; style?: number; label?: string; custom_id?: string; url?: string }[];
  style?: number;
  label?: string;
  custom_id?: string;
  url?: string;
};

export type DiscordSendResult = {
  configured: boolean;
  ok: boolean;
  error?: string;
  /** The Discord message id, when the send landed — the caller needs it to edit the message later (listing-watch progress → result). */
  messageId?: string;
};

const DISCORD_API = "https://discord.com/api/v10";

/** The Charsi gold from the account page, as a Discord embed color. */
export const CHARSI_GOLD = 0xd4a574;

export function discordConfigured(): boolean {
  return Boolean(process.env.DISCORD_BOT_TOKEN?.trim());
}

/**
 * Best-effort display name for a Discord user id (server digests,
 * slice 24): the global name when set, else the username. Returns
 * null when the bot is not configured, the user does not exist, or
 * Discord does not answer — never throws. The digest falls back to
 * the stored author name, then the author id.
 */
export async function fetchDiscordUsername(userId: string): Promise<string | null> {
  const token = process.env.DISCORD_BOT_TOKEN?.trim();
  if (!token) return null;
  if (!/^\d{17,20}$/.test(userId)) return null;
  try {
    const response = await fetch(`${DISCORD_API}/users/${userId}`, {
      headers: { authorization: `Bot ${token}`, accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return null;
    const user = (await response.json()) as { global_name?: unknown; username?: unknown };
    const name =
      typeof user.global_name === "string" && user.global_name.trim()
        ? user.global_name.trim()
        : typeof user.username === "string"
          ? user.username
          : "";
    return name ? name.slice(0, 40) : null;
  } catch {
    return null;
  }
}

/**
 * The raw Discord username for a user id — the @handle buyers use to
 * find a seller on Discord. The global name is NOT a handle, so this
 * reads `username` only, and validates it the way Discord does
 * (2–32 characters, letters, digits, underscore, period). Best-effort,
 * never throws: null when the bot is not configured, the user does
 * not exist, or Discord does not answer.
 */
export async function fetchDiscordHandle(userId: string): Promise<string | null> {
  const token = process.env.DISCORD_BOT_TOKEN?.trim();
  if (!token) return null;
  if (!/^\d{17,20}$/.test(userId)) return null;
  try {
    const response = await fetch(`${DISCORD_API}/users/${userId}`, {
      headers: { authorization: `Bot ${token}`, accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return null;
    const user = (await response.json()) as { username?: unknown };
    const handle = typeof user.username === "string" ? user.username.trim() : "";
    return /^[A-Za-z0-9_.]{2,32}$/.test(handle) ? handle : null;
  } catch {
    return null;
  }
}

function dollars(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function alertEmbed(listing: AlertListing, footer: string | null): DiscordEmbed {
  const title = truncateEmbedText(alertListingTitle(listing), 256);
  const fields: DiscordEmbedField[] = [];
  if (listing.setName) fields.push({ name: "Set", value: truncateEmbedText(listing.setName, 256), inline: true });
  if (listing.setNumber) fields.push({ name: "Number", value: truncateEmbedText(listing.setNumber, 256), inline: true });
  if (listing.gradeLabel) fields.push({ name: "Grade", value: truncateEmbedText(listing.gradeLabel, 256), inline: true });
  fields.push({ name: "Price", value: alertListingPriceText(listing), inline: true });
  const unresolved = alertListingUnresolvedNote(listing);
  // Slice 9: the timestamp-photo badge, in the same honest words as the
  // web listing page — "photo included", never "verified" or a guarantee.
  const badge = listing.timestampPhotoIncluded ? ` · ${TIMESTAMP_BADGE_LABEL}` : "";
  // Slice 12: the Seller badge — a trust signal, never a guarantee.
  const sellerBadge = listing.sellerBadged ? ` · ${SELLER_BADGE_LABEL}` : "";
  const description = [unresolved, badge || sellerBadge ? `${badge}${sellerBadge}`.replace(/^ · /, "") : null]
    .filter(Boolean)
    .join("\n");
  const thumbnail =
    listing.thumbnailUrl?.trim() && /^https?:\/\//.test(listing.thumbnailUrl.trim()) ? { url: listing.thumbnailUrl.trim() } : undefined;
  return {
    title,
    description: description || undefined,
    url: listing.url,
    color: CHARSI_GOLD,
    thumbnail,
    fields: fields.length > 0 ? fields : undefined,
    footer: footer ? { text: footer } : undefined,
  };
}

/**
 * Pure: the human intro for a wishlist DM (Dec 25, ~01:30am — Dan:
 * the bot should talk like a person, not a bullet list). The message
 * content carries the voice; the embeds underneath carry the facts.
 */
export function buildAlertDMContent(listings: AlertListing[]): string {
  if (listings.length === 0) return "";
  return "Hey — here's what just showed up for you:";
}

/**
 * Pure: one link button per alerted listing (Dec 25, ~01:30am — the
 * old inline text links were hard to tap on a phone). Each button is a
 * big tappable target that opens that listing. Discord allows 5
 * buttons per action row; a message holds at most 5 rows, so the
 * buttons cover the same listings the embeds show (max 10).
 */
export function buildAlertDMComponents(listings: AlertListing[]): DiscordComponent[] {
  const shown = listings.slice(0, 10);
  if (shown.length === 0) return [];
  const rows: DiscordComponent[] = [];
  for (let i = 0; i < shown.length; i += 5) {
    rows.push({
      type: 1,
      components: shown.slice(i, i + 5).map((listing) => ({
        type: 2,
        style: 5,
        // The price rides on the label: four listings of one card
        // ("Rayquaza ex" x4) need tell-apart buttons, not four
        // identical "View Rayquaza ex" labels.
        label: truncateEmbedText(`View ${alertDisplayName(listing)} · ${alertListingPriceText(listing)}`, 80),
        url: listing.url,
      })),
    });
  }
  return rows;
}

/**
 * Pure: one DM embed per fresh listing (Dec 25, ~01:28am — the old
 * single embed said only "Rayquaza — $price" per line and Dan could
 * not tell four Rayquazas apart). Each embed carries the card name,
 * set, set number, grade, price, a thumbnail, and the listing link.
 * Discord caps a message at 10 embeds; beyond that the last embed
 * notes how many more there are. An unresolved card says so instead
 * of guessing a set or number.
 */
/**
 * Human voice for an alert DM (Dan, Dec 25 ~01:30am): the bot talks
 * like a person telling you something just showed up, and the
 * listing details (the embeds) sit underneath. One listing names
 * it; several just count. A priceless draft reads "Best Offer" —
 * the priceless rule (migration 031) says that is what it is.
 */
export function buildAlertDMLead(listings: AlertListing[]): string {
  if (listings.length === 0) return "";
  if (listings.length === 1) {
    const listing = listings[0] as AlertListing;
    const price = listing.priceCents !== null && listing.priceCents > 0 ? dollars(listing.priceCents) : "Best Offer";
    const print = listing.printLabel ? ` · ${listing.printLabel}` : "";
    return `hey, this just showed up — ${listing.cardName}${print} at ${price}`;
  }
  return `hey, ${listings.length} new ones just showed up for your wishlist:`;
}

export function buildAlertDMEmbeds(listings: AlertListing[]): DiscordEmbed[] {
  if (listings.length === 0) return [];
  const shown = listings.slice(0, 10);
  // Slice 9: when a badge is shown, the footer says what it means —
  // possession at photo time, not a guarantee — so the DM never
  // oversells it.
  const footer = listings.some((listing) => listing.timestampPhotoIncluded)
    ? `You're getting this because you turned on listing alerts on Charsi. Turn them off from your account page. ${TIMESTAMP_BADGE_NOTE_SHORT}`
    : "You're getting this because you turned on listing alerts on Charsi. Turn them off from your account page.";
  const embeds = shown.map((listing, index) => alertEmbed(listing, index === shown.length - 1 ? footer : null));
  if (listings.length > shown.length) {
    const extra = listings.length - shown.length;
    embeds.push({
      title: `…and ${extra} more new listing${extra === 1 ? "" : "s"}`,
      description: "See them all on Charsi.",
      color: CHARSI_GOLD,
    });
  }
  return embeds;
}

function discordError(status: number): string {
  if (status === 403) return "Discord would not let the bot DM this user (DMs closed or the bot blocked).";
  if (status === 404) return "Discord does not know this user.";
  if (status === 429) return "Discord is rate-limiting DMs right now.";
  return "Discord did not accept the DM.";
}

function channelError(status: number): string {
  if (status === 403) return "Discord would not let the bot post in that channel (missing permission).";
  if (status === 404) return "Discord does not know that channel.";
  if (status === 429) return "Discord is rate-limiting channel posts right now.";
  return "Discord did not accept the channel post.";
}

/**
 * Post embeds to a Discord channel by id (slice 10: sales
 * announcements, welcome messages, the embed builder). Same
 * never-throw contract as sendDiscordDM — a failed post returns
 * { ok: false } and the caller decides what to tell the user.
 * `content` is plain message text alongside the embeds (the gateway
 * worker's natural-language replies ride on it); embeds-only callers
 * pass nothing and behave exactly as before.
 */
export async function sendChannelMessage(
  channelId: string,
  embeds: DiscordEmbed[],
  components?: DiscordComponent[],
  content?: string,
): Promise<DiscordSendResult> {
  const token = process.env.DISCORD_BOT_TOKEN?.trim();
  if (!token) return { configured: false, ok: false };
  if (!/^[0-9]{5,25}$/.test(channelId)) return { configured: true, ok: false, error: "Not a Discord channel id." };
  const text = content?.trim() ? content.trim().slice(0, 2000) : undefined;
  if (embeds.length === 0 && (components ?? []).length === 0 && !text) return { configured: true, ok: false, error: "Nothing to send." };
  try {
    const send = await fetch(`${DISCORD_API}/channels/${channelId}/messages`, {
      method: "POST",
      headers: { authorization: `Bot ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ ...(text ? { content: text } : {}), embeds, ...(components ? { components } : {}) }),
      signal: AbortSignal.timeout(10000),
    });
    if (!send.ok) return { configured: true, ok: false, error: channelError(send.status) };
    const sent = (await send.json().catch(() => null)) as { id?: unknown } | null;
    return { configured: true, ok: true, messageId: typeof sent?.id === "string" ? sent.id : undefined };
  } catch {
    return { configured: true, ok: false, error: "Discord did not answer in time." };
  }
}

/**
 * Edit a channel message the bot sent (listing-watch progress →
 * result: "Pulling that listing from eBay…" becomes the extracted
 * details, in place, instead of a second message). Same never-throw
 * shape as sendChannelMessage. A 404 means the message is gone —
 * the caller sends a fresh one instead.
 */
export async function editChannelMessage(
  channelId: string,
  messageId: string,
  embeds: DiscordEmbed[],
  components?: DiscordComponent[],
  content?: string,
): Promise<DiscordSendResult> {
  const token = process.env.DISCORD_BOT_TOKEN?.trim();
  if (!token) return { configured: false, ok: false };
  if (!/^[0-9]{5,25}$/.test(channelId) || !/^[0-9]{5,25}$/.test(messageId)) {
    return { configured: true, ok: false, error: "Not a Discord channel or message id." };
  }
  const text = content?.trim() ? content.trim().slice(0, 2000) : undefined;
  if (embeds.length === 0 && (components ?? []).length === 0 && !text) return { configured: true, ok: false, error: "Nothing to send." };
  try {
    const edited = await fetch(`${DISCORD_API}/channels/${channelId}/messages/${messageId}`, {
      method: "PATCH",
      headers: { authorization: `Bot ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ ...(text ? { content: text } : {}), embeds, ...(components ? { components } : {}) }),
      signal: AbortSignal.timeout(10000),
    });
    if (!edited.ok) return { configured: true, ok: false, error: channelError(edited.status) };
    return { configured: true, ok: true, messageId };
  } catch {
    return { configured: true, ok: false, error: "Discord did not answer in time." };
  }
}

/**
 * Pure: the new-listing feed embed (Dan, Dec 24 ~11:52pm — the
 * Charsi home server's #new-listings channel). Card + price always;
 * auctions say "Starting bid", fixed listings say "Listed at". The
 * seller's name is shown because the listing itself is public — the
 * marketplace page names the seller too. The first photo rides
 * along when the listing has one, so the feed reads like a card,
 * not a line of text.
 */
export function buildListingFeedEmbed(input: {
  cardLabel: string;
  /** Null = Best Offer (migration 031): a priceless active listing still feeds, with no price. */
  priceCents: number | null;
  isAuction: boolean;
  sellerName: string;
  listingUrl: string;
  photoUrl: string | null;
}): DiscordEmbed {
  const priceLine =
    input.priceCents === null
      ? "Best Offer"
      : input.isAuction
        ? `Starting bid ${dollars(input.priceCents)}`
        : `Listed at ${dollars(input.priceCents)}`;
  return {
    title: "New on Charsi",
    description: `${input.cardLabel} — ${priceLine}, listed by ${input.sellerName}.`,
    url: input.listingUrl,
    color: CHARSI_GOLD,
    image: input.photoUrl ? { url: input.photoUrl } : undefined,
  };
}

function createChannelError(status: number): string {
  if (status === 403) return "Discord would not let the bot create a channel there (it needs Manage Channels).";
  if (status === 404) return "Discord does not know that server.";
  if (status === 429) return "Discord is rate-limiting channel creation right now.";
  return "Discord did not create the channel.";
}

/**
 * Create a public text channel in a guild (Charsi home-server
 * setup, scripts/discord-setup-charsi-server.ts). Returns the new
 * channel id, or { ok: false } with the reason — never throws. The
 * bot needs Manage Channels in that guild; a 403 here is the normal
 * signal it does not have it.
 */
export async function createGuildTextChannel(
  guildId: string,
  name: string,
  topic?: string,
): Promise<{ configured: boolean; ok: boolean; channelId?: string; error?: string }> {
  const token = process.env.DISCORD_BOT_TOKEN?.trim();
  if (!token) return { configured: false, ok: false };
  if (!/^[0-9]{5,25}$/.test(guildId)) return { configured: true, ok: false, error: "Not a Discord server id." };
  const cleanName = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  if (!cleanName) return { configured: true, ok: false, error: "Give the channel a name." };
  try {
    const created = await fetch(`${DISCORD_API}/guilds/${guildId}/channels`, {
      method: "POST",
      headers: { authorization: `Bot ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ name: cleanName, type: 0, ...(topic?.trim() ? { topic: topic.trim().slice(0, 1024) } : {}) }),
      signal: AbortSignal.timeout(10000),
    });
    if (!created.ok) return { configured: true, ok: false, error: createChannelError(created.status) };
    const channel = (await created.json()) as { id?: unknown };
    if (typeof channel.id !== "string") return { configured: true, ok: false, error: "Discord did not return the new channel." };
    return { configured: true, ok: true, channelId: channel.id };
  } catch {
    return { configured: true, ok: false, error: "Discord did not answer in time." };
  }
}

function truncateEmbedText(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

/**
 * Pure: the link button for a notification DM (Dec 25, ~01:30am — a
 * big tappable target on a phone beats the inline "[View on Charsi]"
 * text link). One row, one button; no button when there is no link.
 */
export function buildNotificationDMComponents(link: string): DiscordComponent[] {
  if (!link.trim()) return [];
  return [{ type: 1, components: [{ type: 2, style: 5, label: "View on Charsi", url: link.trim() }] }];
}

/**
 * Pure: the sales-announcement embed (slice 10, spec §15.4). Card +
 * price always; the seller's name only when they consented (the
 * caller passes null otherwise — this builder never decides consent
 * itself). The reputation field rides along only when the name does.
 */
export function buildSaleAnnouncementEmbed(input: {
  cardLabel: string;
  priceCents: number;
  sellerName: string | null;
  reputation?: { name: string; value: string } | null;
  listingUrl: string;
}): DiscordEmbed {
  const price = dollars(input.priceCents);
  const sellerLine = input.sellerName ? ` — sold by ${input.sellerName}` : "";
  return {
    title: "Sold on Charsi",
    description: `${input.cardLabel} sold for ${price} on Charsi${sellerLine}.`,
    url: input.listingUrl,
    color: CHARSI_GOLD,
    fields: input.sellerName && input.reputation ? [input.reputation] : undefined,
    footer: { text: "A sale on Charsi — payment confirmed before this was posted." },
  };
}

/**
 * Pure: the embed builder (slice 10, spec §16.2). Title / body /
 * optional image → one embed for the announcements channel. Discord
 * caps a title at 256 characters and a description at 4096; longer
 * input is cut off instead of failing the send.
 */
export function buildAnnouncementEmbed(input: { title: string; body: string; imageUrl?: string | null }): DiscordEmbed {
  const title = truncateEmbedText(input.title.trim(), 256) || "Announcement";
  const description = truncateEmbedText(input.body.trim(), 4096) || "—";
  const image = input.imageUrl?.trim() ? { url: input.imageUrl.trim() } : undefined;
  return { title, description, color: CHARSI_GOLD, image };
}

/**
 * Pure: the welcome message for a new member (slice 10, spec §16.2).
 * `{member}` and `{server}` in the configured text are replaced; an
 * empty config falls back to the plain default. This builds the
 * message only — delivery needs the member-join event, which needs
 * the gateway (a later slice); see postWelcomeMessage.
 */
export function buildWelcomeMessage(input: { message: string | null; memberName: string; serverName: string }): string {
  const configured = input.message?.trim();
  const template = configured || "Welcome to {server}, {member}! Check out the marketplace on Charsi to buy and sell cards.";
  return template.replaceAll("{member}", input.memberName).replaceAll("{server}", input.serverName);
}

/**
 * Best-effort: the roles a user holds in a guild, as { id, name } pairs,
 * via REST (member → role ids, then the guild role list → names). Null
 * when the roles could not be read at all (bot token unset, bot not in
 * the guild, member not in the guild, Discord down) — distinct from an
 * empty list, which means the member was read and holds no roles.
 * Callers that only need names use getGuildMemberRoleNames, which
 * folds both cases to []. Role badges (src/lib/role-badges.ts) need the
 * distinction: a failed read must not wipe a badge, an empty read can.
 */
export async function getGuildMemberRoles(guildId: string, userId: string): Promise<{ id: string; name: string }[] | null> {
  const token = process.env.DISCORD_BOT_TOKEN?.trim();
  if (!token) return null;
  if (!/^[0-9]{5,25}$/.test(guildId) || !/^[0-9]{5,25}$/.test(userId)) return null;
  const headers = { authorization: `Bot ${token}` };
  try {
    const [memberRes, rolesRes] = await Promise.all([
      fetch(`${DISCORD_API}/guilds/${guildId}/members/${userId}`, { headers, signal: AbortSignal.timeout(10000) }),
      fetch(`${DISCORD_API}/guilds/${guildId}/roles`, { headers, signal: AbortSignal.timeout(10000) }),
    ]);
    if (!memberRes.ok || !rolesRes.ok) return null;
    const member = (await memberRes.json()) as { roles?: unknown };
    const roles = (await rolesRes.json()) as { id?: unknown; name?: unknown }[];
    if (!Array.isArray(member.roles) || !Array.isArray(roles)) return null;
    const names = new Map<string, string>();
    for (const role of roles) {
      if (typeof role.id === "string" && typeof role.name === "string") names.set(role.id, role.name);
    }
    return member.roles
      .filter((id): id is string => typeof id === "string")
      .map((id) => ({ id, name: names.get(id) ?? "" }))
      .filter((role) => role.name !== "");
  } catch {
    return null;
  }
}

/**
 * Best-effort: the role names a user holds in a guild, via REST
 * (member → role ids, then the guild role list → names). [] on any
 * failure or when the bot token is unset — the reputation score just
 * counts no roles then, never an error.
 */
export async function getGuildMemberRoleNames(guildId: string, userId: string): Promise<string[]> {
  return (await getGuildMemberRoles(guildId, userId))?.map((role) => role.name) ?? [];
}

/**
 * Send embeds as a DM to a Discord user id. Opens the DM channel first
 * (POST /users/@me/channels), then posts the message. A bot can only DM
 * users it shares a server with (or who DM'd it first) — a 403 here is
 * the normal signal for that, and the caller falls back to email.
 * `components` (slice 8: yes/no buttons on the sale-removal prompt)
 * ride on the same message when given. `content` (Dec 25, ~01:30am)
 * is the human intro line above the embeds — the bot talks like a
 * person, the embeds carry the facts.
 */
export async function sendDiscordDM(userId: string, embeds: DiscordEmbed[], components?: DiscordComponent[], content?: string): Promise<DiscordSendResult> {
  const token = process.env.DISCORD_BOT_TOKEN?.trim();
  if (!token) return { configured: false, ok: false };
  if (!/^[0-9]{5,25}$/.test(userId)) return { configured: true, ok: false, error: "Not a Discord user id." };
  const text = content?.trim() ? content.trim().slice(0, 2000) : "";
  if (embeds.length === 0 && (components ?? []).length === 0 && !text) return { configured: true, ok: false, error: "Nothing to send." };
  const headers = { authorization: `Bot ${token}`, "content-type": "application/json" };
  try {
    const open = await fetch(`${DISCORD_API}/users/@me/channels`, {
      method: "POST",
      headers,
      body: JSON.stringify({ recipient_id: userId }),
      signal: AbortSignal.timeout(10000),
    });
    if (!open.ok) return { configured: true, ok: false, error: discordError(open.status) };
    const channel = (await open.json()) as { id?: unknown };
    if (typeof channel.id !== "string") return { configured: true, ok: false, error: "Discord did not open a DM channel." };
    const send = await fetch(`${DISCORD_API}/channels/${channel.id}/messages`, {
      method: "POST",
      headers,
      body: JSON.stringify({ embeds, ...(components ? { components } : {}), ...(text ? { content: text } : {}) }),
      signal: AbortSignal.timeout(10000),
    });
    if (!send.ok) return { configured: true, ok: false, error: discordError(send.status) };
    return { configured: true, ok: true };
  } catch {
    return { configured: true, ok: false, error: "Discord did not answer in time." };
  }
}

/**
 * Pure: verify a Discord interaction request signature (Ed25519 over
 * timestamp + raw body). Discord sends the signature and timestamp as
 * x-signature-ed25519 / x-signature-timestamp headers. Node's crypto
 * verifies Ed25519 natively; the public key arrives as 32 raw bytes,
 * wrapped in the DER SPKI prefix Node expects. Any malformed input is
 * a verification failure, never a throw.
 */
export function verifyDiscordInteraction(publicKeyHex: string, signatureHex: string, timestamp: string, body: string): boolean {
  try {
    const publicKeyBytes = Buffer.from(publicKeyHex.trim(), "hex");
    const signatureBytes = Buffer.from(signatureHex.trim(), "hex");
    if (publicKeyBytes.length !== 32 || signatureBytes.length !== 64) return false;
    // DER-encoded SPKI wrapping of a raw Ed25519 public key.
    const derPrefix = Buffer.from("302a300506032b6570032100", "hex");
    const key = crypto.createPublicKey({ key: Buffer.concat([derPrefix, publicKeyBytes]), format: "der", type: "spki" });
    return crypto.verify(null, Buffer.from(timestamp + body, "utf8"), key, signatureBytes);
  } catch {
    return false;
  }
}
