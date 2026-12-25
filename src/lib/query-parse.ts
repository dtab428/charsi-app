import { finishLabel } from "./format";
import { normalize, pullCondition, pullFinish, pullGrading, type LineFinish } from "./parse";
import { WEAR_LABEL, type Wear } from "./wear";

/**
 * One-line natural queries (Dec 25, 2026, Dan on a voice call): the
 * Desk search box takes a whole line like "PSA 8 Karen's Umbreon"
 * or "near mint charizard". The match is to the BASE CARD and the
 * rest is parsed as qualifiers — grade, finish, and condition — NOT
 * as part of the name. The same parser runs on the client (instant
 * chips in the autocomplete dropdown) and on the server (the
 * /api/suggest route strips qualifiers before matching, and parseList
 * strips them before resolving, so Enter works exactly like tapping a
 * suggestion).
 *
 * Client-safe and pure: no database, no catalog.
 */

export type QueryChip = { label: string; kind: "grade" | "finish" | "condition" | "raw" };

export type ParsedQuery = {
  /** The name part, qualifiers stripped: "karen's umbreon". */
  name: string;
  grade: { company: string; grade: string | null } | null;
  /** The finish the line asked for ("reverse holo", "holo", "non-holo"). */
  finish: LineFinish | null;
  /** The line said "stamp" — a reverse holo named by its stamp. */
  stampRead: boolean;
  condition: Wear | null;
  rawCondition: boolean;
  /** Display chips, grade first: [{ PSA 8 }, { Reverse Holo }, { Near Mint }]. */
  chips: QueryChip[];
};

export function parseNaturalQuery(text: string): ParsedQuery {
  const graded = pullGrading(text);
  const normalized = normalize(graded.text);
  const conditioned = pullCondition(normalized);
  const finished = pullFinish(conditioned.text);
  const chips: QueryChip[] = [];
  if (graded.grading) {
    chips.push({
      label: `${graded.grading.company}${graded.grading.grade ? ` ${graded.grading.grade}` : ""}`,
      kind: "grade",
    });
  }
  if (finished.finish) {
    chips.push({ label: finishLabel(finished.finish), kind: "finish" });
  }
  if (conditioned.condition) {
    chips.push({ label: WEAR_LABEL[conditioned.condition], kind: "condition" });
  }
  if (conditioned.rawCondition) {
    chips.push({ label: "Raw", kind: "raw" });
  }
  return {
    name: finished.text,
    grade: graded.grading,
    finish: finished.finish,
    stampRead: finished.stampRead,
    condition: conditioned.condition,
    rawCondition: conditioned.rawCondition,
    chips,
  };
}

/** Stage words a suggestion match ignores at the end of the name ("umbreon vmax" → "umbreon"). */
const STAGE_WORDS = new Set(["ex", "gx", "v", "vmax", "vstar", "break", "mega"]);

export function stripTrailingStages(tokens: string[]): string[] {
  const kept = [...tokens];
  while (kept.length > 1 && STAGE_WORDS.has(kept[kept.length - 1] ?? "")) kept.pop();
  return kept;
}

/**
 * The line a suggestion writes back into the Desk list when the user
 * taps it: qualifiers first, then the exact card name and number, so
 * the resolver lands on the picked print without guessing. The
 * condition word round-trips through parseList as the filter, and the
 * finish word round-trips as the printing — a tap must never drop a
 * finish the user typed ("Deoxys Rayquaza 22 reverse" picks the
 * reverse holo, not the default print).
 * e.g. { PSA 8 } + Karen's Umbreon 091 → "PSA 8 Karen's Umbreon 091";
 * { Near Mint } + Charizard 004 → "near mint Charizard 004";
 * { Reverse Holo } + Rayquaza 22 → "reverse holo Rayquaza 22".
 */
export function canonicalQueryLine(parsed: ParsedQuery, name: string, number: string | null): string {
  const parts: string[] = [];
  if (parsed.grade) {
    parts.push(`${parsed.grade.company}${parsed.grade.grade ? ` ${parsed.grade.grade}` : ""}`);
  }
  if (parsed.condition) parts.push(WEAR_LABEL[parsed.condition].toLowerCase());
  else if (parsed.rawCondition) parts.push("raw");
  if (parsed.finish) {
    parts.push(parsed.finish === "reverse" ? "reverse holo" : parsed.finish === "holo" ? "holo" : "non-holo");
  }
  parts.push(name);
  if (number) parts.push(number);
  return parts.join(" ");
}
