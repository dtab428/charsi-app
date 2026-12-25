import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  memoryTicketStore,
  normalizeTicketOrderId,
  parseTicketListingRef,
  parseTicketMessage,
  ticketCanAssign,
  ticketCanBeSeenBy,
  ticketCanClose,
  ticketCanReply,
  ticketStatusLabel,
  ticketSummaryLine,
  type Ticket,
} from "./tickets";

// Support tickets (slice 10): the queue — list, assign, reply,
// close. The bot never closes a ticket or drafts a reply in this
// slice; replies are manual. Store is faked in memory — no test
// ever touches the real ticket tables.

const REPORTER = "111111111111111111";
const ADMIN = "222222222222222222";
const STRANGER = "333333333333333333";

function ticket(overrides: Partial<Ticket> = {}): Ticket {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    reporterId: REPORTER,
    reporterName: "Dan",
    subject: "",
    message: "My order never arrived.",
    listingId: null,
    orderId: null,
    source: "discord",
    status: "open",
    assigneeId: null,
    assigneeName: null,
    createdAt: "2026-12-22T00:00:00.000Z",
    updatedAt: "2026-12-22T00:00:00.000Z",
    closedAt: null,
    replyCount: 0,
    category: null,
    orderSnapshot: null,
    photoUrls: [],
    ...overrides,
  };
}

describe("parseTicketMessage", () => {
  it("accepts 1–1,000 characters and trims", () => {
    assert.equal(parseTicketMessage("  help  "), "help");
    assert.equal(parseTicketMessage(""), null);
    assert.equal(parseTicketMessage("   "), null);
    assert.equal(parseTicketMessage("x".repeat(1001)), null);
    assert.equal(parseTicketMessage("x".repeat(1000))?.length, 1000);
    assert.equal(parseTicketMessage(42), null);
  });
});

describe("parseTicketListingRef", () => {
  it("pulls a UUID out of a bare id or a listing URL", () => {
    const id = "00000000-0000-4000-8000-000000000001";
    assert.equal(parseTicketListingRef(id), id);
    assert.equal(parseTicketListingRef(`https://charsi-app.vercel.app/listings/${id}`), id);
    assert.equal(parseTicketListingRef("karens-umbreon"), null);
    assert.equal(parseTicketListingRef(undefined), null);
  });
});

describe("ticket access", () => {
  it("the reporter sees their own ticket; a stranger does not", () => {
    const t = ticket();
    assert.equal(ticketCanBeSeenBy(t, REPORTER, { isAdmin: false }), true);
    assert.equal(ticketCanBeSeenBy(t, STRANGER, { isAdmin: false }), false);
    assert.equal(ticketCanBeSeenBy(t, STRANGER, { isAdmin: true }), true);
  });

  it("the seller of a linked listing sees the ticket", () => {
    const t = ticket({ listingId: "00000000-0000-4000-8000-000000000002" });
    assert.equal(ticketCanBeSeenBy(t, STRANGER, { isAdmin: false, linkedSellerId: STRANGER }), true);
    assert.equal(ticketCanBeSeenBy(t, STRANGER, { isAdmin: false, linkedSellerId: REPORTER }), false);
  });

  it("only the reporter or an admin may reply, and never on a closed ticket", () => {
    const t = ticket();
    assert.equal(ticketCanReply(t, REPORTER, false), true);
    assert.equal(ticketCanReply(t, ADMIN, true), true);
    assert.equal(ticketCanReply(t, STRANGER, false), false);
    assert.equal(ticketCanReply(ticket({ status: "closed" }), REPORTER, false), false);
    assert.equal(ticketCanReply(ticket({ status: "closed" }), ADMIN, true), false);
  });

  it("only an admin may assign or close — never the reporter, never the bot", () => {
    const t = ticket();
    assert.equal(ticketCanClose(t, REPORTER, false), false);
    assert.equal(ticketCanClose(t, ADMIN, true), true);
    assert.equal(ticketCanAssign(t, REPORTER, false), false);
    assert.equal(ticketCanAssign(t, ADMIN, true), true);
  });
});

