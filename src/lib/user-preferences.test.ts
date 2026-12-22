import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DatabaseUnavailableError } from "./db";
import { getAnnounceSellerName } from "./user-preferences";

// Sales-announcement consent (slice 10): reads degrade to false
// when migration 017 is not applied, and a missing database is a
// setup error the caller handles — never a silent opt-in.

describe("getAnnounceSellerName", () => {
  it("without a database configured, the read is a setup error, not a default", async () => {
    delete process.env.DATABASE_URL;
    await assert.rejects(() => getAnnounceSellerName("111111111111111111"), DatabaseUnavailableError);
  });
});
