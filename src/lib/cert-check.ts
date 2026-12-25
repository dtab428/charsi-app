import { certLookupUrl } from "./cert";
import { MAX_CERT_CHECKS_PER_RUN, SOURCE_TOLERANCE, sleep } from "./collector-rules";
import type { CanonicalSale } from "./sales-adapters";

/**
 * Cert check (slice 18B, spec §34.3) — verify the grade, don't trust
 * the title.
 *
 * Where a cert# is available, the grade is verified against the
 * grader's cert record. A sale whose slab/cert disagrees with its
 * title/grade is THROWN OUT, not corrected by hand. A sale with no
 * cert at all is flagged uncerted and never invents one (Goldin and
 * Heritage publish no certs — their rows are uncerted by nature).
 *
 * Sources available WITHOUT new keys: the grader's public cert page
 * (certLookupUrl — PSA / CGC / TAG pages need no key) and the CompsAPI
 * lookup where it carries cert data (it does not — its /v1/lookup is
 * card → spec id, no per-cert record — so the public page is the lane).
 * The PSA Cert API is NOT called and no key is set in Vercel: no key
 * is configured, and Dan copies one only for the live spike.
 *
 * Outcomes, and what each means for the row:
 * - "verified": the grader's record shows this cert at the expected
 *   grade. The row earns verified (officiated) status.
 * - "mismatch": the grader's record shows a DIFFERENT grade for this
 *   cert. The row is thrown out — never stored, never corrected.
 * - "unverified": the page could not be read or carried no grade
 *   (wall, JS page, unknown grader). The row is stored unverified —
 *   never auto-verified.
 * - "uncerted": no cert number. The row is stored, flagged by its
 *   certMissing field, and never invents one.
 *
 * The check is conservative on purpose: only a positive grade match
 * verifies, only a positive different grade mismatches. Anything
 * ambiguous is unverified. Checks run at most MAX_CERT_CHECKS_PER_RUN
 * per ingest run, spaced by the scrape delay, so a wall degrades to
 * unverified rows instead of a hammered grader page.
 */

export type CertCheckStatus = "verified" | "mismatch" | "unverified" | "uncerted";

/** Pure: does this sale even have a cert to check? */
export function certStatusForSale(sale: Pick<CanonicalSale, "certNumber" | "certMissing" | "isGraded">): CertCheckStatus {
  if (!sale.certNumber || !sale.certNumber.trim()) return "uncerted";
  return "unverified";
}

/**
 * Pure: the grade a grader's public cert page reports, or null when
 * the page carries no readable grade. Strongest signal first: a
 * `"grade": "9"` JSON field (Next.js data), then a visible "Grade 9"
 * label. The number is normalized ("9.0" reads as "9").
 */
export function parseCertPageGrade(html: string, company: string): string | null {
  if (!html) return null;
  const text = html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
  const json = /"grade"\s*:\s*"?(\d+(?:\.\d+)?)"?/i.exec(text);
  if (json?.[1]) return normalizeGrade(json[1]);
  const upper = company.trim().toUpperCase();
  if (upper === "PSA" || upper === "CGC" || upper === "BGS" || upper === "SGC" || upper === "TAG") {
    const labelled = /\bgrade\b[^0-9A-Za-z]{0,30}(\d+(?:\.\d+)?)/i.exec(text);
    if (labelled?.[1]) return normalizeGrade(labelled[1]);
  }
  return null;
}

/** Pure: "9.0" and "9" are the same grade; "8.5" stays "8.5". */
export function normalizeGrade(grade: string): string {
  const parsed = Number.parseFloat(grade.trim());
  if (!Number.isFinite(parsed)) return grade.trim();
  return String(parsed);
}

/** Pure: do the expected grade and the grader's grade agree? */
export function gradesAgree(expected: string | null, reported: string | null): boolean {
  if (expected == null || reported == null) return false;
  return normalizeGrade(expected) === normalizeGrade(reported);
}

export type CertFetch = (url: string) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;

