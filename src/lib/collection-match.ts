import type { CollectionEntry } from "./collection-store";
import type { ImportMatch } from "./reddit-import";
import { isWear, type Wear } from "./wear";

/**
 * Collection match on post (slice 8, spec §15.2): when a scraped post's
 * author has the matched card in their Charsi collection, the draft is
 * pre-filled from that collection entry — grade, company, cert number,
 * printing, and the entry's slab photos. A post for a card the author
 * does NOT own drafts normally — no block, no warning, just no pre-fill.
 *
 * Pure matching; the cron reads the author's collection and calls these.
 * Only the author's own entries are ever passed in (§9).
 */

export type CollectionPrefill = {
  kind: "raw" | "graded";
  company: string | null;
  grade: string | null;
  /** The print slug the author owns, when the entry has one. */
  printSlug: string | null;
  wear: Wear | null;
  certNumber: string | null;
  /** The entry's slab photos, first — the draft's own pictures follow. */
  photos: string[];
};

function sameCompany(a: string | null | undefined, b: string | null | undefined): boolean {
  return (a ?? "").trim().toUpperCase() === (b ?? "").trim().toUpperCase();
}

/**
 * The author's entry for this match, or null. The card must be the same;
 * a graded match needs the same grader + grade, a raw match needs a raw
 * entry. A cert number, when the match carries one, must agree — two
 * graded copies with different certs are different slabs. Among several
 * copies, the one whose printing matches wins; otherwise the first.
 */
export function matchCollectionEntry(entries: CollectionEntry[], match: ImportMatch, certNumber?: string | null): CollectionEntry | null {
  const candidates = entries.filter((entry) => {
    if (entry.cardId !== match.cardId) return false;
    if (match.kind === "graded") {
      if (entry.kind !== "graded") return false;
      if (!sameCompany(entry.company, match.company)) return false;
      if ((entry.grade ?? "") !== (match.grade ?? "")) return false;
    } else if (entry.kind !== "raw") {
      return false;
    }
    if (certNumber && entry.kind === "graded" && (entry.certNumber ?? "") !== "" && entry.certNumber !== certNumber) return false;
    return true;
  });
  if (candidates.length === 0) return null;
  const printHit = candidates.find((entry) => (entry.printing ?? "") !== "" && entry.printing === match.printSlug);
  if (printHit) return printHit;
  const certHit = certNumber ? candidates.find((entry) => entry.certNumber === certNumber) : undefined;
  if (certHit) return certHit;
  return candidates[0] ?? null;
}

/** The draft fields a matched entry pre-fills. The entry's slab photos lead; the post's pictures are appended by the caller. */
export function prefillFromCollection(entry: CollectionEntry): CollectionPrefill {
  return {
    kind: entry.kind,
    company: entry.kind === "graded" ? (entry.company ?? null) : null,
    grade: entry.kind === "graded" ? (entry.grade ?? null) : null,
    printSlug: entry.printing ?? null,
    wear: entry.kind === "raw" && isWear(entry.wear) ? entry.wear : null,
    certNumber: entry.kind === "graded" ? (entry.certNumber ?? null) : null,
    photos: Array.isArray(entry.slabPhotos) ? entry.slabPhotos.filter((url) => typeof url === "string" && url.startsWith("https://")) : [],
  };
}
