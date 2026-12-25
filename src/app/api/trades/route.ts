import { getCatalog } from "@/lib/catalog";
import { listViewerDiscordDrafts } from "@/lib/discord-scrape-store";
import { requireViewer } from "@/lib/guard";
import { getListing } from "@/lib/marketplace-store";
import { limited } from "@/lib/rate-limit";
import { recentTrades } from "@/lib/reddit";
import { currentUser } from "@/lib/session";
import { readTrade } from "@/lib/trade-read";

type DiscordRow = {
  id: string;
  title: string;
  author: string;
  permalink: string;
  created: number;
  pictures: string[];
  matches: { id: string; name: string; setName: string; number: string; printedTotal: number }[];
  note: string;
  listingId: string;
  listingUrl: string;
  source: "discord";
  /** Slice 8: the draft was pre-filled from the author's collection entry. */
  collectionMatched: boolean;
};

/**
 * The viewer's own Discord drafts, newest first — pulled from trade
 * channels by the discord-pull cron, one draft per matched post. Only
 * the author ever sees their drafts. A missing migration 011, a
 * missing listing, or a signed-out viewer all degrade to an empty
 * section instead of failing the Reddit feed.
 */
async function discordRowsFor(viewerId: string): Promise<DiscordRow[]> {
  const imports = await listViewerDiscordDrafts(viewerId, 25);
  const rows: DiscordRow[] = [];
  for (const item of imports) {
    if (!item.listingId) continue;
    const listing = await getListing(item.listingId).catch(() => null);
    if (!listing || listing.status !== "draft") continue;
    const card = listing.card;
    const collectionMatched = item.collectionEntryId !== null;
    // Dec 24: a draft says what it is — a lot, a priceless Best
    // Offer, or one that still needs its card picked.
    const lotCount = listing.lotItems?.length ?? 0;
    const note = !card
      ? "The post didn't name a card clearly — pick the card on the draft before publishing."
      : lotCount > 1
        ? `Lot of ${lotCount} cards for one price — sold together, not separately. Review it before publishing.`
        : listing.priceCents === null
          ? "Best Offer — no price on the post. Set a price or leave it open to offers. Review it before publishing."
          : collectionMatched
            ? "Matched to your collection — grade, cert, and slab photos came from your collection entry. Review it before publishing."
            : "Draft from your Discord post — review it before publishing.";
    rows.push({
      id: item.messageId,
      title: item.messageText || "Discord post",
      author: listing.sellerName,
      permalink: `https://discord.com/channels/${item.guildId}/${item.channelId}/${item.messageId}`,
      created: Number.isFinite(Date.parse(item.createdAt)) ? Math.floor(Date.parse(item.createdAt) / 1000) : 0,
      pictures: listing.photos,
      matches: card
        ? [{ id: card.id, name: card.name, setName: card.setName, number: card.number, printedTotal: card.printedTotal }]
        : [],
      note,
      listingId: listing.id,
      listingUrl: `/listings/${listing.id}`,
      source: "discord",
      collectionMatched,
    });
  }
  return rows;
}

export async function GET(request: Request) {
  const viewer = await requireViewer(request);
  if (viewer) return viewer;
  const blocked = limited(request, "trades", 30);
  if (blocked) return blocked;
  try {
    const catalog = getCatalog();
    const posts = await recentTrades();
    const rows = posts.map((post) => ({ ...post, selftext: undefined, ...readTrade(catalog, post) }));
    const user = await currentUser().catch(() => null);
    let discord: DiscordRow[] = [];
    if (user) {
      try {
        discord = await discordRowsFor(user.id);
      } catch {
        discord = [];
      }
    }
    return Response.json({ posts: rows, discord }, { headers: { "cache-control": "private, max-age=120" } });
  } catch {
    console.error("trades failed");
    return Response.json({ error: "Trade posts didn’t load." }, { status: 502 });
  }
}
