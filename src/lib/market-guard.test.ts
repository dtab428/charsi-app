import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { cronGuard } from "./market-guard";

describe("cronGuard", () => {
  const prev = process.env.CRON_SECRET;
  afterEach(() => {
    if (prev === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prev;
  });

  it("answers 503 while CRON_SECRET is unset, lets the right bearer through, and 401s the rest", () => {
    delete process.env.CRON_SECRET;
    assert.equal(cronGuard(new Request("https://charsi.app/api/cron/refresh-prices"))?.status, 503);

    process.env.CRON_SECRET = "s3cret";
    assert.equal(
      cronGuard(new Request("https://charsi.app/api/cron/refresh-prices", { headers: { authorization: "Bearer s3cret" } })),
      null,
    );
    assert.equal(cronGuard(new Request("https://charsi.app/api/cron/refresh-prices"))?.status, 401);
    assert.equal(
      cronGuard(new Request("https://charsi.app/api/cron/refresh-prices", { headers: { authorization: "Bearer wrong" } }))?.status,
      401,
    );
    // A shorter secret must 401, not throw — timingSafeEqual rejects unequal lengths.
    assert.equal(
      cronGuard(new Request("https://charsi.app/api/cron/refresh-prices", { headers: { authorization: "Bearer s3cre" } }))?.status,
      401,
    );
  });
});
