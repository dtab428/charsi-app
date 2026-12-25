import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { getCatalog } from "./catalog";
import { enrichDiscordPlan, planDiscordImport, type DraftCandidate } from "./discord-import";
import type { TradePost } from "./reddit";

const catalog = getCatalog();

function post(text: string, pictures: string[] = []): TradePost {
  return {
    id: "120000000000000001",
    title: text.slice(0, 300),
    author: "Dan",
    permalink: "https://discord.com/channels/1169678288780804176/1584680973507891260/120000000000000001",
    created: 0,
    pictures,
    selftext: text.slice(0, 500),
  };
}

function card(candidate: DraftCandidate | undefined) {
  assert.ok(candidate, "expected a candidate");
  return candidate;
}

describe("planDiscordImport — every post shape (Dec 24)", () => {
  test("single card + price drafts at that price", () => {
    const plan = planDiscordImport(catalog, post("WTS Espeon Gold Star $50"));
    assert.equal(plan.candidates.length, 1);
    const [candidate] = plan.candidates.map(card);
    assert.equal(candidate.kind, "card");
    assert.equal(candidate.cardId, "pop5-16");
    assert.equal(candidate.priceCents, 5000);
  });

  test("single card, no price, OBO wording becomes a Best Offer draft — never a skip", () => {
    const plan = planDiscordImport(catalog, post("Espeon Gold Star OBO"));
    assert.equal(plan.candidates.length, 1);
    const [candidate] = plan.candidates.map(card);
    assert.equal(candidate.kind, "card");
    assert.equal(candidate.cardId, "pop5-16");
    assert.equal(candidate.priceCents, null);
    assert.match(candidate.note, /Best Offer/);
  });

  test("single card, no price, no wording at all still drafts Best Offer", () => {
    const plan = planDiscordImport(catalog, post("Espeon Gold Star"));
    assert.equal(plan.candidates.length, 1);
    assert.equal(plan.candidates[0]?.priceCents, null);
    assert.equal(plan.candidates[0]?.cardId, "pop5-16");
  });

  test("bare name fuzzy-matches: Karen's Umbreon with no set or number", () => {
    const plan = planDiscordImport(catalog, post("Karen's Umbreon $2000"));
    assert.equal(plan.candidates.length, 1);
    const [candidate] = plan.candidates.map(card);
    assert.equal(candidate.kind, "card");
    assert.equal(candidate.cardId, "ja-VS1-091");
    assert.equal(candidate.priceCents, 200000);
  });

  test("community nickname matches: Moonbreon $300 is the Umbreon VMAX (Dec 25)", () => {
    const plan = planDiscordImport(catalog, post("Moonbreon $300"));
    assert.equal(plan.candidates.length, 1);
    const [candidate] = plan.candidates.map(card);
    assert.equal(candidate.kind, "card");
    assert.equal(candidate.cardId, "swsh7-215");
    assert.equal(candidate.priceCents, 30000);
  });

  test("community nickname plus slab: Bubble Mew PSA 9 is the Paldean Fates Mew ex (Dec 25)", () => {
    const plan = planDiscordImport(catalog, post("Bubble Mew PSA 9 $500"));
    assert.equal(plan.candidates.length, 1);
    const [candidate] = plan.candidates.map(card);
    assert.equal(candidate.kind, "card");
    assert.equal(candidate.cardId, "sv4pt5-232");
    assert.equal(candidate.priceCents, 50000);
    assert.equal(candidate.itemKind, "graded");
    assert.equal(candidate.company, "PSA");
    assert.equal(candidate.grade, "9");
  });

  test("condition words are qualifiers, not part of the name: near mint Karen's Umbreon $2000 (Dec 25)", () => {
    const plan = planDiscordImport(catalog, post("near mint Karen's Umbreon $2000"));
    assert.equal(plan.candidates.length, 1);
    const [candidate] = plan.candidates.map(card);
    assert.equal(candidate.kind, "card");
    assert.equal(candidate.cardId, "ja-VS1-091");
    assert.equal(candidate.priceCents, 200000);
  });

  test("slab reads off the text: PSA 8 becomes graded", () => {
    const plan = planDiscordImport(catalog, post("Karen's Umbreon PSA 8 $2000"));
    const [candidate] = plan.candidates.map(card);
    assert.equal(candidate.itemKind, "graded");
    assert.equal(candidate.company, "PSA");
    assert.equal(candidate.grade, "8");
  });

  test("multi-card multi-price across lines: one listing per card", () => {
    const plan = planDiscordImport(catalog, post("Karen's Umbreon $120\nEspeon Gold Star $50"));
    assert.equal(plan.candidates.length, 2);
    assert.deepEqual(
      plan.candidates.map((candidate) => [candidate.cardId, candidate.priceCents]),
      [
        ["ja-VS1-091", 12000],
        ["pop5-16", 5000],
      ],
    );
  });

  test("multi-card multi-price on one line, no separator: prices split the line", () => {
    const plan = planDiscordImport(catalog, post("Karen's Umbreon $120 Espeon Gold Star $50"));
    assert.equal(plan.candidates.length, 2);
    assert.deepEqual(
      plan.candidates.map((candidate) => [candidate.cardId, candidate.priceCents]),
      [
        ["ja-VS1-091", 12000],
        ["pop5-16", 5000],
      ],
    );
  });

  test("multi-card multi-price, comma separated", () => {
    const plan = planDiscordImport(catalog, post("Karen's Umbreon $120, Espeon Gold Star $50"));
    assert.equal(plan.candidates.length, 2);
    assert.deepEqual(
      plan.candidates.map((candidate) => [candidate.cardId, candidate.priceCents]),
      [
        ["ja-VS1-091", 12000],
        ["pop5-16", 5000],
      ],
    );
  });

  test("post-level prices pair to unpriced cards in order", () => {
    const plan = planDiscordImport(catalog, post("Karen's Umbreon\nEspeon Gold Star\n$120\n$50"));
    assert.equal(plan.candidates.length, 2);
    assert.deepEqual(
      plan.candidates.map((candidate) => [candidate.cardId, candidate.priceCents]),
      [
        ["ja-VS1-091", 12000],
        ["pop5-16", 5000],
      ],
    );
  });

  test("many cards + one post-level price is a LOT, not sliced", () => {
    const plan = planDiscordImport(catalog, post("Karen's Umbreon, Espeon Gold Star, $170 for both"));
    assert.equal(plan.candidates.length, 1);
    const [candidate] = plan.candidates.map(card);
    assert.equal(candidate.kind, "lot");
    assert.equal(candidate.priceCents, 17000);
    assert.equal(candidate.lotItems?.length, 2);
    assert.deepEqual(
      (candidate.lotItems ?? []).map((item) => item.cardId),
      ["ja-VS1-091", "pop5-16"],
    );
    assert.equal(plan.hasLot, true);
  });

  test("lot words + one price is a lot even when the price sits on a card's line", () => {
    const plan = planDiscordImport(catalog, post("Lot: Karen's Umbreon, Espeon Gold Star $170"));
    assert.equal(plan.candidates.length, 1);
    assert.equal(plan.candidates[0]?.kind, "lot");
    assert.equal(plan.candidates[0]?.priceCents, 17000);
  });

  test("many cards + many prices is NOT a lot, even with the word lot in the title", () => {
    const plan = planDiscordImport(catalog, post("Lot sale: Karen's Umbreon $120, Espeon Gold Star $50"));
    assert.equal(plan.candidates.length, 2);
    assert.equal(plan.hasLot, false);
  });

  test("an unreadable name with a price becomes an unmatched draft, never a skip", () => {
    const plan = planDiscordImport(
      catalog,
      post("selling my zqxjkl card $50", ["https://cdn.discordapp.com/attachments/1/photo.jpg"]),
    );
    assert.equal(plan.candidates.length, 1);
    const [candidate] = plan.candidates.map(card);
    assert.equal(candidate.kind, "unmatched");
    assert.equal(candidate.cardId, null);
    assert.equal(candidate.priceCents, 5000);
    assert.equal(candidate.needsVision, true);
    assert.deepEqual(candidate.photos, ["https://cdn.discordapp.com/attachments/1/photo.jpg"]);
  });

  test("a bare name that could be many printings is ambiguous, with alternatives for the seller", () => {
    const plan = planDiscordImport(catalog, post("Pikachu $25"));
    assert.equal(plan.candidates.length, 1);
    const [candidate] = plan.candidates.map(card);
    assert.equal(candidate.kind, "unmatched");
    assert.ok(candidate.alternatives.length > 0, "expected alternatives for the seller to pick from");
  });

  test("photo-only post becomes one unmatched draft holding the photo", () => {
    const plan = planDiscordImport(catalog, post("", ["https://cdn.discordapp.com/attachments/1/photo.jpg"]));
    assert.equal(plan.candidates.length, 1);
    assert.equal(plan.candidates[0]?.kind, "unmatched");
    assert.equal(plan.candidates[0]?.needsVision, true);
  });

  test("plain chatter with no card, no price, no photo is not a sale — no candidates", () => {
    const plan = planDiscordImport(catalog, post("good morning everyone, how is the market today"));
    assert.equal(plan.candidates.length, 0);
  });

  test("separate photos map to cards in order", () => {
    const plan = planDiscordImport(
      catalog,
      post("Karen's Umbreon $120\nEspeon Gold Star $50", [
        "https://cdn.discordapp.com/attachments/1/a.jpg",
        "https://cdn.discordapp.com/attachments/1/b.jpg",
      ]),
    );
    assert.deepEqual(plan.candidates[0]?.photos, ["https://cdn.discordapp.com/attachments/1/a.jpg"]);
    assert.deepEqual(plan.candidates[1]?.photos, ["https://cdn.discordapp.com/attachments/1/b.jpg"]);
  });

  test("one shared photo goes to every candidate and flags the slicer", () => {
    const plan = planDiscordImport(
      catalog,
      post("Karen's Umbreon $120\nEspeon Gold Star $50", ["https://cdn.discordapp.com/attachments/1/both.jpg"]),
    );
    assert.equal(plan.needsEnrichment, true);
    assert.deepEqual(plan.candidates[0]?.photos, ["https://cdn.discordapp.com/attachments/1/both.jpg"]);
    assert.deepEqual(plan.candidates[1]?.photos, ["https://cdn.discordapp.com/attachments/1/both.jpg"]);
  });
});

