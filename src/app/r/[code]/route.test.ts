import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { GET } from "./route";

// P0 regression (Dec 23): /r/<code> used to build its redirect with
// Response.redirect() and then set a cookie on it — but a redirect
// Response has immutable headers, so every hit threw
// `TypeError: immutable` and the link 500'd (on iOS the empty 500
// downloaded as a text file instead of opening a page). These tests
// call the handler directly: a redirect that throws fails them.

const SELLER_ID = "111111111111111111";

describe("GET /r/[code]", () => {
  it("redirects to the marketplace for a valid referral code", async () => {
    const response = await GET(new Request("https://charsi-app.vercel.app/r/111111111111111111"), {
      params: Promise.resolve({ code: SELLER_ID }),
    });
    assert.equal(response.status, 302);
    assert.equal(response.headers.get("location"), "https://charsi-app.vercel.app/listings");
    const cookie = response.headers.get("set-cookie") ?? "";
    assert.match(cookie, /charsi_ref=111111111111111111/);
    assert.match(cookie, /Max-Age=2592000/);
  });

  it("still redirects when the code is not a Discord user id — just without a cookie", async () => {
    const response = await GET(new Request("https://charsi-app.vercel.app/r/seller-123"), {
      params: Promise.resolve({ code: "seller-123" }),
    });
    assert.equal(response.status, 302);
    assert.equal(response.headers.get("location"), "https://charsi-app.vercel.app/listings");
    assert.equal(response.headers.get("set-cookie"), null);
  });
});