describe("ticket labels", () => {
  it("status labels and the queue summary line", () => {
    assert.equal(ticketStatusLabel("open"), "Open");
    assert.equal(ticketStatusLabel("assigned"), "Assigned");
    assert.equal(ticketStatusLabel("closed"), "Closed");
    assert.match(ticketSummaryLine(ticket()), /\[Open\] Dan: My order never arrived\./);
    assert.match(ticketSummaryLine(ticket({ subject: "Shipping" })), /Shipping — Dan:/);
  });
});

describe("memoryTicketStore", () => {
  it("create → queue → assign → reply → close, in order", async () => {
    const store = memoryTicketStore([ADMIN]);
    const created = await store.create({
      reporterId: REPORTER,
      reporterName: "Dan",
      subject: "",
      message: "My order never arrived.",
      source: "discord",
    });
    assert.equal(created.status, "open");
    assert.equal((await store.listForQueue()).length, 1);
    assert.equal((await store.listForUser(REPORTER)).length, 1);
    assert.equal((await store.listForUser(STRANGER)).length, 0);

    const assigned = await store.assign(created.id, ADMIN, "Dan");
    assert.equal(assigned?.status, "assigned");
    assert.equal(assigned?.assigneeId, ADMIN);

    const reply = await store.reply(created.id, ADMIN, "Dan", "Looking into it — no refund promised, just checking.");
    assert.ok(reply);
    assert.equal((await store.get(created.id))?.replyCount, 1);
    assert.equal((await store.listReplies(created.id)).length, 1);

    const closed = await store.close(created.id);
    assert.equal(closed?.status, "closed");
    assert.ok(closed?.closedAt);
    // Closed tickets take no more replies and no re-close.
    assert.equal(await store.reply(created.id, ADMIN, "Dan", "too late"), null);
    assert.equal(await store.close(created.id), null);
    // Assigning a closed ticket is a no-op.
    assert.equal(await store.assign(created.id, ADMIN, "Dan"), null);
  });

  it("isAdmin only for seeded admins", async () => {
    const store = memoryTicketStore([ADMIN]);
    assert.equal(await store.isAdmin(ADMIN), true);
    assert.equal(await store.isAdmin(REPORTER), false);
  });

  it("queue filters by status", async () => {
    const store = memoryTicketStore([ADMIN]);
    const a = await store.create({ reporterId: REPORTER, reporterName: "Dan", subject: "", message: "one", source: "web" });
    await store.create({ reporterId: REPORTER, reporterName: "Dan", subject: "", message: "two", source: "web" });
    await store.close(a.id);
    assert.equal((await store.listForQueue("open")).length, 1);
    assert.equal((await store.listForQueue("closed")).length, 1);
    assert.equal((await store.listForQueue("all")).length, 2);
  });

  it("keeps the funnel category, order snapshot and photos on a ticket", async () => {
    const store = memoryTicketStore([ADMIN]);
    const snapshot = {
      orderId: "00000000-0000-4000-8000-000000000001",
      cardName: "Charizard ex",
      printLabel: null,
      condition: "PSA 9",
      priceCents: 120000,
      orderDate: "2026-12-20",
      status: "shipped",
      buyerName: "Dan",
      sellerName: "ash",
      carrier: "USPS",
      trackingNumber: "9400111899562968765432",
      trackingStatus: "unknown",
      trackingStatusSource: "none",
      estimatedDelivery: null,
      trackingUrl: null,
      deliveryStatus: "Shipped — not delivered yet",
    };
    const created = await store.create({
      reporterId: REPORTER,
      reporterName: "Dan",
      subject: "Order not as described — Charizard ex",
      message: "The card has a crease.",
      orderId: snapshot.orderId,
      source: "web",
      category: "not_as_described",
      orderSnapshot: snapshot,
      photoUrls: ["https://example.com/photo1.jpg", "not-a-url"],
    });
    assert.equal(created.category, "not_as_described");
    assert.deepEqual(created.orderSnapshot, snapshot);
    // Only https URLs are kept, at most 4.
    assert.deepEqual(created.photoUrls, ["https://example.com/photo1.jpg"]);
    const read = await store.get(created.id);
    assert.equal(read?.category, "not_as_described");
    assert.equal(read?.orderSnapshot?.cardName, "Charizard ex");

    // Photos attach to an open ticket, never to a closed one.
    assert.equal(await store.addPhotos(created.id, ["https://example.com/photo2.jpg"]), true);
    assert.deepEqual(await store.listPhotos(created.id), ["https://example.com/photo1.jpg", "https://example.com/photo2.jpg"]);
    await store.close(created.id);
    assert.equal(await store.addPhotos(created.id, ["https://example.com/photo3.jpg"]), false);
    assert.deepEqual(await store.listPhotos(created.id), ["https://example.com/photo1.jpg", "https://example.com/photo2.jpg"]);
  });

  it("drops an invalid category instead of storing it", async () => {
    const store = memoryTicketStore([ADMIN]);
    const created = await store.create({
      reporterId: REPORTER,
      reporterName: "Dan",
      subject: "",
      message: "help",
      source: "web",
      // @ts-expect-error — an invalid category must not be storable.
      category: "refund",
    });
    assert.equal(created.category, null);
  });

  it("stores a demo (non-UUID) order unlinked, snapshot kept — the ticket still opens", async () => {
    // Regression: Dan opened a ticket from demo-1001 and the page
    // died — tickets.order_id is a UUID column, so the INSERT threw
    // 22P02. A demo order id is stored as no link; the snapshot
    // still carries the order facts.
    const store = memoryTicketStore([ADMIN]);
    const created = await store.create({
      reporterId: REPORTER,
      reporterName: "Dan",
      subject: "Order not received",
      message: "It never arrived.",
      orderId: "demo-1001",
      source: "web",
      category: "not_received",
      orderSnapshot: {
        orderId: "demo-1001",
        cardName: "Charizard ex",
        printLabel: null,
        condition: "PSA 9",
        priceCents: 120000,
        orderDate: "2026-12-20",
        status: "shipped",
        buyerName: "Dan",
        sellerName: "ash",
        carrier: null,
        trackingNumber: null,
        trackingStatus: "unknown",
        trackingStatusSource: "none",
        estimatedDelivery: null,
        trackingUrl: null,
        deliveryStatus: "Shipped — not delivered yet",
      },
    });
    assert.equal(created.orderId, null);
    assert.equal(created.orderSnapshot?.orderId, "demo-1001");
    assert.equal(created.orderSnapshot?.cardName, "Charizard ex");
  });
});

