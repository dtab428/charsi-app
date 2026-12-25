import test from "node:test";
import assert from "node:assert/strict";
import {
  certCheckSales,
  certStatusForSale,
  gradesAgree,
  normalizeGrade,
  parseCertPageGrade,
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