describe("enrichDiscordPlan — OCR → vision → slicer", () => {
  const photo = "https://cdn.discordapp.com/attachments/1/photo.jpg";
  const fetchImpl = (async () => {
    const bytes = Buffer.from("fake-image-bytes");
    return new Response(bytes, { headers: { "content-type": "image/jpeg" } });
  }) as unknown as typeof fetch;

  test("vision fills an unmatched candidate from the photo", async () => {
    const plan = planDiscordImport(catalog, post("selling my card $50", [photo]));
    assert.equal(plan.candidates[0]?.kind, "unmatched");
    const enriched = await enrichDiscordPlan(catalog, plan, post("selling my card $50", [photo]), {
      fetchImpl,
      ocrImpl: async () => "",
      visionImpl: async () => ({
        ok: true as const,
        cards: [
          {
            name: "Espeon",
            setName: "POP Series 5",
            number: "16",
            graded: false,
            company: null,
            grade: null,
            certNumber: null,
            confidence: 0.9,
            box: null,
          },
        ],
      }),
    });
    assert.equal(enriched.candidates[0]?.kind, "card");
    assert.equal(enriched.candidates[0]?.cardId, "pop5-16");
    assert.equal(enriched.candidates[0]?.priceCents, 5000);
  });

  test("OCR fills an unmatched candidate when vision is unavailable", async () => {
    const plan = planDiscordImport(catalog, post("selling my card $50", [photo]));
    const enriched = await enrichDiscordPlan(catalog, plan, post("selling my card $50", [photo]), {
      fetchImpl,
      ocrImpl: async () => "Espeon Gold Star",
      visionImpl: async () => ({ ok: false as const, reason: "missing-key" as const }),
    });
    assert.equal(enriched.candidates[0]?.kind, "card");
    assert.equal(enriched.candidates[0]?.cardId, "pop5-16");
  });

  test("a failed enrichment leaves the plan exactly as parsed", async () => {
    const plan = planDiscordImport(catalog, post("selling my card $50", [photo]));
    const enriched = await enrichDiscordPlan(catalog, plan, post("selling my card $50", [photo]), {
      fetchImpl: (async () => {
        throw new Error("network down");
      }) as unknown as typeof fetch,
      ocrImpl: async () => {
        throw new Error("no worker");
      },
      visionImpl: async () => {
        throw new Error("no key");
      },
    });
    assert.equal(enriched.candidates[0]?.kind, "unmatched");
    assert.equal(enriched.candidates[0]?.needsVision, true);
  });

  test("slicer annotates shared-photo candidates with where each card sits", async () => {
    const shared = post("Karen's Umbreon $120\nEspeon Gold Star $50", [photo]);
    const plan = planDiscordImport(catalog, shared);
    assert.equal(plan.candidates.length, 2);
    const enriched = await enrichDiscordPlan(catalog, plan, shared, {
      fetchImpl,
      ocrImpl: async () => "",
      visionImpl: async () => ({ ok: true as const, cards: [] }),
      sliceImpl: async () => ({
        ok: true as const,
        slices: [
          {
            box: { xMin: 50, yMin: 50, xMax: 450, yMax: 450 },
            description: "Karen's Umbreon VS 91",
            card: null,
            confidence: 0.9,
          },
          {
            box: { xMin: 550, yMin: 50, xMax: 950, yMax: 450 },
            description: "Espeon POP Series 5 16",
            card: null,
            confidence: 0.9,
          },
        ],
      }),
    });
    assert.match(enriched.candidates[0]?.note ?? "", /top-left/);
    assert.match(enriched.candidates[1]?.note ?? "", /top-right/);
  });
});
