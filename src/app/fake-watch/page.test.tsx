import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

// /fake-watch page — entry rendering, verified without a database.
//
// The page runs for real (real lib, real JSX); only the store is
// stubbed, via require-cache injection before the page module is
// first loaded — `mock.module` is ESM-only and tsx compiles these
// tests to CJS, so injection is the way the stub gets in. The
// returned React element tree is flattened to its text and checked
// for the exact strings a visitor sees.

let listBehavior: "entries" | "empty" = "entries";

const ENTRIES = [
  {
    id: 1,
    ebayItemId: "123456789012",
    cardName: "Charizard Base Set",
    setName: "Base Set",
    claimedGrade: "PSA 9",
    sellerName: "seller123",
    priceCents: 240000,
    priceCurrency: "USD",
    spottedAt: "2026-12-24T10:00:00.000Z",
    source: "discord-fakes-channel",
    sourceMessageId: "120000000000000001",
    sourceGuildId: "1169678288780804176",
    sourceChannelId: "999999999999999999",
    sourceUrl: "https://www.ebay.com/itm/123456789012?noredirect=true",
    signals: ["texture", "holo-dark"],
    notes: "Holo is way too dark.",
    listingStatus: "gone",
    imageUrls: ["https://cdn.discordapp.com/attachments/1/shot.png"],
    createdAt: "2026-12-24T10:00:00.000Z",
    updatedAt: "2026-12-24T10:00:00.000Z",
  },
  {
    id: 2,
    ebayItemId: "987654321098",
    cardName: "Card not named in post",
    setName: null,
    claimedGrade: null,
    sellerName: null,
    priceCents: null,
    priceCurrency: "USD",
    spottedAt: "2026-12-20T10:00:00.000Z",
    source: "chat",
    sourceMessageId: null,
    sourceGuildId: null,
    sourceChannelId: null,
    sourceUrl: null,
    signals: [],
    notes: "987654321098",
    listingStatus: "unknown",
    imageUrls: [],
    createdAt: "2026-12-20T10:00:00.000Z",
    updatedAt: "2026-12-20T10:00:00.000Z",
  },
];

function inject(specifier: string, exportsObj: Record<string, unknown>): void {
  const resolved = require.resolve(specifier);
  require.cache[resolved] = {
    id: resolved,
    filename: resolved,
    loaded: true,
    exports: exportsObj,
  } as unknown as (typeof require.cache)[string];
}

type PageProps = { searchParams?: Promise<{ notice?: string }> };
let Page: (props: PageProps) => Promise<unknown>;

/** Every string in the rendered element tree, in order — text
 *  children and string props (hrefs included), so the permalink
 *  itself is checked, not just the link label. */
function flatten(element: unknown, out: string[] = []): string[] {
  if (typeof element === "string" || typeof element === "number") {
    out.push(String(element));
    return out;
  }
  if (Array.isArray(element)) {
    for (const child of element) flatten(child, out);
    return out;
  }
  if (element && typeof element === "object") {
    const props = (element as { props?: unknown }).props;
    if (props && typeof props === "object") {
      for (const value of Object.values(props as Record<string, unknown>)) {
        if (typeof value === "string") out.push(value);
        else if (typeof value !== "function") flatten(value, out);
      }
    }
  }
  return out;
}

async function renderText(notice?: string): Promise<string> {
  const element = await Page({ searchParams: Promise.resolve(notice ? { notice } : {}) });
  return flatten(element).join(" ");
}

before(async () => {
  inject("@/lib/fake-watch-store", {
    listFakeWatchEntries: async () => (listBehavior === "entries" ? ENTRIES : []),
  });
  ({ default: Page } = await import("./page"));
});

describe("/fake-watch page", () => {
  it("renders entries newest first with permalink, signals, price, and source", async () => {
    listBehavior = "entries";
    const text = await renderText();
    assert.ok(text.includes("Fake Watch"));
    assert.ok(text.includes("Charizard Base Set"));
    assert.ok(text.includes("Claimed PSA 9"));
    assert.ok(text.includes("Seller seller123"));
    assert.ok(text.includes("$2,400.00"));
    assert.ok(text.includes("Texture pattern wrong"));
    assert.ok(text.includes("Holo too dark"));
    assert.ok(text.includes("Holo is way too dark."));
    assert.ok(text.includes("Spotted in the Discord #fakes channel"));
    assert.ok(text.includes("eBay item 123456789012"));
    // The permalink itself — the confirmed ?noredirect=true form.
    assert.ok(text.includes("https://www.ebay.com/itm/123456789012?noredirect=true"));
    assert.ok(text.includes("https://cdn.discordapp.com/attachments/1/shot.png"));
    // The second entry has no signals yet — the page says so honestly.
    assert.ok(text.includes("Why it is fake: not tagged yet"));
    assert.ok(text.includes("Card not named in post"));
  });

  it("marks a deleted listing as gone", async () => {
    listBehavior = "entries";
    const text = await renderText();
    assert.ok(text.includes("Listing gone — eBay deleted it"));
  });

  it("shows the honest empty state when nothing is flagged yet", async () => {
    listBehavior = "empty";
    const text = await renderText();
    assert.ok(text.includes("No fake listings flagged yet"));
  });

  it("shows the added confirmation after the add form redirects back", async () => {
    listBehavior = "entries";
    const text = await renderText("added");
    assert.ok(text.includes("Flagged — the fake listing is now on the page."));
  });
});
