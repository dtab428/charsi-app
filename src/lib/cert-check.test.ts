import test from "node:test";
import assert from "node:assert/strict";
import {
  cardsMatch,
  certCheckSales,
  certStatusForSale,
  gradesAgree,
  normalizeGrade,
  parseCertPageCard,
  parseCertPageGrade,
  parseCertPageQualifier,
  verifyCertGrade,
} from "./cert-check";
import type { CanonicalSale } from "./sales-adapters";

function canonical(overrides: Partial<CanonicalSale> = {}): CanonicalSale {
  return {
    itemId: "fanatics:test:1",
    source: "fanatics",
    saleType: "AUCTION",
    hammerPriceCents: 100_000,
    buyerPremiumCents: 0,
    allInPriceCents: 100_000,
    isGraded: true,
    grader: "PSA",
    grade: "9",
    conditionRaw: null,
    certNumber: "12345678",
    certMissing: false,
    bidCount: 12,
    soldAt: "2026-12-20T12:00:00Z",
    sourceUrl: "https://fanaticscollect.com/item/1",
    listingTitleRaw: "Dragonite PSA 9",
    flags: [],
    tier: null,
    venue: null,
    paymentStatus: "Paid",
    paymentConfirmed: true,
    isEstimate: false,
    ...overrides,
  };
}

test("no cert means uncerted — never invented, never auto-verified", () => {
  assert.equal(certStatusForSale(canonical({ certNumber: null, certMissing: true })), "uncerted");
  assert.equal(certStatusForSale(canonical({ certNumber: "  " })), "uncerted");
  // A cert present but unchecked is unverified, not verified.
  assert.equal(certStatusForSale(canonical()), "unverified");
});

test("grade normalization: 9.0 is 9, 8.5 stays 8.5", () => {
  assert.equal(normalizeGrade("9.0"), "9");
  assert.equal(normalizeGrade("8.5"), "8.5");
  assert.equal(gradesAgree("9", "9.0"), true);
  assert.equal(gradesAgree("9", "8"), false);
  assert.equal(gradesAgree(null, "9"), false);
});

test("qualified grades never agree across the qualifier: 9 (OC) is not 9", () => {
  // Slice 4 rule: the qualifier is part of the grade. A PSA 9 (OC)
  // cert must not verify a plain PSA 9 sale, and a plain 9 cert must
  // not verify a 9 (OC) sale — each is a different series.
  assert.equal(gradesAgree("9 (OC)", "9"), false);
  assert.equal(gradesAgree("9", "9 (OC)"), false);
  assert.equal(gradesAgree("9 (OC)", "9 (OC)"), true);
  assert.equal(gradesAgree("9 (OC)", "9 (MC)"), false);
  assert.equal(gradesAgree("9 (OC)", "9.0 (OC)"), true);
  assert.equal(gradesAgree("9.5", "9.5"), true);
});

test("cert page qualifier parsing: JSON qualifier field, then a parenthetical by the grade", () => {
  assert.equal(parseCertPageQualifier('<html>{"grade": "9", "qualifier": "OC"}</html>', "PSA"), "OC");
  assert.equal(parseCertPageQualifier('<html>{"grade": "9 (OC)"}</html>', "PSA"), "OC");
  assert.equal(parseCertPageQualifier("<html><body>Grade 9 (MC) — Miscut</body></html>", "PSA"), "MC");
  assert.equal(parseCertPageQualifier("<html><body>Grade 9 OC</body></html>", "PSA"), "OC");
  assert.equal(parseCertPageQualifier('<html>{"grade": "9"}</html>', "PSA"), null);
  assert.equal(parseCertPageQualifier("<html><body>no grade here</body></html>", "PSA"), null);
});

test("cert page card parsing: JSON cardName first, then the page title; a generic title names no card", () => {
  assert.equal(
    parseCertPageCard('<html>{"grade": "9", "cardName": "2003 Pokemon EX Dragon #97 Rayquaza Holo"}</html>', "PSA"),
    "2003 Pokemon EX Dragon #97 Rayquaza Holo",
  );
  assert.equal(
    parseCertPageCard("<html><head><title>2003 Pokemon EX Dragon #97 Rayquaza-Holo | PSA</title></head></html>", "PSA"),
    "2003 Pokemon EX Dragon #97 Rayquaza-Holo",
  );
  assert.equal(
    parseCertPageCard("<html><head><title>2003 Pokemon EX Dragon #97 Rayquaza Holo PSA 9</title></head></html>", "PSA"),
    "2003 Pokemon EX Dragon #97 Rayquaza Holo",
  );
  // A bare "Cert Verification" title names no card — never a match
  // candidate, never a mismatch.
  assert.equal(parseCertPageCard("<html><head><title>Cert Verification | PSA</title></head></html>", "PSA"), null);
  assert.equal(parseCertPageCard("<html><body>no title here</body></html>", "PSA"), null);
  assert.equal(parseCertPageCard("", "PSA"), null);
});

