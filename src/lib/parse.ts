import type { Wear } from "./wear";

const MODIFIER_PHRASES: [string, string][] = [
  ["non holofoil", "nonholo"],
  ["non holo", "nonholo"],
  ["nonholo", "nonholo"],
  ["non foil", "nonholo"],
  ["reverse holofoil", "reverse"],
  ["reverse holo", "reverse"],
  ["reverse foil", "reverse"],
  ["rev holo", "reverse"],
  ["first edition", "first"],
  ["1st edition", "first"],
  ["pre release", "prerelease"],
];

const COMPANY_NAMES: Record<string, string> = { psa: "PSA", bgs: "BGS", beckett: "BGS", cgc: "CGC", sgc: "SGC", tag: "TAG" };
const GRADED_WITH_NUMBER = /\b(psa|bgs|beckett|cgc|sgc|tag)\s*[-:]?\s*(10|[1-9](?:\.5)?)(?!\d)/i;
const GRADED_WORD_ONLY = /\b(psa|bgs|beckett|cgc|sgc)\b/i;

export type LineFinish = "normal" | "holo" | "reverse";
export type LineGrading = { company: string; grade: string | null };

export function pullGrading(raw: string): { text: string; grading: LineGrading | null } {
  const withGrade = GRADED_WITH_NUMBER.exec(raw);
  if (withGrade) {
    return {
      text: `${raw.slice(0, withGrade.index)} ${raw.slice(withGrade.index + withGrade[0].length)}`,
      grading: { company: COMPANY_NAMES[(withGrade[1] ?? "").toLowerCase()] ?? "PSA", grade: withGrade[2] ?? null },
    };
  }
  const word = GRADED_WORD_ONLY.exec(raw);
  if (word) {
    return {
      text: `${raw.slice(0, word.index)} ${raw.slice(word.index + word[0].length)}`,
      grading: { company: COMPANY_NAMES[(word[1] ?? "").toLowerCase()] ?? "PSA", grade: null },
    };
  }
  return { text: raw, grading: null };
}

function finishFrom(modifiers: string[]): { finish: LineFinish | null; stampRead: boolean } {
  if (modifiers.includes("reverse")) return { finish: "reverse", stampRead: false };
  if (modifiers.includes("nonholo")) return { finish: "normal", stampRead: false };
  if (modifiers.includes("holo")) return { finish: "holo", stampRead: false };
  if (modifiers.includes("stamp")) return { finish: "reverse", stampRead: true };
  return { finish: null, stampRead: false };
}

const FINISH_PHRASES: [string, string][] = [
  ["reverse holofoil", "reverse"],
  ["reverse holo", "reverse"],
  ["reverse foil", "reverse"],
  ["rev holo", "reverse"],
  ["non holofoil", "nonholo"],
  ["non holo", "nonholo"],
  ["nonholo", "nonholo"],
  ["non foil", "nonholo"],
];

const FINISH_WORDS: Record<string, string> = {
  reverse: "reverse",
  rev: "reverse",
  holo: "holo",
  holofoil: "holo",
  holographic: "holo",
  stamp: "stamp",
  stamped: "stamp",
};

/**
 * Pull a finish out of a normalized phrase ("deoxys rayquaza 22
 * reverse" → "deoxys rayquaza 22" + reverse). Same vocabulary as
 * pullModifiers, finish words only — edition words (first,
 * unlimited, staff, promo, shadowless, cosmos) stay in the name, so
 * the Desk autocomplete matches the base card and the finish travels
 * as a qualifier instead of diluting the match. Precedence mirrors
 * finishFrom: reverse beats non-holo beats holo beats stamp.
 */
export function pullFinish(phrase: string): { text: string; finish: LineFinish | null; stampRead: boolean } {
  const modifiers: string[] = [];
  let working = phrase;
  for (const [words, name] of FINISH_PHRASES) {
    if (working.includes(words)) {
      modifiers.push(name);
      working = working.replace(words, " ");
    }
  }
  const kept: string[] = [];
  for (const token of working.split(" ").filter(Boolean)) {
    const modifier = FINISH_WORDS[token];
    if (modifier) modifiers.push(modifier);
    else kept.push(token);
  }
  const asked = finishFrom([...new Set(modifiers)]);
  return { text: kept.join(" "), finish: asked.finish, stampRead: asked.stampRead };
}

