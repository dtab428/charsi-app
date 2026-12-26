/**
 * Discord-import provenance — pure, client-safe helpers for the
 * "Imported from Discord" chip on the listing page (Dec 25, 2026).
 *
 * The system already knows a listing came from Discord
 * (`listings.source === 'discord'`); this module is only the visual:
 * the chip text and the tooltip detail. No database, no Discord API
 * — the server resolves the names and passes one
 * `DiscordProvenance` prop to the client component.
 */

export type DiscordProvenance = {
  /** Link back to the original Discord message. */
  messageUrl: string;
  /** The message's true post time (from its snowflake), ISO string. Null when the id is not a snowflake. */
  postedAtISO: string | null;
  /** Channel name, never a raw id. Null when it could not be resolved. */
  channelName: string | null;
  /** Server name, never a raw id. Null when it could not be resolved. */
  serverName: string | null;
};

/** "Dec 24, 2026, 3:04 PM" — the posted time as the tooltip shows it. Null for a bad/empty value. */
export function formatPostedAt(postedAtISO: string | null | undefined): string | null {
  if (!postedAtISO) return null;
  const date = new Date(postedAtISO);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/**
 * The tooltip detail for a Discord-imported listing. Every part that
 * did not resolve is omitted — never a raw id, never a dangling
 * "in # on". With nothing resolved beyond the import itself, the
 * sentence still says plainly what happened.
 */
export function discordProvenanceTooltipText(provenance: DiscordProvenance): string {
  const postedAt = formatPostedAt(provenance.postedAtISO);
  const where = [provenance.channelName ? `#${provenance.channelName}` : null, provenance.serverName ? `on ${provenance.serverName}` : null]
    .filter((part): part is string => part !== null)
    .join(" ");
  const parts: string[] = [];
  if (where) parts.push(`in ${where}`);
  if (postedAt) parts.push(postedAt);
  const lead = parts.length > 0 ? `Posted ${parts.join(" · ")}` : "Posted";
  return `${lead} — this listing was created automatically from that Discord message.`;
}

/** Tooltip for a Discord listing whose original message link was not recorded. */
export const DISCORD_PROVENANCE_UNRESOLVED_TOOLTIP =
  "Imported from Discord — the original message link wasn't recorded for this listing.";
