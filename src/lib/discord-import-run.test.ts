import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { getCatalog } from "./catalog";
import { enrichDiscordPlan, planDiscordImport } from "./discord-import";
import { importDiscordPost, type DiscordImportRunDeps } from "./discord-import-run";
import type { DiscordMessage } from "./discord-scrape";

const catalog = getCatalog();
const GUILD = "1169678288780804176";
const CHANNEL = "1584680973507891260";

function message(text: string, pictures: string[] = [], bot = false): DiscordMessage {
  return {
    id: "130000000000000001",
    content: text,
    author: { id: "987654321098765432", username: "seller", global_name: "Seller", bot },
    timestamp: "2026-12-25T04:00:00.000Z",
    attachments: pictures.map((url) => ({ id: "a1", url, content_type: "image/jpeg", width: 800, height: 600 })),
    embeds: [],
  };
}

function harness(overrides: Partial<DiscordImportRunDeps> = {}) {
  const created: Parameters<NonNullable<DiscordImportRunDeps["createListingFn"]>>[0][] = [];
  const recorded: Parameters<NonNullable<DiscordImportRunDeps["recordImportFn"]>>[0][] = [];
  const updates: { id: string; sellerId: string; patch: Parameters<NonNullable<DiscordImportRunDeps["updateListingFn"]>>[2] }[] = [];
  let counter = 0;
  const deps: DiscordImportRunDeps = {
    planFn: planDiscordImport,
    enrichFn: enrichDiscordPlan,
    isImportedFn: async () => false,
    recordImportFn: async (input) => {
      recorded.push(input);
      return true;
    },
    listCollectionFn: async () => [],
    createListingFn: async (input) => {
      created.push(input);
      counter += 1;
      return { id: `listing-${counter}` } as Awaited<ReturnType<DiscordImportRunDeps["createListingFn"]>>;
    },
    buildCompsSnapshotFn: async () => null,
    findExistingFn: async () => null,
    updateListingFn: async (id, sellerId, patch) => {
      updates.push({ id, sellerId, patch });
      return { id } as Awaited<ReturnType<DiscordImportRunDeps["updateListingFn"]>>;
    },
    ...overrides,
  };
  return { deps, created, recorded, updates };
}

