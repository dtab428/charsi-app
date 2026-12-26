import assert from "node:assert/strict";
import { test } from "node:test";
import { ebaySoldItemUrl } from "./ebay-links";

// eBay sold-item links must always carry ?nordt=true (Dan Dec 25
// ~7:56pm): without it eBay redirects a sold /itm/ link to an
// active listing. Only /itm/ links are touched; anything else passes
// through, and nordt is never duplicated.

test("bare itm URL gains ?nordt=true", () => {
  assert.equal(ebaySoldItemUrl("https://www.ebay.com/itm/287767824503"), "https://www.ebay.com/itm/287767824503?nordt=true");
});

test("itm URL with existing query params gains &nordt=true", () => {
  assert.equal(
    ebaySoldItemUrl("https://www.ebay.com/itm/287767824503?hash=item1234567890"),
    "https://www.ebay.com/itm/287767824503?hash=item1234567890&nordt=true",
  );
});

test("itm URL already carrying nordt is returned untouched", () => {
  assert.equal(
    ebaySoldItemUrl("https://www.ebay.com/itm/287767824503?nordt=true"),
    "https://www.ebay.com/itm/287767824503?nordt=true",
  );
  assert.equal(
    ebaySoldItemUrl("https://www.ebay.com/itm/287767824503?hash=item1234567890&nordt=true"),
    "https://www.ebay.com/itm/287767824503?hash=item1234567890&nordt=true",
  );
});

test("non-itm eBay URLs are untouched", () => {
  const search = "https://www.ebay.com/sch/183454/i.html?_nkw=dark+dragonite&LH_Sold=1";
  assert.equal(ebaySoldItemUrl(search), search);
  const home = "https://www.ebay.com/";
  assert.equal(ebaySoldItemUrl(home), home);
});

test("non-eBay URLs are untouched", () => {
  const aggregator = "https://cardtrack.example/sales/123";
  assert.equal(ebaySoldItemUrl(aggregator), aggregator);
  const goldin = "https://goldin.co/item/123";
  assert.equal(ebaySoldItemUrl(goldin), goldin);
});

test("null, undefined and empty stay null", () => {
  assert.equal(ebaySoldItemUrl(null), null);
  assert.equal(ebaySoldItemUrl(undefined), null);
  assert.equal(ebaySoldItemUrl(""), null);
});

test("unparseable input is returned unchanged", () => {
  assert.equal(ebaySoldItemUrl("not a url"), "not a url");
});
