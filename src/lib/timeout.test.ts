import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { TimeoutError, withTimeout } from "./timeout";

// Bounded waits for the Discord bot's deferred commands. A slow or
// hanging external call must trip the deadline instead of leaving
// the user on "Thinking" (2026-12-21 /ask hang).

describe("withTimeout", () => {
  it("passes through a fast result", async () => {
    assert.equal(await withTimeout(Promise.resolve("done"), 100, "fast"), "done");
  });

  it("passes through a fast rejection", async () => {
    await assert.rejects(withTimeout(Promise.reject(new Error("boom")), 100, "fast"), /boom/);
  });

  it("rejects with a TimeoutError when the work never finishes", async () => {
    const started = Date.now();
    await assert.rejects(
      withTimeout(new Promise(() => {}), 50, "never"),
      (error: unknown) => {
        assert.ok(error instanceof TimeoutError);
        assert.equal(error.label, "never");
        assert.equal(error.ms, 50);
        assert.match(error.message, /never timed out after 50ms/);
        return true;
      },
    );
    assert.ok(Date.now() - started < 1000, "deadline tripped promptly");
  });
});