describe("importDiscordPost — one shared runner for pull + gateway (Dec 24)", () => {
  test("single card + price drafts at that price, draft-first, source discord", async () => {
    const { deps, created, recorded } = harness();
    const result = await importDiscordPost({ catalog, message: message("WTS Espeon Gold Star $50"), guildId: GUILD, channelId: CHANNEL, origin: "https://charsi.example", source: "pull" }, deps);
    assert.equal(result.outcome, "drafted");
    assert.equal(result.drafted, 1);
    assert.equal(created.length, 1);
    assert.equal(created[0]?.cardId, "pop5-16");
    assert.equal(created[0]?.priceCents, 5000);
    assert.equal(created[0]?.status, "draft");
    assert.equal(created[0]?.source, "discord");
    assert.equal(recorded.length, 1);
    assert.equal(recorded[0]?.status, "draft");
    assert.equal(result.draftedListings.length, 1);
    assert.equal(result.draftedListings[0]?.cardId, "pop5-16");
  });

  test("no price, any wording drafts Best Offer — never a skip", async () => {
    const { deps, created } = harness();
    const result = await importDiscordPost({ catalog, message: message("Espeon Gold Star"), guildId: GUILD, channelId: CHANNEL, origin: "https://charsi.example", source: "gateway" }, deps);
    assert.equal(result.outcome, "drafted");
    assert.equal(result.drafted, 1);
    assert.equal(result.skippedNoPrice, 0);
    assert.equal(created[0]?.priceCents, null);
  });

  test("multi-card multi-price drafts one listing per card", async () => {
    const { deps, created } = harness();
    const result = await importDiscordPost(
      { catalog, message: message("Karen's Umbreon $120\nEspeon Gold Star $50"), guildId: GUILD, channelId: CHANNEL, origin: "https://charsi.example", source: "gateway" },
      deps,
    );
    assert.equal(result.drafted, 2);
    assert.deepEqual(
      created.map((entry) => [entry.cardId, entry.priceCents]),
      [
        ["ja-VS1-091", 12000],
        ["pop5-16", 5000],
      ],
    );
  });

  test("many cards + one price drafts ONE lot, not sliced", async () => {
    const { deps, created } = harness();
    const result = await importDiscordPost(
      { catalog, message: message("Karen's Umbreon, Espeon Gold Star, $170 for both"), guildId: GUILD, channelId: CHANNEL, origin: "https://charsi.example", source: "pull" },
      deps,
    );
    assert.equal(result.drafted, 1);
    assert.equal(created.length, 1);
    assert.equal(created[0]?.priceCents, 17000);
    assert.equal(created[0]?.lotItems?.length, 2);
    assert.deepEqual((created[0]?.lotItems ?? []).map((item) => item.cardId), ["ja-VS1-091", "pop5-16"]);
  });

  test("unreadable name drafts unmatched with a null card — no wishlist entry", async () => {
    const { deps, created } = harness();
    const result = await importDiscordPost(
      { catalog, message: message("selling my zqxjkl card $50", ["https://cdn.discordapp.com/attachments/1/photo.jpg"]), guildId: GUILD, channelId: CHANNEL, origin: "https://charsi.example", source: "gateway" },
      deps,
    );
    assert.equal(result.drafted, 1);
    assert.equal(created[0]?.cardId, null);
    assert.equal(created[0]?.priceCents, 5000);
    assert.equal(result.draftedListings.length, 0);
  });

  test("plain chatter is skipped, never drafted", async () => {
    const { deps, created, recorded } = harness();
    const result = await importDiscordPost({ catalog, message: message("anyone up for a game tonight?"), guildId: GUILD, channelId: CHANNEL, origin: "https://charsi.example", source: "gateway" }, deps);
    assert.equal(result.outcome, "skipped");
    assert.equal(result.skipped, 1);
    assert.equal(created.length, 0);
    assert.equal(recorded.length, 1);
    assert.equal(recorded[0]?.status, "skipped");
  });

  test("bot messages are ignored for drafting but recorded as skipped, so digests see them", async () => {
    const { deps, created, recorded } = harness();
    const result = await importDiscordPost(
      { catalog, message: message("Espeon Gold Star $50", [], true), guildId: GUILD, channelId: CHANNEL, origin: "https://charsi.example", source: "gateway" },
      deps,
    );
    assert.equal(result.outcome, "ignored-bot");
    assert.equal(result.drafted, 0);
    assert.equal(result.skipped, 0);
    assert.equal(created.length, 0);
    // Recorded, not dropped: server digests are built from
    // discord_imports, so the bot's half of a thread is digest
    // material — and a pop-count reply must never draft a listing.
    assert.equal(recorded.length, 1);
    assert.equal(recorded[0]?.status, "skipped");
    assert.equal(recorded[0]?.listingId, null);
    assert.equal(recorded[0]?.messageText, "Espeon Gold Star $50");
  });

  test("a message already in the seen set is not drafted twice", async () => {
    const { deps, created } = harness();
    const seen = new Set(["130000000000000001"]);
    const result = await importDiscordPost(
      { catalog, message: message("Espeon Gold Star $50"), guildId: GUILD, channelId: CHANNEL, origin: "https://charsi.example", source: "pull", seenIds: seen },
      deps,
    );
    assert.equal(result.outcome, "already-imported");
    assert.equal(created.length, 0);
  });

  test("a failed candidate is counted, its landed sibling still drafts", async () => {
    const { deps, created } = harness({
      createListingFn: async (input) => {
        if (input.cardId === "pop5-16") throw new Error("db down");
        created.push(input);
        return { id: "listing-1" } as Awaited<ReturnType<DiscordImportRunDeps["createListingFn"]>>;
      },
    });
    const result = await importDiscordPost(
      { catalog, message: message("Karen's Umbreon $120\nEspeon Gold Star $50"), guildId: GUILD, channelId: CHANNEL, origin: "https://charsi.example", source: "gateway" },
      deps,
    );
    assert.equal(result.drafted, 1);
    assert.equal(result.failed, 1);
    assert.equal(result.outcome, "drafted");
    assert.equal(created.length, 1);
    assert.equal(created[0]?.cardId, "ja-VS1-091");
  });

  test("collection pre-fill wins over the post text for grade and photos", async () => {
    const { deps, created } = harness({
      listCollectionFn: async () => [
        {
          id: "entry-1",
          cardId: "pop5-16",
          kind: "graded",
          company: "PSA",
          grade: "8",
          printing: "holo",
          wear: null,
          quantity: 1,
          addedAt: 0,
          certNumber: "12345678",
          slabPhotos: ["https://cdn.discordapp.com/slab.jpg"],
        },
      ],
    });
    const result = await importDiscordPost({ catalog, message: message("Espeon Gold Star PSA 8 $50"), guildId: GUILD, channelId: CHANNEL, origin: "https://charsi.example", source: "pull" }, deps);
    assert.equal(result.collectionMatched, 1);
    assert.equal(created[0]?.kind, "graded");
    assert.equal(created[0]?.company, "PSA");
    assert.equal(created[0]?.grade, "8");
    assert.equal(created[0]?.certNumber, "12345678");
    assert.equal(created[0]?.photos[0], "https://cdn.discordapp.com/slab.jpg");
  });

  test("a failed enrichment still drafts from the plain plan", async () => {
    const { deps, created } = harness({
      enrichFn: async () => {
        throw new Error("gemini down");
      },
    });
    const result = await importDiscordPost({ catalog, message: message("Espeon Gold Star $50"), guildId: GUILD, channelId: CHANNEL, origin: "https://charsi.example", source: "gateway" }, deps);
    assert.equal(result.drafted, 1);
    assert.equal(created[0]?.cardId, "pop5-16");
  });

  test("a failed candidate leaves a failed import row and surfaces its error (Dec 25: silent failures)", async () => {
    const { deps, created, recorded } = harness({
      createListingFn: async () => {
        throw new Error('null value in column "price_cents" of relation "listings" violates not-null constraint');
      },
    });
    const result = await importDiscordPost({ catalog, message: message("WTS Espeon Gold Star $50"), guildId: GUILD, channelId: CHANNEL, origin: "https://charsi.example", source: "pull" }, deps);
    assert.equal(result.outcome, "failed");
    assert.equal(result.drafted, 0);
    assert.equal(result.failed, 1);
    assert.equal(created.length, 0);
    // The failure is visible: a 'failed' row (no listing) and the
    // real error on the result — the pull's run row carries it.
    assert.equal(recorded.length, 1);
    assert.equal(recorded[0]?.status, "failed");
    assert.equal(recorded[0]?.listingId, null);
    assert.match(result.error ?? "", /price_cents/);
  });

  test("a draft whose import row fails to record still counts as drafted, not failed", async () => {
    const { deps, created, recorded } = harness({
      recordImportFn: async (input) => {
        if (input.status === "draft") throw new Error("db down");
        recorded.push(input);
        return true;
      },
    });
    const result = await importDiscordPost({ catalog, message: message("WTS Espeon Gold Star $50"), guildId: GUILD, channelId: CHANNEL, origin: "https://charsi.example", source: "pull" }, deps);
    assert.equal(result.outcome, "drafted");
    assert.equal(result.drafted, 1);
    assert.equal(result.failed, 0);
    assert.equal(created.length, 1);
  });
});

