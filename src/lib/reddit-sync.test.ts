import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { planSyncBack, syncBackReddit } from "./reddit-sync";

describe("planSyncBack", () => {
  it("plans the two Reddit calls for the author's own post, dry-run only", () => {
    const plan = planSyncBack("abc123", "https://www.reddit.com/r/pkmntcgtrades/comments/abc123/title/", "listing-1");
    assert.equal(plan.mode, "dry-run");
    assert.equal(plan.actions.length, 2);
    const [flair, comment] = plan.actions;
    assert.equal(flair?.url, "https://oauth.reddit.com/api/selectflair");
    assert.equal(flair?.form.link, "t3_abc123");
    assert.equal(flair?.scope, "flair");
    assert.equal(comment?.url, "https://oauth.reddit.com/api/comment");
    assert.equal(comment?.form.thing_id, "t3_abc123");
    assert.equal(comment?.scope, "submit");
    assert.match(comment?.form.text ?? "", /listing-1/);
  });

  it("the executor returns the plan without posting anything", () => {
    const plan = syncBackReddit("abc123", "https://www.reddit.com/r/pkmntcgtrades/comments/abc123/title/", "listing-1");
    assert.equal(plan.mode, "dry-run");
    assert.equal(plan.actions.length, 2);
  });
});
