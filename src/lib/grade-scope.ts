/**
 * Grade scopes (slice 18C): the pure grade-scope helpers, split out of
 * price-history so client components can use them without pulling the
 * server-only database module into the browser bundle — importing
 * price-history from a client component breaks the build (pg's
 * `util/types` has no browser build).
 *
 * A grade scope is 'raw', or '<COMPANY>-<grade>' (e.g. 'PSA-8'). It is
 * a column, not part of the print key.
 */

/** A graded query's company + grade, or null for an ungraded (raw) query. Structurally the same as SoldGrade in soldcomps.ts. */
export type GradeInput = { company: string; grade: string } | null;

/**
 * Pure: the grade scope for a grade — 'raw' for an ungraded query,
 * '<COMPANY>-<grade>' otherwise ('PSA-8', 'BGS-9.5'). A graded entry
 * missing its company or grade is raw: its query carries no grade
 * terms, so its series must not claim a grade either.
 */
export function gradeScope(grade: GradeInput): string {
  if (!grade) return "raw";
  const company = grade.company.trim().toUpperCase();
  const gradeText = grade.grade.trim();
  if (!company || !gradeText) return "raw";
  return `${company}-${gradeText}`;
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
