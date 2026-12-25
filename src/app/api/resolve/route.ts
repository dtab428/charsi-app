import { getCatalog } from "@/lib/catalog";
import { loadCardAliases } from "@/lib/card-alias-store";
import { parseList } from "@/lib/parse";
import { limited } from "@/lib/rate-limit";
import { resolveText, type LockedPick } from "@/lib/resolve";

/** A dropdown pick the Desk pins to a line slot so the pull keeps the
    card the user chose. Anything malformed is dropped, never trusted:
    a bad lock falls back to normal resolution for that line. */
function lockedPicks(value: unknown): Record<number, LockedPick> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const locked: Record<number, LockedPick> = {};
  for (const [slot, entry] of Object.entries(value as Record<string, unknown>)) {
    const index = Number(slot);
    if (!Number.isInteger(index) || index < 0) continue;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const pick = entry as { cardId?: unknown; finish?: unknown };
    if (typeof pick.cardId !== "string" || !pick.cardId) continue;
    const finish = pick.finish;
    locked[index] = {
      cardId: pick.cardId,
      finish:
        finish === "normal" || finish === "holo" || finish === "reverse" ? finish : finish == null ? null : undefined,
    };
  }
  return locked;
}

export async function POST(request: Request) {
  const blocked = limited(request, "resolve", 24);
  if (blocked) return blocked;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "The list wasn’t readable." }, { status: 400 });
  }
  const record = body && typeof body === "object" ? (body as { text?: unknown; game?: unknown; locked?: unknown }) : {};
  const text = typeof record.text === "string" ? record.text : "";
  const game = typeof record.game === "string" ? record.game : "pokemon";
  if (game !== "pokemon") {
    return Response.json({ error: "That catalog isn’t connected yet. Pokémon is the live desk." }, { status: 400 });
  }
  if (text.length > 12_000) {
    return Response.json({ error: "That list is too long. Split it and pull again." }, { status: 400 });
  }
  if (parseList(text).length > 80) {
    return Response.json({ error: "Keep a pull to 80 cards." }, { status: 400 });
  }

  try {
    // DB-backed nicknames when migration 041 is applied; the verified
    // seed otherwise — search never breaks on a missing table.
    const items = resolveText(getCatalog(), text, await loadCardAliases(), lockedPicks(record.locked));
    return Response.json({ items }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    console.error("resolve failed");
    const message = error instanceof RangeError ? error.message : "The catalog couldn’t be searched.";
    return Response.json({ error: message }, { status: 500 });
  }
}
