import { getCatalog } from "@/lib/catalog";
import { dbErrorResponse, guardWrite, noStore, readBody } from "@/lib/market-guard";
import { asPriceCents } from "@/lib/marketplace";
import { createListing } from "@/lib/marketplace-store";
import { fetchRedditPost, parseImportPost, parseRedditPostUrl } from "@/lib/reddit-import";

export const runtime = "nodejs";

/**
 * Reddit import prototype — POST { postUrl } to preview what a
 * r/pkmntcgtrades post would become, POST { postUrl, confirm: true } to
 * create it as a DRAFT listing. Drafts are never auto-published: the
 * seller reviews the draft on its listing page, adds their own photos,
 * and publishes it. Read-only until confirm: no Reddit account, no live
 * posting, no auto-publish.
 *
 * Confirm also accepts matchIndex (which card when the title names more
 * than one) and priceCents (when the post states no price).
 */
export async function POST(request: Request) {
  const checked = await guardWrite(request, "imports:reddit");
  if ("response" in checked) return checked.response;
  const input = await readBody(request);
  if (!input) return Response.json({ error: "That wasn’t readable." }, { status: 400 });
  const postUrl = typeof input.postUrl === "string" ? input.postUrl : "";
  const postId = parseRedditPostUrl(postUrl);
  if (!postId) {
    return Response.json(
      { error: "That doesn’t look like a Reddit post URL. Paste a link like https://www.reddit.com/r/pkmntcgtrades/comments/abc123/title/." },
      { status: 400 },
    );
  }
  let post;
  try {
    post = await fetchRedditPost(postId);
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Reddit didn’t return that post." }, { status: 502 });
  }
  const parsed = parseImportPost(getCatalog(), post);
  if (!input.confirm) {
    return Response.json({ preview: { post, matches: parsed.matches, priceCents: parsed.priceCents, note: parsed.note } }, { headers: noStore });
  }
  const matchIndex = typeof input.matchIndex === "number" && Number.isInteger(input.matchIndex) ? input.matchIndex : 0;
  const match = parsed.matches[matchIndex];
  if (!match) {
    return Response.json({ error: parsed.note || "That post doesn’t name a card clearly enough to draft." }, { status: 422 });
  }
  const priceCents = input.priceCents === undefined ? parsed.priceCents : asPriceCents(input.priceCents);
  if (priceCents === null) {
    return Response.json({ error: "No price on the post — send a priceCents between $0.50 and $100,000 to draft it." }, { status: 422 });
  }
  try {
    const listing = await createListing({
      sellerId: checked.user.id,
      sellerName: checked.user.name,
      sellerAvatar: checked.user.avatar,
      cardId: match.cardId,
      printSlug: match.printSlug,
      kind: match.kind,
      company: match.company,
      grade: match.grade,
      wear: null,
      quantity: 1,
      priceCents,
      notes: `Draft imported from r/pkmntcgtrades — review before publishing. ${post.permalink}`,
      photos: post.pictures.slice(0, 6),
      certNumber: null,
      status: "draft",
      source: "reddit",
      originRef: post.permalink,
      // User-initiated import (§21): origin 'manual' — the user pasted
      // the URL themselves, unlike the bot-ingested Discord drafts.
      origin: "manual",
    });
    return Response.json({ listing, url: `/listings/${listing.id}` }, { status: 201, headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