describe("one open ticket per order (round 2)", () => {
  const ORDER = "00000000-0000-4000-8000-000000000001";
  const LISTING = "00000000-0000-4000-8000-000000000002";
  const demoSnapshot = {
    orderId: "demo-1001",
    cardName: "Charizard ex",
    printLabel: null,
    condition: "PSA 9",
    priceCents: 120000,
    orderDate: "2026-12-20",
    status: "shipped",
    buyerName: "Dan",
    sellerName: "ash",
    carrier: null,
    trackingNumber: null,
    trackingStatus: "unknown",
    trackingStatusSource: "none",
    estimatedDelivery: null,
    trackingUrl: null,
    deliveryStatus: "Shipped — not delivered yet",
  };

  it("a second create for the same open order returns the existing ticket — no duplicate", async () => {
    const store = memoryTicketStore([ADMIN]);
    const first = await store.create({
      reporterId: REPORTER,
      reporterName: "Dan",
      subject: "",
      message: "My order never arrived.",
      orderId: ORDER,
      source: "web",
      category: "not_received",
    });
    const second = await store.create({
      reporterId: REPORTER,
      reporterName: "Dan",
      subject: "",
      message: "Still nothing — any update?",
      orderId: ORDER,
      source: "web",
      category: "not_received",
    });
    assert.equal(second.id, first.id);
    assert.equal((await store.listForUser(REPORTER)).length, 1);
    assert.equal((await store.findOpenForOrder(ORDER, REPORTER))?.id, first.id);
  });

  it("an assigned ticket still blocks; a closed ticket does not", async () => {
    const store = memoryTicketStore([ADMIN]);
    const first = await store.create({
      reporterId: REPORTER,
      reporterName: "Dan",
      subject: "",
      message: "My order never arrived.",
      orderId: ORDER,
      source: "web",
    });
    await store.assign(first.id, ADMIN, "Dan");
    assert.equal((await store.findOpenForOrder(ORDER, REPORTER))?.id, first.id);
    assert.equal((await store.create({ reporterId: REPORTER, reporterName: "Dan", subject: "", message: "again", orderId: ORDER, source: "web" })).id, first.id);
    await store.close(first.id);
    assert.equal(await store.findOpenForOrder(ORDER, REPORTER), null);
    const fresh = await store.create({
      reporterId: REPORTER,
      reporterName: "Dan",
      subject: "",
      message: "It happened again.",
      orderId: ORDER,
      source: "web",
    });
    assert.notEqual(fresh.id, first.id);
    assert.equal((await store.listForUser(REPORTER)).length, 2);
  });

  it("a demo order dedupes on its snapshot — the ticket is stored unlinked", async () => {
    const store = memoryTicketStore([ADMIN]);
    const first = await store.create({
      reporterId: REPORTER,
      reporterName: "Dan",
      subject: "",
      message: "Demo order never arrived.",
      orderId: "demo-1001",
      source: "web",
      category: "not_received",
      orderSnapshot: demoSnapshot,
    });
    assert.equal(first.orderId, null);
    assert.equal((await store.findOpenForOrder("demo-1001", REPORTER))?.id, first.id);
    const second = await store.create({
      reporterId: REPORTER,
      reporterName: "Dan",
      subject: "",
      message: "Still nothing.",
      orderId: "demo-1001",
      source: "web",
      category: "not_received",
      orderSnapshot: demoSnapshot,
    });
    assert.equal(second.id, first.id);
    assert.equal((await store.listForUser(REPORTER)).length, 1);
  });

  it("another reporter's ticket never blocks, and a listing dedupes only per reporter", async () => {
    const store = memoryTicketStore([ADMIN]);
    const mine = await store.create({
      reporterId: REPORTER,
      reporterName: "Dan",
      subject: "",
      message: "Card arrived damaged.",
      listingId: LISTING,
      source: "web",
    });
    // A stranger's ticket about the same listing is their own.
    const theirs = await store.create({
      reporterId: STRANGER,
      reporterName: "Mia",
      subject: "",
      message: "Same listing, my own problem.",
      listingId: LISTING,
      source: "web",
    });
    assert.notEqual(theirs.id, mine.id);
    assert.equal((await store.findOpenForListing(LISTING, REPORTER))?.id, mine.id);
    // My second ticket about the same listing returns mine.
    assert.equal(
      (await store.create({ reporterId: REPORTER, reporterName: "Dan", subject: "", message: "again", listingId: LISTING, source: "web" })).id,
      mine.id,
    );
    // A general ticket (no order, no listing) never dedupes.
    const general = await store.create({ reporterId: REPORTER, reporterName: "Dan", subject: "", message: "How do I sell?", source: "web" });
    assert.notEqual(general.id, mine.id);
    assert.equal(await store.findOpenForOrder(ORDER, REPORTER), null);
  });
});

describe("normalizeTicketOrderId", () => {
  it("keeps UUID order ids, drops demo ids and anything else", () => {
    assert.equal(normalizeTicketOrderId("00000000-0000-4000-8000-000000000001"), "00000000-0000-4000-8000-000000000001");
    assert.equal(normalizeTicketOrderId("Demo-1001"), null);
    assert.equal(normalizeTicketOrderId("demo-1001"), null);
    assert.equal(normalizeTicketOrderId(""), null);
    assert.equal(normalizeTicketOrderId(null), null);
    assert.equal(normalizeTicketOrderId(undefined), null);
  });
});
