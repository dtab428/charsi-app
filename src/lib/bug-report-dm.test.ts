import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  handleBugReportDM,
  isBareBugTrigger,
  looksLikeBugReport,
  memoryBugReportDmStore,
  stripBugTrigger,
  type BugReportDmDeps,
} from "./bug-report-dm";
import type { DiscordEmbed, DiscordSendResult } from "./discord";
import type { Ticket } from "./tickets";

// The DM bug-report flow (Dec 25): plain words, what happened,
// where, yes/no confirm, ticket filed, Dan pinged. All deps are
// fakes — no DB, no network, no Discord.

const ORIGIN = "https://charsi-app.vercel.app";
const USER = { userId: "123456789012345678", username: "tester" };

function ticket(overrides: Partial<Ticket> = {}): Ticket {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    reporterId: USER.userId,
    reporterName: USER.username,
    subject: "Bug report",
    message: "It jumps.",
    listingId: null,
    orderId: null,
    source: "discord",
    status: "open",
    assigneeId: null,
    assigneeName: null,
    createdAt: "2026-12-25T03:20:00.000Z",
    updatedAt: "2026-12-25T03:20:00.000Z",
    closedAt: null,
    replyCount: 0,
    category: "bug",
    orderSnapshot: null,
    photoUrls: [],
    ...overrides,
  };
}

function harness() {
  const store = memoryBugReportDmStore();
  const replies: { userId: string; text: string }[] = [];
  const created: Parameters<NonNullable<BugReportDmDeps["createTicket"]>>[0][] = [];
  const notified: Ticket[] = [];
  const deps: BugReportDmDeps = {
    store,
    createTicket: async (input) => {
      created.push(input);
      return ticket({ subject: input.subject, message: input.message });
    },
    notifyDan: async (filed) => {
      notified.push(filed);
      return { adminConfigured: true, dm: { configured: true, ok: true } satisfies DiscordSendResult, feedCreated: true };
    },
    sendReply: async (userId, embeds) => {
      replies.push({ userId, text: embeds.map((embed: DiscordEmbed) => embed.description ?? "").join("\n") });
      return { configured: true, ok: true } satisfies DiscordSendResult;
    },
    now: () => 1_000_000,
  };
  const dm = (text: string) => handleBugReportDM({ ...USER, text, origin: ORIGIN }, deps);
  return { store, replies, created, notified, dm, deps };
}

