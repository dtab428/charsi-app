import { certLookupUrl } from "./cert";
import { MAX_CERT_CHECKS_PER_RUN, SOURCE_TOLERANCE, sleep } from "./collector-rules";
import { parseQualifiedGrade } from "./grade-scope";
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
 * Slice 4 (Dec 25) tightens the check two ways:
 * - CARD-MATCH: the cert must belong to the CARD in the title as
 *   well as the grade. A wrong-card cert at the same grade is a
 *   mismatch and the sale is thrown out — the old grade-only check
 *   would have passed it. The card is read off the grader's cert
 *   page (a cardName JSON field, else the page title); when the page
 *   names no card, there is nothing to match against, so the grade
 *   alone verifies — the check only ever adds a mismatch on positive
 *   evidence, it never withdraws a grade pass on missing evidence.
 *   (BGS/SGC have no per-cert page, so their rows stay unverified
 *   on the card leg the same way they already did on the grade leg.)
 * - QUALIFIED GRADES: the qualifier is part of the grade. "9 (OC)"
 *   never agrees with "9", and "9" never agrees with "9 (OC)" — a
 *   qualified slab is a different series (see grade-scope.ts).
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
 *   grade, for the expected card (when the page names one). The row
 *   earns verified (officiated) status.
 * - "mismatch": the grader's record shows a DIFFERENT grade for this
 *   cert, or a different card. The row is thrown out — never stored,
 *   never corrected.
 * - "unverified": the page could not be read or carried no grade
 *   (wall, JS page, unknown grader). The row is stored unverified —
 *   never auto-verified.
 * - "uncerted": no cert number. The row is stored, flagged by its
 *   certMissing field, and never invents one.
 *
 * The check is conservative on purpose: only a positive grade match
 * verifies, only a positive different grade (or card) mismatches.
 * Anything ambiguous is unverified. Checks run at most
 * MAX_CERT_CHECKS_PER_RUN per ingest run, spaced by the scrape
 * delay, so a wall degrades to unverified rows instead of a hammered
 * grader page.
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

/** Pure: do the expected grade and the grader's grade agree — number AND qualifier. "9 (OC)" never agrees with "9", and "9" never agrees with "9 (OC)": a qualified slab is a different series. */
export function gradesAgree(expected: string | null, reported: string | null): boolean {
  if (expected == null || reported == null) return false;
  const want = parseQualifiedGrade(expected);
  const got = parseQualifiedGrade(reported);
  return want.grade === got.grade && want.qualifier === got.qualifier;
}

/**
 * Pure: the qualifier a grader's public cert page reports ("OC" on a
 * PSA 9 (OC)), or null when the page carries none. Strongest signal
 * first: a `"qualifier": "OC"` JSON field, then a parenthetical right
 * after the grade ("Grade 9 (OC)", or a `"grade": "9 (OC)"` JSON
 * field), then a bare qualifier word right after the grade. The
 * parenthetical must sit next to the grade — an "OC" elsewhere on
 * the page (a population table, another card) is not this slab's.
 */
export function parseCertPageQualifier(html: string, company: string): string | null {
  if (!html) return null;
  const text = html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
  const json = /"qualifier"\s*:\s*"([A-Za-z]{2,3})"/i.exec(text);
  if (json?.[1]) return json[1].toUpperCase();
  const paren = /\bgrade\b[^0-9A-Za-z]{0,30}\d+(?:\.\d+)?\s*\(\s*([A-Za-z]{2,3})\s*\)/i.exec(text);
  if (paren?.[1]) return paren[1].toUpperCase();
  const bare = /\bgrade\b[^0-9A-Za-z]{0,30}\d+(?:\.\d+)?\s+(OC|MC|ST|PD|OF|MK)\b/i.exec(text);
  if (bare?.[1]) return bare[1].toUpperCase();
  return null;
}

/**
 * Pure: the card a grader's public cert page names, or null when the
 * page carries no readable card name. Strongest signal first: a
 * `"cardName"` / `"card_name"` JSON field (Next.js data), then the
 * page <title> with the grader suffix and any trailing grade
 * stripped. A title-derived name must carry a digit (a year or card
 * number) — a bare "Cert Verification" title names no card and
 * answers null instead of poisoning the match. A page that names no
 * card gives null: the caller treats that as "cannot judge the
 * card", never as a mismatch.
 */
