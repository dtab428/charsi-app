import assert from "node:assert/strict";
import { before, describe, test } from "node:test";

// listInquiries — thread ids attached (Dec 25, 2026: buyer messages
// as an entry point).
//
// The store runs for real; only the database edge is stubbed, via
// require-cache injection before the store module is first loaded
// (`mock.module` is ESM-only and tsx compiles these tests to CJS,
// and the compiled module exports are non-configurable getters, so
// injection is the way the stub gets in). No Postgres is ever
// touched: the fake dbQuery answers the inquiries select and the
// conversations select from canned rows, and can throw on the
// conversations select to simulate a pre-049 database with no
// conversations table.

const LISTING = "listing-1";

type DbBehavior = "threads" | "no-conversations-table";
let dbBehavior: DbBehavior = "threads";

const inquiryRows = [
  {
    id: "inq-a",
    listingId: LISTING,
    buyerId: "buyer-a",
    buyerName: "Alice",
    message: "Is this still available?",
    createdAt: "2026-12-25T20:00:00.000Z",
  },
  {
    id: "inq-b",
    listingId: LISTING,
    buyerId: "buyer-b",
    buyerName: "Bob",
    message: "Would you take $40?",
    createdAt: "2026-12-25T19:00:00.000Z",
  },
];

const threadRows = [{ buyerId: "buyer-a", conversationId: "conv-1" }];

function inject(specifier: string, exportsObj: Record<string, unknown>): void {
  const resolved = require.resolve(specifier);
  require.cache[resolved] = {
    id: resolved,
    filename: resolved,
    loaded: true,
    exports: exportsObj,
  } as unknown as (typeof require.cache)[string];
}

let listInquiries: (listingId: string) => Promise<
  { id: string; buyerId: string; conversationId: string | null }[]
>;
let createInquiry: (input: {
  listingId: string;
  buyerId: string;
  buyerName: string;
  message: string;
}) => Promise<{ id: string; conversationId: string | null }>;

before(async () => {
  inject("@/lib/db", {
    dbQuery: async (sql: string) => {
      if (sql.includes("FROM inquiries")) return inquiryRows;
      if (sql.includes("FROM conversations")) {
        if (dbBehavior === "no-conversations-table") throw new Error('relation "conversations" does not exist');
        return threadRows;
      }
      throw new Error(`unexpected query: ${sql}`);
    },
    dbOne: async () => inquiryRows[0],
    dbTx: async () => {
      throw new Error("dbTx is not stubbed in this test");
    },
  });
  ({ listInquiries, createInquiry } = await import("./marketplace-store"));
});

describe("listInquiries — thread ids", () => {
  test("attaches the thread of the inquiry's buyer, null when that buyer has no thread", async () => {
    dbBehavior = "threads";
    const inquiries = await listInquiries(LISTING);
    assert.equal(inquiries.length, 2);
    assert.equal(inquiries[0]?.id, "inq-a");
    assert.equal(inquiries[0]?.conversationId, "conv-1");
    assert.equal(inquiries[1]?.id, "inq-b");
    assert.equal(inquiries[1]?.conversationId, null);
  });

  test("pre-049: a missing conversations table leaves every inquiry threadless instead of failing the list", async () => {
    dbBehavior = "no-conversations-table";
    const inquiries = await listInquiries(LISTING);
    assert.equal(inquiries.length, 2);
    assert.deepEqual(
      inquiries.map((inquiry) => inquiry.conversationId),
      [null, null],
    );
  });

  test("createInquiry returns conversationId null — the route stamps the thread on after creating it", async () => {
    const inquiry = await createInquiry({
      listingId: LISTING,
      buyerId: "buyer-a",
      buyerName: "Alice",
      message: "Is this still available?",
    });
    assert.equal(inquiry.conversationId, null);
  });
});
