/**
 * Grade scopes (slice 18C): the pure grade-scope helpers, split out of
 * price-history so client components can use them without pulling the
 * server-only database module into the browser bundle — importing
 * price-history from a client component breaks the build (pg's
 * `util/types` has no browser build).
 *
 * A grade scope is 'raw', or '<COMPANY>-<grade>' (e.g. 'PSA-8'). It is
 * a column, not part of the print key.
 *
 * Qualified grades (Dec 25, slice 4) — THE RULE: a qualifier stays
 * attached to the grade scope. "PSA 9 (OC)" is a different series
 * from "PSA 9": a qualified sale never counts toward the unqualified
 * grade's median, and vice versa. The comp engine already matches
 * scopes exactly (and the database reads filter grade_scope by
 * equality), so the only job here is never to drop the qualifier
 * when building the scope — and never to let two spellings of the
 * same qualified grade ("9 (OC)", "9(OC)", "9 OC") build two
 * scopes. Known PSA qualifier codes are OC off-center, MC miscut,
 * ST stain, PD print defect, OF out of focus, MK marks. Any other
 * parenthetical after the number is kept verbatim as the qualifier
 * rather than dropped, so an unknown qualifier still scopes
 * separately instead of silently joining the unqualified series.
 */

/** A graded query's company + grade, or null for an ungraded (raw) query. Structurally the same as SoldGrade in soldcomps.ts. */
export type GradeInput = { company: string; grade: string } | null;

/** The PSA qualifier codes — the known set; anything else in parentheses after the number is kept verbatim, not dropped. */
export const QUALIFIER_CODES = ["OC", "MC", "ST", "PD", "OF", "MK"] as const;

/**
 * Pure: split a grade into its number and qualifier — "9 (OC)" into
 * { grade: "9", qualifier: "OC" }, "9(OC)" and "9 OC" into the same,
 * "9" into { grade: "9", qualifier: null }. "9.0" normalizes to "9".
 * Text that is not a number plus an optional qualifier comes back
 * verbatim as the grade with no qualifier, so it still scopes
 * separately instead of collapsing onto the unqualified grade.
 */
export function parseQualifiedGrade(grade: string): { grade: string; qualifier: string | null } {
  const text = grade.trim();
  // A parenthetical after the number is always a qualifier marker
  // ("9 (OC)", "9 (XX)"); a bare trailing code only counts when it
  // is a known qualifier ("9 OC") — a bare "GEM" or "NM" is a
  // condition word, not a qualifier, and must not be split off.
  const match = /^(\d+(?:\.\d+)?)\s*(?:\(\s*([A-Za-z]{2,3})\s*\)|(OC|MC|ST|PD|OF|MK))?\s*$/.exec(text);
  if (!match?.[1]) return { grade: text, qualifier: null };
  const parsed = Number.parseFloat(match[1]);
  const number = Number.isFinite(parsed) ? String(parsed) : match[1];
  const qualifier = (match[2] ?? match[3] ?? "").toUpperCase() || null;
  return { grade: number, qualifier };
}

/**
 * Pure: the grade scope for a grade — 'raw' for an ungraded query,
 * '<COMPANY>-<grade>' otherwise ('PSA-8', 'BGS-9.5'), with a
 * qualifier kept attached ('PSA-9 (OC)'). A graded entry missing
 * its company or grade is raw: its query carries no grade terms, so
 * its series must not claim a grade either.
 */
export function gradeScope(grade: GradeInput): string {
  if (!grade) return "raw";
  const company = grade.company.trim().toUpperCase();
  const { grade: gradeText, qualifier } = parseQualifiedGrade(grade.grade);
  if (!company || !gradeText) return "raw";
  return qualifier ? `${company}-${gradeText} (${qualifier})` : `${company}-${gradeText}`;
}

/** Pure: the chart-selector label for a scope — 'raw' -> 'Raw', 'PSA-8' -> 'PSA 8', 'sealed' -> 'Sealed'. */
export function gradeScopeLabel(scope: string): string {
  if (scope === "raw") return "Raw";
  // Sealed products are not a raw card and never grade — their own
  // scope reads "Sealed" wherever a series label appears (sales list
  // headings, price history). Without this the no-dash branch below
  // would return the lowercase scope as-is.
  if (scope === "sealed") return "Sealed";
  const dash = scope.indexOf("-");
  if (dash <= 0) return scope;
  return `${scope.slice(0, dash)} ${scope.slice(dash + 1)}`;
}

/**
 * Pure: scope order for the chart selector — Raw first, then by company,
 * then by grade numerically ('PSA 8' before 'PSA 9', 'BGS 9.5' after
 * 'BGS 9'). Unknown shapes sort last, stably.
 */
export function sortGradeScopes(scopes: string[]): string[] {
  const rank = (scope: string): [number, string, number] => {
    if (scope === "raw") return [0, "", 0];
    const dash = scope.indexOf("-");
    if (dash <= 0) return [2, scope, 0];
    const grade = Number.parseFloat(scope.slice(dash + 1));
    return [1, scope.slice(0, dash), Number.isFinite(grade) ? grade : Number.POSITIVE_INFINITY];
  };
  return [...scopes].sort((a, b) => {
    const [ra, ca, ga] = rank(a);
    const [rb, cb, gb] = rank(b);
    if (ra !== rb) return ra - rb;
    if (ca !== cb) return ca < cb ? -1 : 1;
    return ga - gb;
  });
}