const MODIFIER_WORDS: Record<string, string> = {
  stamp: "stamp",
  stamped: "stamp",
  cosmos: "cosmos",
  holo: "holo",
  holofoil: "holo",
  holographic: "holo",
  reverse: "reverse",
  rev: "reverse",
  shadowless: "shadowless",
  "1st": "first",
  first: "first",
  unlimited: "unlimited",
  staff: "staff",
  prerelease: "prerelease",
  promo: "promo",
};

const SKIP_LINES = new Set(["wants", "want", "looking for", "trade", "trades", "iso", "list", "for trade"]);

/** Condition phrases, longest first so "near mint" wins over "mint". Same vocabulary as eBay's condition needles. */
const CONDITION_PHRASES: [string, Wear][] = [
  ["near mint or better", "NM"],
  ["near mint", "NM"],
  ["lightly played", "LP"],
  ["moderately played", "MP"],
  ["heavily played", "HP"],
  ["very good", "MP"],
  ["excellent", "LP"],
  ["damaged", "DMG"],
  ["mint", "NM"],
  ["played", "MP"],
  ["good", "HP"],
  ["poor", "HP"],
];

/**
 * Pull a raw-card condition out of a normalized phrase ("near mint
 * charizard" → "charizard" + NM). The first phrase in longest-first
 * order wins when several are present; "raw"/"ungraded" becomes the
 * raw flag instead of a wear. No card or set name contains these
 * words, so stripping them never eats a name.
 */
export function pullCondition(phrase: string): { text: string; condition: Wear | null; rawCondition: boolean } {
  let text = ` ${phrase} `;
  let condition: Wear | null = null;
  for (const [words, wear] of CONDITION_PHRASES) {
    const needle = ` ${words} `;
    if (!text.includes(needle)) continue;
    if (!condition) condition = wear;
    text = text.replace(needle, " ");
  }
  let rawCondition = false;
  for (const word of ["raw", "ungraded"]) {
    const needle = ` ${word} `;
    if (!text.includes(needle)) continue;
    rawCondition = true;
    text = text.replace(needle, " ");
  }
  return { text: text.trim().replace(/\s+/g, " "), condition, rawCondition };
}

export type ParsedLine = {
  raw: string;
  quantity: number;
  modifiers: string[];
  number: string | null;
  tokens: string[];
  grading: LineGrading | null;
  finish: LineFinish | null;
  stampRead: boolean;
  /** Raw-card wear the line asked for ("near mint", "lightly played" …). Null when none. */
  condition: Wear | null;
  /** The line said "raw" (or "ungraded") — an ungraded card, not a slab. */
  rawCondition: boolean;
};

export function normalize(value: string): string {
  // Catalog names carry the ★ glyph for gold-star cards ("Espeon ★"),
  // and the glyph is the card's identity — stripping it collapsed
  // "Espeon ★ 16" into "espeon 16", which resolves to the Sandstorm
  // Espeon #16 instead of Gold Star Espeon, POP Series 5 #16 (Dec 25,
  // Dan on his phone: the pull overwrote his pick with the wrong #16).
  // Expand the glyphs to the words the catalog already indexes them
  // under (catalogSearchTokens does the same on the card side), so the
  // query and the index agree.
  return value
    .replace(/★/g, " gold star ")
    .replace(/☆/g, " star ")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

export function splitList(text: string): string[] {
  const parts: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    for (const piece of line.split(/[,;]+/)) {
      const cleaned = piece.replace(/^[\s>*•\-–]+/, "").replace(/^\d{1,2}[.)]\s+(?=\D)/, "").trim();
      if (cleaned) parts.push(cleaned);
    }
  }
  return parts;
}

/**
 * One card per line: split a pasted or restored list on its separators
 * (new lines, commas, semicolons) so each card is its own line. The
 * Desk's whole line model — gutter slots, the caret line, the pull's
 * slots — assumes one card per line, and a pasted "a, b, c" single line
 * otherwise renders as one long unwrapped string running off the
 * phone's edge. Item text is kept exactly (no bullet or number
 * stripping — that is splitList's job at pull time); only the
 * separators become new lines, so the pull resolves exactly the same
 * items either way.
 */