describe("importDiscordPost — sale-URL hook logs every sale seen (slice 3b)", () => {
  test("a post that is only a sale link still logs the sale, outcome unchanged", async () => {
    const attempted: string[] = [];
    const logSaleFn = (async (url: string) => {
      attempted.push(url);
      return {
        ok: true,
        stored: 1,
        dropped: 0,
        duplicate: false,
        source: "goldin",
        cardId: "pop5-16",
        printSlug: "normal",
        scope: "PSA-9",
        priceCents: 120000,
        soldAt: "2026-12-12T00:00:00.000Z",
      };
    }) as NonNullable<DiscordImportRunDeps["logSaleFn"]>;
    const { deps } = harness({ logSaleFn });
    const result = await importDiscordPost(
      { catalog, message: message("Just sold this one https://goldin.co/item/2026-lot-abc123"), guildId: GUILD, channelId: CHANNEL, origin: "https://charsi.example", source: "pull" },
      deps,
    );
    assert.deepEqual(attempted, ["https://goldin.co/item/2026-lot-abc123"]);
    assert.equal(result.salesLogged, 1);
  });

  test("a WTS post with a sale link drafts as usual AND logs the sale", async () => {
    const attempted: string[] = [];
    const logSaleFn = (async (url: string) => {
      attempted.push(url);
      return {
        ok: true,
        stored: 1,
        dropped: 0,
        duplicate: false,
        source: "goldin",
        cardId: "pop5-16",
        printSlug: "normal",
        scope: "PSA-9",
        priceCents: 120000,
        soldAt: "2026-12-12T00:00:00.000Z",
      };
    }) as NonNullable<DiscordImportRunDeps["logSaleFn"]>;
    const { deps, created } = harness({ logSaleFn });
    const result = await importDiscordPost(
      { catalog, message: message("WTS Espeon Gold Star $50 — my last sale https://goldin.co/item/2026-lot-abc123"), guildId: GUILD, channelId: CHANNEL, origin: "https://charsi.example", source: "gateway" },
      deps,
    );
    assert.deepEqual(attempted, ["https://goldin.co/item/2026-lot-abc123"]);
    assert.equal(result.salesLogged, 1);
    assert.equal(result.outcome, "drafted");
    assert.ok(created.some((listing) => listing.cardId === "pop5-16" && listing.priceCents === 5000));
  });

  test("a post with no sale link logs nothing and drafts exactly as before", async () => {
    let calls = 0;
    const logSaleFn = (async () => {
      calls += 1;
      return { ok: false, reason: "nope" };
    }) as NonNullable<DiscordImportRunDeps["logSaleFn"]>;
    const { deps, created } = harness({ logSaleFn });
    const result = await importDiscordPost(
      { catalog, message: message("WTS Espeon Gold Star $50"), guildId: GUILD, channelId: CHANNEL, origin: "https://charsi.example", source: "pull" },
      deps,
    );
    assert.equal(calls, 0);
    assert.equal(result.salesLogged, 0);
    assert.equal(result.outcome, "drafted");
    assert.equal(created.length, 1);
  });
});

