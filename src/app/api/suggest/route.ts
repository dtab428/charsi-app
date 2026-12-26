import { promises as fs } from "node:fs";
import path from "node:path";
import { getCatalog } from "@/lib/catalog";
import { loadCardAliases } from "@/lib/card-alias-store";
import { gradeScope } from "@/lib/grade-scope";
import { printKey } from "@/lib/prints";
import { parseNaturalQuery } from "@/lib/query-parse";
import { limited } from "@/lib/rate-limit";
import { enqueueOnDemandSales, exactSingleCardMatch } from "@/lib/sales-ondemand";
import { suggestItems, type SealedSearchItem } from "@/lib/searchable";

/**
 * Desk autocomplete: GET /api/suggest?q=moonbreon → the catalog
 * matches for the name part of the query, plus the parsed grade /
 * condition chips, so the dropdown can show what was understood.
 * Qualifiers ("PSA 8", "near mint") are stripped before matching —
 * the match is to the base card.
 *
 * Sealed products: read from data/catalog/sealed.json when the sealed
 * catalog lands (one JSON array; each item { id, name, setName?,
 * number?, image? }). No file yet — the list is cards only until
 * then, and a malformed file degrades to cards only rather than
 * failing the search.
 */
async function loadSealedItems(): Promise<SealedSearchItem[]> {
  try {
    const raw = await fs.readFile(path.join(process.cwd(), "data", "catalog", "sealed.json"), "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const items: SealedSearchItem[] = [];
    for (const entry of parsed) {
      if (!entry || typeof entry !== "object") continue;
      const record = entry as { id?: unknown; name?: unknown; setName?: unknown; number?: unknown; image?: unknown };
      if (typeof record.id !== "string" || typeof record.name !== "string") continue;
      if (!record.id.trim() || !record.name.trim()) continue;
      items.push({
        id: record.id,
        name: record.name,
        setName: typeof record.setName === "string" ? record.setName : null,
        number: typeof record.number === "string" ? record.number : null,
        image: typeof record.image === "string" ? record.image : null,
      });
    }
    return items;
  } catch {
    return [];
  }
}

export async function GET(request: Request) {
  const blocked = limited(request, "suggest", 60);
  if (blocked) return blocked;
  const q = new URL(request.url).searchParams.get("q") ?? "";
  if (q.length > 120) {
    return Response.json({ error: "That search is too long." }, { status: 400 });
  }
  const parsed = parseNaturalQuery(q);
  const suggestions = suggestItems(getCatalog(), parsed, await loadCardAliases(), await loadSealedItems());
  // Slice 3a: enqueue a fresh check only for an exact single-card
  // match — never per result. The Desk calls this same route, and
  // nothing distinguishes its calls from site search, so both report
  // source "search". One indexed upsert, no external fetch, and the
  // enqueue degrades silently — the suggestions answer never waits
  // on it failing.
  const exact = exactSingleCardMatch(suggestions, parsed.name);
  if (exact) {
    const scope = parsed.grade?.grade ? gradeScope({ company: parsed.grade.company, grade: parsed.grade.grade }) : "raw";
    await enqueueOnDemandSales({
      printKey: printKey(exact.cardId, "normal"),
      scope,
      cardId: exact.cardId,
      printSlug: "normal",
      source: "search",
    }).catch(() => undefined);
  }
  return Response.json(
    {
      suggestions,
      parsed: { grade: parsed.grade, condition: parsed.condition, rawCondition: parsed.rawCondition, chips: parsed.chips },
    },
    { headers: { "cache-control": "no-store" } },
  );
}
