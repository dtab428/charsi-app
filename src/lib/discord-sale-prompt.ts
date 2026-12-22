import { buildSaleRemovalComponents, buildSaleRemovalEmbed } from "./discord-interactions";
import { sendDiscordDM, type DiscordSendResult } from "./discord";

/**
 * Discord connector: the off-platform sale prompt (slice 8, spec
 * §15.2). When a seller marks a listing sold outside Charsi checkout,
 * the bot DMs them — "You sold X — take it out of your collection?"
 * — with yes/no buttons on the same message. This file is the
 * connector layer (spec §22): it only sends; the decision (which
 * entry, how many) lives in the core sale-sync module, and the button
 * handler lives in the interactions route.
 *
 * The DM is best-effort and never throws: a failed send is a result
 * the caller logs, and the site prompt is the fallback — the seller
 * sees the same question on the listing page either way.
 */
export async function sendSaleRemovalPrompt(input: {
  sellerId: string;
  listingId: string;
  cardLabel: string;
  listingUrl: string;
  entryId: string;
  quantityAtPrompt: number;
}): Promise<DiscordSendResult> {
  return sendDiscordDM(
    input.sellerId,
    [buildSaleRemovalEmbed(input.cardLabel, input.listingUrl)],
    buildSaleRemovalComponents(input.listingId, input.sellerId, input.entryId, input.quantityAtPrompt),
  );
}
