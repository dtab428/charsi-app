import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildAlertEmail,
  buildAuctionClosedSellerEmail,
  buildAuctionNoBidsEmail,
  buildAuctionWonEmail,
  buildDisputeOpenedBuyerEmail,
  buildDisputeOpenedSellerEmail,
  buildOutbidEmail,
  buildPaymentReceivedBuyerEmail,
  buildPaymentReceivedSellerEmail,
  buildPayoutSentEmail,
  buildRefundIssuedBuyerEmail,
  buildReservedReminderEmail,
  buildWinnerPaymentReminderEmail,
  sendEmail,
  type AlertListing,
} from "./email";

function listing(overrides: Partial<AlertListing> = {}): AlertListing {
  return {
    cardName: "Dragonite",
    printLabel: "1st edition holo",
    priceCents: 30000,
    url: "https://charsi.example/listings/abc",
    ...overrides,
  };
}

test("one new listing gets a singular subject and a named greeting", () => {
  const email = buildAlertEmail("Dan", [listing()]);
  assert.equal(email.subject, "New listing for Dragonite on Charsi");
  assert.match(email.text, /^Hi Dan,/);
  assert.match(email.text, /Hey — here's what just showed up for you:/);
  assert.match(email.text, /• Dragonite · 1st edition holo — \$300\.00/);
  assert.match(email.text, /https:\/\/charsi\.example\/listings\/abc/);
  assert.match(email.html, /<a href="https:\/\/charsi\.example\/listings\/abc" style="display:block;font-size:16px;font-weight:600[^"]*">Dragonite · 1st edition holo<\/a>/);
  assert.match(email.html, /View listing →/);
});

test("several listings get a count subject and one line each", () => {
  const email = buildAlertEmail("Dan", [listing(), listing({ cardName: "Charizard", printLabel: "", priceCents: 12550 })]);
  assert.equal(email.subject, "2 new listings for cards on your Charsi wishlist");
  assert.match(email.text, /• Dragonite · 1st edition holo — \$300\.00/);
  assert.match(email.text, /• Charizard — \$125\.50/);
  assert.match(email.text, /Turn them off from your account page/);
});

// Rich alert content (Dec 25, ~01:28am): set, number, grade, thumbnail
// and a big tappable button — not just "Rayquaza — $price".
test("a rich listing shows set, number, grade, thumbnail and a big button", () => {
  const email = buildAlertEmail("Dan", [
    listing({
      cardName: "Rayquaza ex",
      printLabel: "reverse holo",
      priceCents: 6999,
      setName: "EX Deoxys",
      setNumber: "22",
      gradeLabel: "PSA 8",
      thumbnailUrl: "https://images.example/rayquaza.jpg",
    }),
  ]);
  assert.match(email.text, /• Rayquaza ex — EX Deoxys #22 · reverse holo · PSA 8 — \$69\.99/);
  assert.match(email.html, /Rayquaza ex — EX Deoxys #22 · reverse holo · PSA 8/);
  assert.match(email.html, /<img src="https:\/\/images\.example\/rayquaza\.jpg"/);
  assert.match(email.html, /min-height:48px/);
  assert.match(email.html, /View listing →/);
});

test("an unresolved card says so instead of guessing a set or number", () => {
  const email = buildAlertEmail("Dan", [listing({ unresolved: true })]);
  assert.match(email.text, /Couldn't match this one to a card in the catalog/);
  assert.match(email.html, /Couldn't match this one to a card in the catalog/);
  assert.match(email.text, /• Dragonite · 1st edition holo — \$300\.00/);
});

test("a priceless listing reads Best Offer and a zero price says price not shown", () => {
  assert.match(buildAlertEmail("Dan", [listing({ priceCents: null })]).text, /Best Offer/);
  assert.match(buildAlertEmail("Dan", [listing({ priceCents: 0 })]).text, /price not shown/);
});

// Dec 25, ~01:43am: the Shining Mew alert read "ひかるミュウ" — a raw
// Japanese catalog name. Alerts show the English name / listing title.
test("a Japanese catalog name falls back to the listing's English title", () => {
  const email = buildAlertEmail("Dan", [
    listing({
      cardName: "ひかるミュウ",
      printLabel: "",
      priceCents: 192992,
      setName: "CoroCoro Comic Promos",
      setNumber: "151",
      gradeLabel: "PSA 8",
      listingTitle: "2001 Pokemon Japanese Promo Shining Mew #151 CoroCoro Comics Holo PSA 8 Graded",
    }),
  ]);
  assert.doesNotMatch(email.subject, /ひかるミュウ/);
  assert.doesNotMatch(email.text, /ひかるミュウ/);
  assert.doesNotMatch(email.html, /ひかるミュウ/);
  assert.match(email.text, /2001 Pokemon Japanese Promo Shining Mew #151 CoroCoro Comics Holo PSA 8 Graded — CoroCoro Comic Promos #151 · PSA 8 — \$1929\.92/);
});

test("an empty user name falls back to a generic greeting", () => {
  const email = buildAlertEmail("  ", [listing()]);
  assert.match(email.text, /^Hi there,/);
  assert.match(email.html, /<p>Hi there,<\/p>/);
});

test("card names and urls are escaped in the html body", () => {
  const email = buildAlertEmail("Dan", [listing({ cardName: "<b>Not bold</b>", url: "https://x.example/?a=1&b=2" })]);
  assert.doesNotMatch(email.html, /<b>Not bold<\/b>/);
  assert.match(email.html, /&lt;b&gt;Not bold&lt;\/b&gt;/);
  assert.match(email.html, /a=1&amp;b=2/);
  // The plain-text body keeps the raw values.
  assert.match(email.text, /<b>Not bold<\/b>/);
});

test("sendEmail without RESEND_API_KEY reports unconfigured instead of throwing", async () => {
  const saved = process.env.RESEND_API_KEY;
  delete process.env.RESEND_API_KEY;
  try {
    assert.deepEqual(await sendEmail({ to: "dan@example.com", subject: "Hi", text: "Hi", html: "<p>Hi</p>" }), {
      configured: false,
      ok: false,
    });
  } finally {
    if (saved !== undefined) process.env.RESEND_API_KEY = saved;
  }
});

test("auction won email names the card, the amount, and the seller", () => {
  const email = buildAuctionWonEmail({
    winnerName: "Dan",
    sellerName: "Misty",
    cardName: "Dragonite",
    printLabel: "1st edition holo",
    amountCents: 172500,
    url: "https://charsi.example/listings/abc",
  });
  assert.equal(email.subject, "You won Dragonite on Charsi");
  assert.match(email.text, /^Hi Dan,/);
  assert.match(email.text, /Dragonite · 1st edition holo at \$1725\.00/);
  assert.match(email.text, /The seller is Misty/);
  assert.match(email.text, /you can pay in the app from the listing page/);
});

test("auction closed seller email names the winner and the amount", () => {
  const email = buildAuctionClosedSellerEmail({
    sellerName: "Misty",
    winnerName: "Dan",
    cardName: "Dragonite",
    printLabel: "",
    amountCents: 5000,
    url: "https://charsi.example/listings/abc",
  });
  assert.equal(email.subject, "Your auction ended — Dan won Dragonite");
  assert.match(email.text, /Dan won it at \$50\.00/);
  assert.match(email.text, /Winner didn't pay/);
});

test("auction no-bids email says the listing is closed", () => {
  const email = buildAuctionNoBidsEmail({
    sellerName: "Misty",
    cardName: "Dragonite",
    printLabel: "holo",
    url: "https://charsi.example/listings/abc",
  });
  assert.equal(email.subject, "Your auction for Dragonite ended with no bids");
  assert.match(email.text, /ended with no bids/);
});

test("outbid email gives the current bid and the new minimum", () => {
  const email = buildOutbidEmail({
    bidderName: "Dan",
    cardName: "Dragonite",
    printLabel: "",
    amountCents: 6000,
    minimumCents: 6100,
    url: "https://charsi.example/listings/abc",
  });
  assert.equal(email.subject, "You've been outbid on Dragonite");
  assert.match(email.text, /current bid is now \$60\.00, and the minimum bid is \$61\.00/);
});

test("reserved reminder email counts the days and names the winner", () => {
  const email = buildReservedReminderEmail({
    sellerName: "Misty",
    winnerName: "Dan",
    cardName: "Dragonite",
    printLabel: "",
    amountCents: 5000,
    daysReserved: 3,
    url: "https://charsi.example/listings/abc",
  });
  assert.equal(email.subject, "Reminder: Dan is waiting on your Dragonite auction");
  assert.match(email.text, /It's been 3 days since Dan won/);
});

test("auction emails escape card names in html", () => {
  const email = buildAuctionWonEmail({
    winnerName: "Dan",
    sellerName: "Misty",
    cardName: "<b>Not bold</b>",
    printLabel: "",
    amountCents: 5000,
    url: "https://charsi.example/listings/abc",
  });
  assert.doesNotMatch(email.html, /<b>Not bold<\/b>/);
  assert.match(email.html, /&lt;b&gt;Not bold&lt;\/b&gt;/);
});

test("payment received emails go to both sides with the amount", () => {
  const buyer = buildPaymentReceivedBuyerEmail({
    buyerName: "Dan",
    sellerName: "Misty",
    cardName: "Dragonite",
    printLabel: "1st edition holo",
    amountCents: 30000,
    url: "https://charsi.example/account/orders/1",
  });
  assert.equal(buyer.subject, "Payment received — Dragonite on Charsi");
  assert.match(buyer.text, /Your payment of \$300\.00 for Dragonite · 1st edition holo went through/);
  const seller = buildPaymentReceivedSellerEmail({
    sellerName: "Misty",
    buyerName: "Dan",
    cardName: "Dragonite",
    printLabel: "1st edition holo",
    amountCents: 30000,
    url: "https://charsi.example/account/orders/1",
  });
  assert.equal(seller.subject, "Dan paid for your Dragonite");
  assert.match(seller.text, /Dan paid \$300\.00 for Dragonite/);
});

test("refund issued email names the amount and the card", () => {
  const email = buildRefundIssuedBuyerEmail({
    buyerName: "Dan",
    cardName: "Dragonite",
    printLabel: "Holo",
    amountCents: 30000,
    url: "https://charsi.example/account/orders/1",
  });
  assert.equal(email.subject, "Refund issued — Dragonite on Charsi");
  assert.match(email.text, /A refund of \$300\.00 was issued for Dragonite · Holo/);
});

test("dispute opened emails tell the seller they are the respondent", () => {
  const seller = buildDisputeOpenedSellerEmail({
    sellerName: "Misty",
    cardName: "Dragonite",
    printLabel: "Holo",
    amountCents: 30000,
    url: "https://charsi.example/account/orders/1",
  });
  assert.equal(seller.subject, "A dispute was opened on your Dragonite sale");
  assert.match(seller.text, /you are the respondent/);
  const buyer = buildDisputeOpenedBuyerEmail({
    buyerName: "Dan",
    cardName: "Dragonite",
    printLabel: "Holo",
    amountCents: 30000,
    url: "https://charsi.example/account/orders/1",
  });
  assert.equal(buyer.subject, "Your dispute for Dragonite was opened");
  assert.match(buyer.text, /The order is on hold while the bank reviews it/);
});

test("payout sent and winner reminder emails carry the amount and the link", () => {
  const payout = buildPayoutSentEmail({ sellerName: "Misty", amountCents: 28500, arrivalDate: "December 5, 2026", url: "https://charsi.example/account" });
  assert.equal(payout.subject, "Your Charsi payout of $285.00 is on its way");
  assert.match(payout.text, /expected December 5, 2026/);
  const reminder = buildWinnerPaymentReminderEmail({
    winnerName: "Dan",
    cardName: "Dragonite",
    printLabel: "Holo",
    amountCents: 30000,
    url: "https://charsi.example/listings/abc",
  });
  assert.equal(reminder.subject, "Your Dragonite win is waiting on payment");
  assert.match(reminder.text, /Pay in the app from the listing page/);
});
