import assert from "node:assert/strict";
import { test } from "node:test";
import { buildAlertEmail, sendEmail, type AlertListing } from "./email";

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
  assert.match(email.text, /Dragonite · 1st edition holo — \$300\.00 — https:\/\/charsi\.example\/listings\/abc/);
  assert.match(email.html, /<a href="https:\/\/charsi\.example\/listings\/abc">Dragonite<\/a> · 1st edition holo — \$300\.00/);
});

test("several listings get a count subject and one line each", () => {
  const email = buildAlertEmail("Dan", [listing(), listing({ cardName: "Charizard", printLabel: "", priceCents: 12550 })]);
  assert.equal(email.subject, "2 new listings for cards on your Charsi wishlist");
  assert.match(email.text, /Dragonite · 1st edition holo — \$300\.00/);
  assert.match(email.text, /Charizard — \$125\.50/);
  assert.match(email.text, /Turn them off from your account page/);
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