describe("bug-report DM intake", () => {
  it("spots bug reports and bare triggers", () => {
    assert.equal(looksLikeBugReport("hey I found a bug"), true);
    assert.equal(looksLikeBugReport("the page is broken"), true);
    assert.equal(looksLikeBugReport("WTS Espeon Gold Star $50"), false);
    assert.equal(looksLikeBugReport("what's the pop count Karen's Umbreon"), false);
    assert.equal(isBareBugTrigger("I found a bug"), true);
    assert.equal(isBareBugTrigger("report a bug"), true);
    assert.equal(isBareBugTrigger("hey there's a bug"), true);
    assert.equal(isBareBugTrigger("I found a bug on the card page"), false);
    assert.equal(stripBugTrigger("I found a bug — the card page jumps"), "the card page jumps");
    assert.equal(stripBugTrigger("the card page jumps"), "the card page jumps");
  });

  it("a non-bug DM is not handled — the gateway ignores it", async () => {
    const { dm, replies, created } = harness();
    const result = await dm("WTS Espeon Gold Star $50");
    assert.equal(result.handled, false);
    assert.equal(result.reply, null);
    assert.equal(replies.length, 0);
    assert.equal(created.length, 0);
  });

  it("a bare trigger asks what happened, then walks what → where → confirm → filed", async () => {
    const { dm, replies, created, notified } = harness();
    const first = await dm("I found a bug");
    assert.equal(first.handled, true);
    assert.match(replies[0]?.text ?? "", /what happened/);
    assert.equal(created.length, 0);

    await dm("the card page jumps when I change grades");
    assert.match(replies[1]?.text ?? "", /where did it happen/);

    await dm("the Karen's Umbreon card page, on my phone");
    assert.match(replies[2]?.text ?? "", /here's what I'll file/);
    assert.match(replies[2]?.text ?? "", /card page jumps/);
    assert.match(replies[2]?.text ?? "", /Karen's Umbreon/);
    assert.equal(created.length, 0);

    const fourth = await dm("yes");
    assert.equal(fourth.handled, true);
    assert.equal(fourth.ticket?.category, "bug");
    assert.equal(fourth.dmNotified, true);
    assert.equal(created.length, 1);
    assert.equal(created[0]?.reporterId, USER.userId);
    assert.equal(created[0]?.category, "bug");
    assert.equal(created[0]?.source, "discord");
    assert.match(created[0]?.message ?? "", /card page jumps/);
    assert.match(created[0]?.message ?? "", /Where: the Karen's Umbreon card page/);
    assert.equal(notified.length, 1);
    assert.match(replies[3]?.text ?? "", /filed/);
    assert.match(replies[3]?.text ?? "", /support\/tickets\?id=00000000-0000-4000-8000-000000000001/);
  });

  it("a first message with the bug in it skips straight to where", async () => {
    const { dm, replies } = harness();
    const result = await dm("found a bug — the bell dropdown is cut off on mobile");
    assert.equal(result.handled, true);
    assert.match(replies[0]?.text ?? "", /where did it happen/);
    const state = await dm("skip");
    assert.match(state.reply ?? "", /here's what I'll file/);
    assert.match(state.reply ?? "", /Where: not given/);
  });

  it("no at confirm drops it and files nothing; cancel mid-flow does the same", async () => {
    const { dm, created } = harness();
    await dm("I found a bug");
    await dm("the page jumps");
    await dm("the card page");
    const dropped = await dm("no");
    assert.match(dropped.reply ?? "", /dropped, nothing filed/);
    assert.equal(created.length, 0);
    assert.equal(dropped.ticket, null);

    await dm("I found a bug");
    const cancelled = await dm("cancel");
    assert.match(cancelled.reply ?? "", /dropped it, nothing filed/);
    assert.equal(created.length, 0);
  });

  it("anything but yes/no at confirm asks again without filing", async () => {
    const { dm, created } = harness();
    await dm("I found a bug");
    await dm("the page jumps");
    await dm("skip");
    const again = await dm("maybe");
    assert.match(again.reply ?? "", /just say yes to file it/);
    assert.equal(created.length, 0);
    const filed = await dm("yes");
    assert.equal(created.length, 1);
    assert.equal(filed.ticket?.category, "bug");
  });

  it("a stale half-finished report starts over", async () => {
    const { store, dm, replies } = harness();
    await dm("I found a bug");
    await dm("the page jumps");
    // 31 minutes later the half-finished report is stale.
    store.set(USER.userId, { step: "awaiting_where", description: "the page jumps", where: null, updatedAt: 1_000_000 - 31 * 60 * 1000 });
    const result = await handleBugReportDM(
      { ...USER, text: "the card page", origin: ORIGIN },
      { store, sendReply: async (userId, embeds: DiscordEmbed[]) => {
        replies.push({ userId, text: embeds.map((embed) => embed.description ?? "").join("\n") });
        return { configured: true, ok: true } satisfies DiscordSendResult;
      }, now: () => 1_000_000 },
    );
    // "the card page" is not a bug report on its own — nothing happens.
    assert.equal(result.handled, false);
  });

  it("a failed file gets an honest reply, not a silent drop", async () => {
    const { dm, deps } = harness();
    deps.createTicket = async () => {
      throw new Error("db down");
    };
    await dm("I found a bug");
    await dm("the page jumps");
    await dm("skip");
    const result = await dm("yes");
    assert.equal(result.ticket, null);
    assert.match(result.reply ?? "", /didn't save/);
  });
});
