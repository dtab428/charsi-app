/**
 * Cert numbers: reading them off a slab label (OCR) and linking to the
 * grader's own verification page.
 *
 * Formats, from the graders' own labels and lookup guides:
 * - PSA: 8–10 digits.
 * - BGS (Beckett): 10 digits.
 * - CGC: 10 digits.
 * - TAG: 1 letter + 7 digits (e.g. P5445154) — TAG inscribes the number
 *   in the slab instead of a paper label.
 * - SGC: 7–10 digits.
 *
 * OCR misreads digits (O for 0, I for 1, S for 5), so extraction tries
 * the raw text first, then a confusion-fixed pass. The seller always
 * confirms or edits the result — a wrong cert is worse than none.
 */

/** The official verification page for a cert, or the grader's lookup form when no per-cert URL exists. */
export function certLookupUrl(company: string, cert: string): string | null {
  const clean = cert.trim().toUpperCase();
  if (!clean) return null;
  switch (company.trim().toUpperCase()) {
    case "PSA":
      return `https://www.psacard.com/cert/${clean}`;
    case "CGC":
      return `https://www.cgccards.com/certlookup/${clean}/`;
    case "TAG":
      return `https://my.taggrading.com/card/${clean}`;
    case "BGS":
      return "https://www.beckett.com/grading/card-lookup";
    case "SGC":
      return "https://gosgc.com/cert-code-lookup";
    default:
      return null;
  }
}

/** The cert-number shape a company issues, after trimming and uppercasing. Null when the value does not fit. */
export function asCertNumber(value: unknown, company: string): string | null {
  if (typeof value !== "string") return null;
  const clean = value.trim().toUpperCase().replace(/[\s-]/g, "");
  if (!clean) return null;
  const patterns: Record<string, RegExp> = {
    PSA: /^\d{8,10}$/,
    BGS: /^\d{10}$/,
    CGC: /^\d{10}$/,
    TAG: /^[A-Z]\d{7}$/,
    SGC: /^\d{7,10}$/,
  };
  const pattern = patterns[company.trim().toUpperCase()];
  if (!pattern) return null;
  return pattern.test(clean) ? clean : null;
}

/** A digit run with OCR's usual confusions undone (O→0, I/L→1, S→5, B→8), either case. */
function defuseDigits(text: string): string {
  return text.replace(/[OQo]/g, "0").replace(/[ILl|]/g, "1").replace(/[Ss]/g, "5").replace(/[Bb]/g, "8");
}

type Candidate = { cert: string; score: number };

function candidatesFrom(text: string, company: string): Candidate[] {
  const upper = company.trim().toUpperCase();
  const out: Candidate[] = [];
  const push = (cert: string, score: number) => {
    if (cert && !out.some((entry) => entry.cert === cert)) out.push({ cert, score });
  };
  // A candidate scores higher when it sits near a cert keyword ("cert",
  // "no.", "#", the company name) — the label's own number, not a year
  // or a population figure elsewhere on the label.
  const scoreAt = (source: string, index: number): number => {
    const window = source.slice(Math.max(0, index - 30), index).toUpperCase();
    let score = 0;
    if (/CERT/.test(window)) score += 2;
    if (/NO\.?|#/.test(window)) score += 2;
    if (upper && window.includes(upper)) score += 1;
    return score;
  };
  if (upper === "TAG") {
    const pattern = /[A-Z]\s?\d{7}/g;
    for (const match of text.toUpperCase().matchAll(pattern)) {
      push(match[0].replace(/\s/g, ""), 2 + scoreAt(text, match.index ?? 0));
    }
    // Fallback: an 8-digit run where the letter was misread as a digit.
    // The seller confirms it either way.
    for (const match of text.matchAll(/\d{8}/g)) {
      push(match[0], scoreAt(text, match.index ?? 0));
    }
    return out;
  }
  const lengths: Record<string, [number, number]> = {
    PSA: [8, 10],
    BGS: [10, 10],
    CGC: [10, 10],
    SGC: [7, 10],
  };
  const [min, max] = lengths[upper] ?? [8, 10];
  const digitRuns = (source: string): { run: string; index: number }[] => {
    const found: { run: string; index: number }[] = [];
    for (const match of source.matchAll(/\d+/g)) found.push({ run: match[0], index: match.index ?? 0 });
    return found;
  };
  // Join digit groups split by a single space ("1234 5678") — labels
  // break long numbers across the barcode line.
  const squashed = text.replace(/(\d)\s+(?=\d)/g, "$1");
  for (const source of [text, squashed, defuseDigits(text), defuseDigits(squashed)]) {
    for (const { run, index } of digitRuns(source)) {
      if (run.length < min || run.length > max) continue;
      // A run longer than the max is two numbers glued together, not a
      // cert — skip it instead of guessing a slice.
      push(run, scoreAt(source, index) + (run.length === min ? 1 : 0));
    }
  }
  return out;
}

/**
 * Read a cert number out of OCR text for one company. Returns null when
 * nothing fits that company's shape. Never throws.
 */
export function extractCertNumber(text: string, company: string): string | null {
  if (!text || !company) return null;
  const candidates = candidatesFrom(text, company);
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.cert ?? null;
}
