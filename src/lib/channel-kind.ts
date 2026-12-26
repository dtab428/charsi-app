/**
 * Plain words for a discord_channels kind (migration 011: 'trade',
 * 'sell', or 'both'). The raw kind is never shown on a card — it is
 * an unexplained suffix ("(both)"); the meaning lives in the
 * channel-name tooltip instead (Dec 25, Dan).
 */
export function channelKindLabel(kind: string | null | undefined): string | null {
  if (kind === "both") return "Reads trade and sell posts";
  if (kind === "trade") return "Reads trade posts";
  if (kind === "sell") return "Reads sell posts";
  return null;
}
