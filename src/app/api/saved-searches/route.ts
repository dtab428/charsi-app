import { dbErrorResponse, guardAuthed, noStore, readBody } from "@/lib/market-guard";
import { createSavedSearch, listSavedSearches, parseSavedSearchInput } from "@/lib/notifications";

/**
 * Saved searches (slice 22, eBay-style, Dan Dec 24). A user saves a
 * search — a card and/or a free-text query, optional max price — and
 * gets a notification when a new matching listing appears (instantly
 * on Charsi, via the favorites-alerts cron on eBay) and, when asked,
 * when a matching card sells. Per-search toggles are the per-item
 * control; there are deliberately no per-favorite toggles.
 */
export async function GET(request: Request) {
  const checked = await guardAuthed(request, "saved-searches");
  if ("response" in checked) return checked.response;
  try {
    const searches = await listSavedSearches(checked.user.id);
    return Response.json({ searches }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}

export async function POST(request: Request) {
  const checked = await guardAuthed(request, "saved-searches");
  if ("response" in checked) return checked.response;
  const input = await readBody(request);
  if (!input) return Response.json({ error: "That wasn’t readable." }, { status: 400 });
  const parsed = parseSavedSearchInput(input);
  if (!parsed) {
    return Response.json({ error: "Give the search a name and a card or a few words to match." }, { status: 400 });
  }
  try {
    const search = await createSavedSearch(checked.user.id, parsed);
    if (!search) return Response.json({ error: "Saved searches aren’t set up yet — migration 035 hasn’t been applied.", unconfigured: true }, { status: 503 });
    return Response.json({ search }, { status: 201, headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