describe("importDiscordPost — repost rule (Dec 22: one listing per seller per card)", () => {
  const EXISTING_DRAFT = {
    id: "listing-1",
    status: "draft" as const,
    priceCents: 4000,
    photos: ["https://cdn.discordapp.com/attachments/1/old.jpg"],
    certNumber: null,
  };

  test("a repost refreshes the existing draft — no second listing, no wishlist DM", async () => {
    const { deps, created, recorded, updates } = harness({
      findExistingFn: async () => ({ ...EXISTING_DRAFT }),
    });
    const result = await importDiscordPost(
      {
        catalog,
        message: message("WTS Espeon Gold Star $50", ["https://cdn.discordapp.com/attachments/1/new.jpg"]),
        guildId: GUILD,
        channelId: CHANNEL,
        origin: "https://charsi.example",
        source: "pull",
      },
      deps,
    );
    assert.equal(result.outcome, "reposted");
    assert.equal(result.reposted, 1);
    assert.equal(result.drafted, 0);
    assert.equal(created.length, 0);
    // Not a new listing, so no wishlist alert for it.
    assert.equal(result.draftedListings.length, 0);
    assert.equal(updates.length, 1);
    assert.equal(updates[0]?.id, "listing-1");
    assert.equal(updates[0]?.sellerId, "987654321098765432");
    assert.equal(updates[0]?.patch.priceCents, 5000);
    // The repost's photo leads; the old photo is kept behind it.
    assert.equal(updates[0]?.patch.photos?.[0], "https://cdn.discordapp.com/attachments/1/new.jpg");
    assert.ok(updates[0]?.patch.photos?.includes("https://cdn.discordapp.com/attachments/1/old.jpg"));
    assert.equal(recorded.length, 1);
    assert.equal(recorded[0]?.status, "reposted");
    assert.equal(recorded[0]?.listingId, "listing-1");
  });

  test("a priceless repost keeps the existing price", async () => {
    const { deps, updates } = harness({
      findExistingFn: async () => ({ ...EXISTING_DRAFT }),
    });
    const result = await importDiscordPost(
      { catalog, message: message("Espeon Gold Star"), guildId: GUILD, channelId: CHANNEL, origin: "https://charsi.example", source: "gateway" },
      deps,
    );
    assert.equal(result.outcome, "reposted");
    assert.equal(result.reposted, 1);
    assert.equal(updates.length, 1);
    assert.equal(updates[0]?.patch.priceCents, undefined);
  });

  test("a repost of a live listing bumps price and photos but never edits grade", async () => {
    const { deps, updates } = harness({
      findExistingFn: async () => ({ ...EXISTING_DRAFT, status: "active" as const, priceCents: 4000 }),
    });
    const result = await importDiscordPost(
      { catalog, message: message("Espeon Gold Star PSA 8 $60"), guildId: GUILD, channelId: CHANNEL, origin: "https://charsi.example", source: "pull" },
      deps,
    );
    assert.equal(result.outcome, "reposted");
    assert.equal(updates.length, 1);
    assert.equal(updates[0]?.patch.priceCents, 6000);
    assert.ok((updates[0]?.patch.photos?.length ?? 0) >= 1);
    assert.equal(updates[0]?.patch.kind, undefined);
    assert.equal(updates[0]?.patch.company, undefined);
    assert.equal(updates[0]?.patch.grade, undefined);
    assert.equal(updates[0]?.patch.certNumber, undefined);
  });

  test("a different cert number is a different slab — a new listing, not a repost", async () => {
    const { deps, created, recorded } = harness({
      findExistingFn: async () => ({ ...EXISTING_DRAFT, certNumber: "11111111" }),
      planFn: (cat, post) => {
        const plan = planDiscordImport(cat, post);
        if (plan.candidates[0]) plan.candidates[0].certNumber = "22222222";
        return plan;
      },
    });
    const result = await importDiscordPost(
      { catalog, message: message("Espeon Gold Star PSA 8 $50"), guildId: GUILD, channelId: CHANNEL, origin: "https://charsi.example", source: "pull" },
      deps,
    );
    assert.equal(result.outcome, "drafted");
    assert.equal(result.reposted, 0);
    assert.equal(result.drafted, 1);
    assert.equal(created.length, 1);
    assert.equal(recorded[0]?.status, "draft");
  });

  test("lots and unmatched drafts never repost-match — the lookup is not even run", async () => {
    const lookedUp: string[] = [];
    const { deps, created } = harness({
      findExistingFn: async (input) => {
        lookedUp.push(input.cardId);
        return { ...EXISTING_DRAFT };
      },
    });
    const lot = await importDiscordPost(
      {
        catalog,
        message: message("Karen's Umbreon, Espeon Gold Star, $170 for both"),
        guildId: GUILD,
        channelId: CHANNEL,
        origin: "https://charsi.example",
        source: "pull",
      },
      deps,
    );
    assert.equal(lot.drafted, 1);
    assert.equal(lot.reposted, 0);
    assert.equal(created.length, 1);
    assert.equal(lookedUp.length, 0);
    const unmatched = await importDiscordPost(
      {
        catalog,
        message: message("selling my zqxjkl card $50", ["https://cdn.discordapp.com/attachments/1/photo.jpg"]),
        guildId: GUILD,
        channelId: CHANNEL,
        origin: "https://charsi.example",
        source: "gateway",
      },
      deps,
    );
    assert.equal(unmatched.drafted, 1);
    assert.equal(unmatched.reposted, 0);
    assert.equal(lookedUp.length, 0);
  });

  test("a mixed post reposts one card and drafts the other", async () => {
    const { deps, created, recorded } = harness({
      findExistingFn: async (input) => (input.cardId === "ja-VS1-091" ? { ...EXISTING_DRAFT, id: "listing-umbreon" } : null),
    });
    const result = await importDiscordPost(
      {
        catalog,
        message: message("Karen's Umbreon $120\nEspeon Gold Star $50"),
        guildId: GUILD,
        channelId: CHANNEL,
        origin: "https://charsi.example",
        source: "gateway",
      },
      deps,
    );
    assert.equal(result.outcome, "drafted");
    assert.equal(result.drafted, 1);
    assert.equal(result.reposted, 1);
    assert.equal(created.length, 1);
    assert.equal(created[0]?.cardId, "pop5-16");
    assert.deepEqual(
      recorded.map((entry) => entry.status).sort(),
      ["draft", "reposted"],
    );
  });

  test("a genuinely new post is unaffected — the lookup runs, finds nothing, drafts as before", async () => {
    const lookedUp: Parameters<NonNullable<DiscordImportRunDeps["findExistingFn"]>>[0][] = [];
    const { deps, created, recorded } = harness({
      findExistingFn: async (input) => {
        lookedUp.push(input);
        return null;
      },
    });
    const result = await importDiscordPost(
      { catalog, message: message("WTS Espeon Gold Star $50"), guildId: GUILD, channelId: CHANNEL, origin: "https://charsi.example", source: "pull" },
      deps,
    );
    assert.equal(result.outcome, "drafted");
    assert.equal(result.drafted, 1);
    assert.equal(created.length, 1);
    assert.equal(lookedUp.length, 1);
    assert.equal(lookedUp[0]?.sellerId, "987654321098765432");
    assert.equal(lookedUp[0]?.cardId, "pop5-16");
    assert.equal(recorded[0]?.status, "draft");
  });

  test("when the refresh can't land and the listing is gone, a fresh draft is created", async () => {
    let calls = 0;
    const { deps, created } = harness({
      findExistingFn: async () => {
        calls += 1;
        return calls === 1 ? { ...EXISTING_DRAFT } : null;
      },
      updateListingFn: async () => null,
    });
    const result = await importDiscordPost(
      { catalog, message: message("WTS Espeon Gold Star $50"), guildId: GUILD, channelId: CHANNEL, origin: "https://charsi.example", source: "pull" },
      deps,
    );
    assert.equal(result.outcome, "drafted");
    assert.equal(result.drafted, 1);
    assert.equal(result.reposted, 0);
    assert.equal(created.length, 1);
  });

  test("when the refresh can't land but the listing is still there, no duplicate is created", async () => {
    const { deps, created, recorded } = harness({
      findExistingFn: async () => ({ ...EXISTING_DRAFT }),
      updateListingFn: async () => null,
    });
    const result = await importDiscordPost(
      { catalog, message: message("WTS Espeon Gold Star $50"), guildId: GUILD, channelId: CHANNEL, origin: "https://charsi.example", source: "pull" },
      deps,
    );
    assert.equal(result.outcome, "reposted");
    assert.equal(result.reposted, 1);
    assert.equal(result.drafted, 0);
    assert.equal(created.length, 0);
    assert.equal(recorded[0]?.status, "reposted");
    assert.equal(recorded[0]?.listingId, "listing-1");
  });
});