export function oneCardPerLine(text: string): string {
  return text
    .split(/[\n,;]+/)
    .map((piece) => piece.trim())
    .filter(Boolean)
    .join("\n");
}

function pullModifiers(phrase: string): { phrase: string; modifiers: string[] } {
  const modifiers: string[] = [];
  let working = phrase;
  for (const [words, name] of MODIFIER_PHRASES) {
    if (working.includes(words)) {
      modifiers.push(name);
      working = working.replace(words, " ");
    }
  }
  const kept: string[] = [];
  for (const token of working.split(" ").filter(Boolean)) {
    const modifier = MODIFIER_WORDS[token];
    if (modifier) modifiers.push(modifier);
    else kept.push(token);
  }
  return { phrase: kept.join(" "), modifiers: [...new Set(modifiers)] };
}

function pullQuantity(phrase: string): { phrase: string; quantity: number } {
  const leading = /^(\d{1,2})\s*x\b/.exec(phrase) ?? /^x\s*(\d{1,2})\b/.exec(phrase);
  if (!leading) return { phrase, quantity: 1 };
  const quantity = Number(leading[1]);
  return {
    phrase: phrase.slice(leading[0].length).trim(),
    quantity: Number.isFinite(quantity) && quantity > 0 ? quantity : 1,
  };
}

function pullExplicitNumber(phrase: string): { phrase: string; number: string | null } {
  const fraction = /\b(\d{1,3})\s*\/\s*\d{1,3}\b/.exec(phrase);
  if (fraction) {
    return {
      number: fraction[1],
      phrase: `${phrase.slice(0, fraction.index)} ${phrase.slice(fraction.index + fraction[0].length)}`.trim(),
    };
  }
  const hash = /#\s*([a-z]{0,5}\d{1,4})\b/.exec(phrase);
  if (hash) {
    return {
      number: hash[1],
      phrase: `${phrase.slice(0, hash.index)} ${phrase.slice(hash.index + hash[0].length)}`.trim(),
    };
  }
  return { phrase, number: null };
}

export function parseList(text: string): ParsedLine[] {
  const lines: ParsedLine[] = [];
  for (const raw of splitList(text)) {
    const graded = pullGrading(raw);
    let phrase = normalize(graded.text).replace(/\b\d{1,3}\s*hp\b/g, " ");
    // Condition words are qualifiers, not part of the name: "near mint
    // charizard" must resolve as Charizard with a Near Mint filter,
    // not as a card called "near mint charizard".
    const conditioned = pullCondition(phrase);
    phrase = conditioned.text;
    if (!phrase || SKIP_LINES.has(phrase)) continue;
    const quantity = pullQuantity(phrase);
    phrase = quantity.phrase;
    const numbered = pullExplicitNumber(phrase);
    phrase = numbered.phrase;
    const modified = pullModifiers(phrase);
    const tokens = modified.phrase.split(" ").filter(Boolean);
    let number = numbered.number;
    if (!number) {
      const last = tokens[tokens.length - 1];
      if (last && ((/^\d{1,3}$/.test(last) && Number(last) < 1990) || /^[a-z]{1,4}\d{3,4}$/.test(last))) {
        number = last;
      }
    }
    if (tokens.length === 0 && !number) continue;
    const asked = finishFrom(modified.modifiers);
    lines.push({
      raw,
      quantity: quantity.quantity,
      modifiers: modified.modifiers,
      number,
      tokens,
      grading: graded.grading,
      finish: asked.finish,
      stampRead: asked.stampRead,
      condition: conditioned.condition,
      rawCondition: conditioned.rawCondition,
    });
  }
  return lines;
}

export function numbersEqual(query: string, printed: string): boolean {
  const left = query.trim().toLowerCase();
  const right = printed.trim().toLowerCase();
  if (!left || !right) return false;
  if (left === right) return true;
  if (/^\d+$/.test(left) && /^\d+$/.test(right)) {
    return String(Number(left)) === String(Number(right));
  }
  return false;
}