export function parseCertPageCard(html: string, company: string): string | null {
  if (!html) return null;
  const json = /"(?:cardName|card_name|itemName)"\s*:\s*"([^"]{2,120})"/i.exec(html);
  if (json?.[1]) return json[1].trim();
  const title = /<title[^>]*>([^<]{2,200})<\/title>/i.exec(html);
  if (title?.[1]) {
    let name = title[1].replace(/\s+/g, " ").trim();
    name = name.replace(/\s*[|\-–—]\s*(PSA|CGC|BGS|SGC|TAG)\b.*$/i, "");
    name = name.replace(/\s+(PSA|CGC|BGS|SGC|TAG)\s+\d+(?:\.\d+)?\s*(?:\([A-Za-z]{2,3}\))?\s*$/i, "");
    name = name.replace(/\s+Grade\s+\d+(?:\.\d+)?\s*$/i, "");
    if (name.length >= 3 && /\d/.test(name)) return name;
  }
  return null;
}

/**
 * Words that carry no card identity in a title or cert-page name —
 * the grader, the game, the grade words, and era/finish markers
 * ("ex", "holo", "gold star") shared by many cards. The card's own
 * name tokens are what must match; the print is already enforced by
 * the series the sale was ingested into.
 */
const CARD_MATCH_FILLER = new Set([
  "pokemon", "card", "tcg", "the", "a", "an",
  "psa", "cgc", "bgs", "sgc", "tag", "gem", "mint", "grade", "certified", "authentic", "trading",
  "holo", "reverse", "foil", "ex", "gx", "vmax", "vstar", "v", "lv", "x",
  "first", "edition", "shadowless", "unlimited", "promo", "secret", "rare",
  "gold", "star", "shining", "crystal", "delta", "dark", "light",
]);

function cardTokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter(Boolean)
    .filter((token) => !CARD_MATCH_FILLER.has(token));
}

/** Pure: the card number after a "#" in a title or cert-page name ("#97", "#091"), leading zeros ignored — or null when neither side carries one. */
function hashNumber(text: string): string | null {
  const match = /#\s*0*(\d{1,4})\b/.exec(text);
  return match?.[1] ? String(Number(match[1])) : null;
}

/**
 * Pure: does the card the grader's page names belong to the sale's
 * title? Null when either side is missing, or the reported name
 * carries no usable word tokens — the check cannot judge the card.
 * Otherwise true when at least half the reported name's word tokens
 * appear in the title, and any card number both sides carry agrees;
 * false is a positive wrong-card verdict — the cert is for a
 * different card, even at the same grade. A bare "Charizard" against
 * a "Rayquaza" title scores 0 and mismatches; a "Rayquaza ex" cert
 * against a "Rayquaza ex Deoxys #22" title matches on the name, and
 * the series match already settled the print.
 */
export function cardsMatch(expectedTitle: string | null, reportedCard: string | null): boolean | null {
  if (!expectedTitle?.trim() || !reportedCard?.trim()) return null;
  const titleTokens = new Set(cardTokens(expectedTitle));
  const words = cardTokens(reportedCard).filter((token) => !/^\d+$/.test(token));
  if (words.length === 0) return null;
  const hits = words.filter((token) => titleTokens.has(token)).length;
  if (hits / words.length < 0.5) return false;
  const expectedNumber = hashNumber(expectedTitle);
  const reportedNumber = hashNumber(reportedCard);
  if (expectedNumber != null && reportedNumber != null && expectedNumber !== reportedNumber) return false;
  return true;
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
 * on a positive grade match for the expected card; mismatch only on
 * a positive different grade, or a positive different card at the
 * same grade; everything else (no page, no grade on the page, no
 * per-cert URL for this grader) is unverified, never a verdict.
 * `expectedCard` is the sale's listing title: when given, the card
 * the grader's page names must belong to it (see cardsMatch). When
 * the page names no card, the grade alone verifies — the check only
 * ever adds a mismatch on positive evidence.
 */
export async function verifyCertGrade(
  company: string | null,
  certNumber: string | null,
  expectedGrade: string | null,
  deps: CertCheckDeps = {},
  expectedCard: string | null = null,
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
  const qualifier = parseCertPageQualifier(html, company);
  const reportedGrade = qualifier ? `${reported} (${qualifier})` : reported;
  if (!gradesAgree(expectedGrade, reportedGrade)) return "mismatch";
  if (expectedCard != null) {
    const cardVerdict = cardsMatch(expectedCard, parseCertPageCard(html, company));
    if (cardVerdict === false) return "mismatch";
  }
  return "verified";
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
 * are never re-fetched, and unverified rows are served as-is). Each
 * sale is checked against its own listing title as well as its grade
 * (card-match, slice 4): a cert for the wrong card at the right grade
 * is thrown out with the grade mismatches.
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
    const result = await verifyCertGrade(sale.grader, sale.certNumber, sale.grade, deps, sale.listingTitleRaw);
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