/** The real fetcher: one GET of the grader's public cert page, 10s cap. A wall or failure answers ok:false, never throws. */
export async function fetchCertPage(url: string): Promise<{ ok: boolean; status: number; text: () => Promise<string> }> {
  try {
    const response = await fetch(url, {
      headers: { "user-agent": "Charsi/1.0 (cert verification)", accept: "text/html" },
      signal: AbortSignal.timeout(10_000),
    });
    return { ok: response.ok, status: response.status, text: () => response.text() };
  } catch {
    return { ok: false, status: 0, text: async () => "" };
  }
}

export type CertCheckDeps = {
  /** Override for tests — defaults to the live public cert page. */
  fetchPage?: CertFetch;
  /** Override for tests — defaults to the scrape delay. */
  delayMs?: number;
};

/**
 * Verify one cert against the grader's public record. Verified only
 * on a positive grade match; mismatch only on a positive different
 * grade; everything else (no page, no grade on the page, no per-cert
 * URL for this grader) is unverified, never a verdict.
 */
export async function verifyCertGrade(
  company: string | null,
  certNumber: string | null,
  expectedGrade: string | null,
  deps: CertCheckDeps = {},
): Promise<CertCheckStatus> {
  if (!certNumber || !certNumber.trim()) return "uncerted";
  if (!company || !expectedGrade) return "unverified";
  const url = certLookupUrl(company, certNumber);
  if (!url) return "unverified";
  const fetchPage = deps.fetchPage ?? fetchCertPage;
  const page = await fetchPage(url).catch(() => ({ ok: false, status: 0, text: async () => "" }));
  if (!page.ok) return "unverified";
  const html = await page.text().catch(() => "");
  const reported = parseCertPageGrade(html, company);
  if (reported == null) return "unverified";
  return gradesAgree(expectedGrade, reported) ? "verified" : "mismatch";
}

export type CertCheckedSales = {
  /** Sales that survive the check, with verified set where the check passed. */
  kept: CanonicalSale[];
  /** Sales thrown out on a grade mismatch — never stored, never corrected. */
  dropped: number;
  /** How many kept sales earned verified status. */
  verified: number;
  /** How many kept sales had no cert at all. */
  uncerted: number;
  /** How many kept sales carried a cert the check could not confirm. */
  unverified: number;
};

/**
 * Run the cert check over one ingest batch. Mismatches are dropped;
 * verified sales carry verified:true into the store; everything else
 * keeps verified:false. At most MAX_CERT_CHECKS_PER_RUN cert pages are
 * fetched per call, spaced by the scrape delay — a batch with more
 * certed sales than that leaves the rest unverified this run. A row
 * stored unverified is not re-checked on later runs (verified rows
 * are never re-fetched, and unverified rows are served as-is).
 */
export async function certCheckSales(sales: CanonicalSale[], deps: CertCheckDeps = {}): Promise<CertCheckedSales> {
  const kept: CanonicalSale[] = [];
  let dropped = 0;
  let verified = 0;
  let uncerted = 0;
  let unverified = 0;
  let checks = 0;
  const delayMs = deps.delayMs ?? SOURCE_TOLERANCE.goldin.delayMsBetweenCalls;
  for (const sale of sales) {
    const status = certStatusForSale(sale);
    if (status === "uncerted") {
      uncerted += 1;
      kept.push(sale);
      continue;
    }
    if (checks >= MAX_CERT_CHECKS_PER_RUN) {
      unverified += 1;
      kept.push(sale);
      continue;
    }
    checks += 1;
    if (checks > 1) await sleep(delayMs);
    const result = await verifyCertGrade(sale.grader, sale.certNumber, sale.grade, deps);
    if (result === "mismatch") {
      dropped += 1;
      continue;
    }
    if (result === "verified") {
      verified += 1;
      kept.push({ ...sale, verified: true });
      continue;
    }
    unverified += 1;
    kept.push(sale);
  }
  return { kept, dropped, verified, uncerted, unverified };
}