test("cardsMatch: the cert must belong to the card in the title, not just the grade", () => {
  const rayquaza = "2003 Pokemon EX Dragon Rayquaza #97 Holo PSA 9";
  assert.equal(cardsMatch(rayquaza, "2003 Pokemon EX Dragon #97 Rayquaza Holo"), true);
  // Same name, different print wording on the cert page — the series
  // match already settled the print; the name is what matters here.
  assert.equal(cardsMatch(rayquaza, "Rayquaza ex"), true);
  assert.equal(cardsMatch(rayquaza, "2003 Pokemon EX Dragon #97 Rayquaza-Holo"), true);
  // Wrong card at the same grade: a different name, or a different
  // card number, is a positive mismatch.
  assert.equal(cardsMatch(rayquaza, "Charizard ex"), false);
  assert.equal(cardsMatch(rayquaza, "2003 Pokemon EX Dragon #100 Charizard Holo"), false);
  assert.equal(cardsMatch(rayquaza, "2003 Pokemon EX Dragon #100 Rayquaza Holo"), false);
  // Leading zeros on the number are the same number.
  assert.equal(cardsMatch("Karen's Umbreon #091 PSA 8", "Karen's Umbreon #91"), true);
  // Nothing to judge against is null, never a verdict.
  assert.equal(cardsMatch(rayquaza, null), null);
  assert.equal(cardsMatch(null, "Rayquaza"), null);
  assert.equal(cardsMatch(rayquaza, ""), null);
});

test("cert page grade parsing: JSON grade field first, then a visible Grade label", () => {
  assert.equal(parseCertPageGrade('<html>{"grade": "9", "cert": "12345678"}</html>', "PSA"), "9");
  assert.equal(parseCertPageGrade("<html><body>Grade: 8.5 — Gem Mint</body></html>", "PSA"), "8.5");
  assert.equal(parseCertPageGrade("<html><body>no grade here</body></html>", "PSA"), null);
  assert.equal(parseCertPageGrade("", "PSA"), null);
});

test("verify: a positive grade match verifies, a positive different grade mismatches, anything else is unverified", async () => {
  const page = (html: string) => async () => ({ ok: true, status: 200, text: async () => html });
  assert.equal(
    await verifyCertGrade("PSA", "12345678", "9", { fetchPage: page('<html>{"grade": "9"}</html>'), delayMs: 0 }),
    "verified",
  );
  assert.equal(
    await verifyCertGrade("PSA", "12345678", "9", { fetchPage: page('<html>{"grade": "8"}</html>'), delayMs: 0 }),
    "mismatch",
  );
  assert.equal(
    await verifyCertGrade("PSA", "12345678", "9", { fetchPage: page("<html>wall</html>"), delayMs: 0 }),
    "unverified",
  );
  const down = async () => ({ ok: false, status: 429, text: async () => "" });
  assert.equal(await verifyCertGrade("PSA", "12345678", "9", { fetchPage: down, delayMs: 0 }), "unverified");
  // No cert, no grader, no expected grade: never a verdict.
  assert.equal(await verifyCertGrade("PSA", null, "9", { delayMs: 0 }), "uncerted");
  assert.equal(await verifyCertGrade("BGS", "1234567890", "9", { fetchPage: page("<html></html>"), delayMs: 0 }), "unverified");
});

test("verify with card-match: a wrong-card cert at the same grade is a mismatch, not a pass", async () => {
  const page = (html: string) => async () => ({ ok: true, status: 200, text: async () => html });
  const title = "2003 Pokemon EX Dragon Rayquaza #97 Holo PSA 9";
  // Right card, right grade: verified.
  assert.equal(
    await verifyCertGrade("PSA", "12345678", "9", {
      fetchPage: page('<html>{"grade": "9", "cardName": "2003 Pokemon EX Dragon #97 Rayquaza Holo"}</html>'),
      delayMs: 0,
    }, title),
    "verified",
  );
  // Wrong card, same grade, different number: thrown out.
  assert.equal(
    await verifyCertGrade("PSA", "12345678", "9", {
      fetchPage: page('<html>{"grade": "9", "cardName": "2003 Pokemon EX Dragon #100 Charizard Holo"}</html>'),
      delayMs: 0,
    }, title),
    "mismatch",
  );
  // Wrong card, same grade, no number on either side: the name alone mismatches.
  assert.equal(
    await verifyCertGrade("PSA", "12345678", "9", {
      fetchPage: page('<html>{"grade": "9", "cardName": "Charizard ex"}</html>'),
      delayMs: 0,
    }, "Rayquaza ex PSA 9"),
    "mismatch",
  );
  // The page names no card: nothing to match against, so the grade
  // alone verifies — the check only adds a mismatch on positive
  // evidence, it never withdraws a grade pass on missing evidence.
  assert.equal(
    await verifyCertGrade("PSA", "12345678", "9", {
      fetchPage: page('<html>{"grade": "9"}</html>'),
      delayMs: 0,
    }, title),
    "verified",
  );
  // Without a title passed at all, the old grade-only behavior holds.
  assert.equal(
    await verifyCertGrade("PSA", "12345678", "9", {
      fetchPage: page('<html>{"grade": "9", "cardName": "Charizard ex"}</html>'),
      delayMs: 0,
    }),
    "verified",
  );
});

test("verify with qualifiers: a 9 (OC) cert never verifies a plain 9 sale, and vice versa", async () => {
  const page = (html: string) => async () => ({ ok: true, status: 200, text: async () => html });
  const qualified = '<html>{"grade": "9", "qualifier": "OC"}</html>';
  assert.equal(
    await verifyCertGrade("PSA", "12345678", "9", { fetchPage: page(qualified), delayMs: 0 }),
    "mismatch",
  );
  assert.equal(
    await verifyCertGrade("PSA", "12345678", "9 (OC)", { fetchPage: page(qualified), delayMs: 0 }),
    "verified",
  );
  // A qualifier carried inside the grade string itself reads the same way.
  assert.equal(
    await verifyCertGrade("PSA", "12345678", "9 (OC)", {
      fetchPage: page('<html>{"grade": "9 (OC)"}</html>'),
      delayMs: 0,
    }),
    "verified",
  );
  assert.equal(
    await verifyCertGrade("PSA", "12345678", "9", {
      fetchPage: page('<html>{"grade": "9 (OC)"}</html>'),
      delayMs: 0,
    }),
    "mismatch",
  );
});

test("certCheckSales: mismatch is thrown out, a pass earns verified, the rest store unverified", async () => {
  const fetchPage = async (url: string) => {
    const html = url.includes("11111111") ? '<html>{"grade": "9"}</html>' : '<html>{"grade": "8"}</html>';
    return { ok: true, status: 200, text: async () => html };
  };
  const result = await certCheckSales(
    [
      canonical({ itemId: "fanatics:pass", certNumber: "11111111" }),
      canonical({ itemId: "fanatics:fail", certNumber: "22222222" }),
      canonical({ itemId: "fanatics:uncerted", certNumber: null, certMissing: true }),
    ],
    { fetchPage, delayMs: 0 },
  );
  assert.equal(result.dropped, 1);
  assert.equal(result.verified, 1);
  assert.equal(result.uncerted, 1);
  assert.equal(result.unverified, 0);
  assert.deepEqual(result.kept.map((sale) => sale.itemId), ["fanatics:pass", "fanatics:uncerted"]);
  assert.equal(result.kept[0]?.verified, true);
  assert.equal(result.kept[1]?.verified, undefined);
});

test("certCheckSales caps page fetches per run — the rest stay unverified, never auto-verified", async () => {
  let calls = 0;
  const fetchPage = async () => {
    calls += 1;
    return { ok: true, status: 200, text: async () => '<html>{"grade": "9"}</html>' };
  };
  const sales = Array.from({ length: 8 }, (_, i) => canonical({ itemId: `fanatics:${i}`, certNumber: `1000000${i}` }));
  const result = await certCheckSales(sales, { fetchPage, delayMs: 0 });
  // MAX_CERT_CHECKS_PER_RUN is 5: five checked (all verified), three left unverified.
  assert.equal(calls, 5);
  assert.equal(result.verified, 5);
  assert.equal(result.unverified, 3);
  assert.equal(result.dropped, 0);
  assert.equal(result.kept.length, 8);
});

test("certCheckSales: a wrong-card cert is dropped with the grade mismatches — checked against each sale's own title", async () => {
  const fetchPage = async (url: string) => {
    const html = url.includes("11111111")
      ? '<html>{"grade": "9", "cardName": "2003 Pokemon EX Dragon #97 Rayquaza Holo"}</html>'
      : '<html>{"grade": "9", "cardName": "2003 Pokemon EX Dragon #100 Charizard Holo"}</html>';
    return { ok: true, status: 200, text: async () => html };
  };
  const title = "2003 Pokemon EX Dragon Rayquaza #97 Holo PSA 9";
  const result = await certCheckSales(
    [
      canonical({ itemId: "fanatics:right-card", certNumber: "11111111", listingTitleRaw: title }),
      canonical({ itemId: "fanatics:wrong-card", certNumber: "22222222", listingTitleRaw: title }),
    ],
    { fetchPage, delayMs: 0 },
  );
  // Same grade on both cert pages — only the card-match drops the second.
  assert.equal(result.dropped, 1);
  assert.equal(result.verified, 1);
  assert.deepEqual(result.kept.map((sale) => sale.itemId), ["fanatics:right-card"]);
  assert.equal(result.kept[0]?.verified, true);
});
