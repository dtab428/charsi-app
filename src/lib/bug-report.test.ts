import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildBugReportDMComponents,
  buildBugReportDMEmbed,
  buildBugTicketMessage,
  bugTicketSubject,
  notifyDanOfBugReport,
  parseBugWhere,
  type NotifyDanOfBugReportResult,
} from "./bug-report";
import type { EmitInput, EmitResult } from "./notifications";
import type { DiscordComponent, DiscordEmbed, DiscordSendResult } from "./discord";
import type { Ticket } from "./tickets";

// Bug reports (Dec 25): a ticket with category "bug", same store,
// Dan pinged by DM + feed. Pure builders + the notify fan-out with
// injected fakes — no DB, no network.

const TICKET: Ticket = {
  id: "00000000-0000-4000-8000-000000000001",
  reporterId: "123456789012345678",
  reporterName: "tester",
  subject: "Bug report — the card page",
  message: "The card page jumps when I change grades.\n\nWhere: the card page",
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
};

function withAdmin(adminId: string | undefined, run: () => Promise<void>): Promise<void> {
  const saved = process.env.ADMIN_DISCORD_USER_ID;
  if (adminId === undefined) delete process.env.ADMIN_DISCORD_USER_ID;
  else process.env.ADMIN_DISCORD_USER_ID = adminId;
  return run().finally(() => {
    if (saved === undefined) delete process.env.ADMIN_DISCORD_USER_ID;
    else process.env.ADMIN_DISCORD_USER_ID = saved;
  });
}

describe("bug reports", () => {
  it("parses the where — trimmed, capped at 200, null when blank", () => {
    assert.equal(parseBugWhere("  the card page  "), "the card page");
    assert.equal(parseBugWhere(""), null);
    assert.equal(parseBugWhere("   "), null);
    assert.equal(parseBugWhere(null), null);
    assert.equal(parseBugWhere(42), null);
    assert.equal(parseBugWhere("x".repeat(250))?.length, 200);
  });

  it("subjects and messages carry the where", () => {
    assert.equal(bugTicketSubject("the card page"), "Bug report — the card page");
    assert.equal(bugTicketSubject(null), "Bug report");
    assert.equal(buildBugTicketMessage("It jumps.", "the card page"), "It jumps.\n\nWhere: the card page");
    assert.equal(buildBugTicketMessage("It jumps.", null), "It jumps.");
  });

  it("Dan's DM embed is short, human, and links the ticket", () => {
    const embed = buildBugReportDMEmbed(TICKET, "https://charsi-app.vercel.app");
    assert.equal(embed.title, "Bug report on Charsi");
    assert.match(embed.description ?? "", /tester found something broken/);
    assert.match(embed.description ?? "", /card page jumps/);
    assert.equal(embed.url, "https://charsi-app.vercel.app/support/tickets?id=00000000-0000-4000-8000-000000000001");
    const components = buildBugReportDMComponents(TICKET, "https://charsi-app.vercel.app");
    const button = components[0]?.components?.[0];
    assert.equal(button?.label, "View ticket on Charsi");
    assert.equal(button?.url, "https://charsi-app.vercel.app/support/tickets?id=00000000-0000-4000-8000-000000000001");
  });

  it("notifyDanOfBugReport pings Dan by DM and writes his feed row — once, not twice", async () => {
    await withAdmin("148966559056920577", async () => {
      const dms: { userId: string; embeds: DiscordEmbed[]; components?: DiscordComponent[] }[] = [];
      const emits: EmitInput[] = [];
      const result: NotifyDanOfBugReportResult = await notifyDanOfBugReport(TICKET, "https://charsi-app.vercel.app", {
        sendDm: async (userId, embeds, components) => {
          dms.push({ userId, embeds, components });
          return { configured: true, ok: true } satisfies DiscordSendResult;
        },
        emit: async (input) => {
          emits.push(input);
          return { created: true, delivered: { discordDm: false, email: false } } satisfies EmitResult;
        },
      });
      assert.equal(result.adminConfigured, true);
      assert.equal(result.dm?.ok, true);
      assert.equal(result.feedCreated, true);
      assert.equal(dms.length, 1);
      assert.equal(dms[0]?.userId, "148966559056920577");
      assert.equal(emits.length, 1);
      assert.equal(emits[0]?.userId, "148966559056920577");
      assert.equal(emits[0]?.type, "ticket_created");
      assert.equal(emits[0]?.refType, "ticket");
      assert.equal(emits[0]?.refId, TICKET.id);
      assert.match(emits[0]?.link ?? "", /\/support\/tickets\?id=00000000-0000-4000-8000-000000000001/);
      // The feed emit skips its own Discord fan-out — the human DM
      // above is the one Dan gets, so he is never pinged twice.
      assert.deepEqual(emits[0]?.skipChannels, ["discord"]);
    });
  });

  it("notifyDanOfBugReport sends nothing when no admin is configured", async () => {
    await withAdmin(undefined, async () => {
      let called = 0;
      const result = await notifyDanOfBugReport(TICKET, "https://charsi-app.vercel.app", {
        sendDm: async () => {
          called += 1;
          return { configured: true, ok: true };
        },
        emit: async () => {
          called += 1;
          return { created: true, delivered: { discordDm: false, email: false } };
        },
      });
      assert.deepEqual(result, { adminConfigured: false, dm: null, feedCreated: false });
      assert.equal(called, 0);
    });
  });

  it("a failed DM still leaves the feed row, and a failed emit still sends the DM", async () => {
    await withAdmin("148966559056920577", async () => {
      const failedDm = await notifyDanOfBugReport(TICKET, "https://charsi-app.vercel.app", {
        sendDm: async () => ({ configured: true, ok: false, error: "Discord would not let the bot DM this user (DMs closed or the bot blocked)." }),
        emit: async () => ({ created: true, delivered: { discordDm: false, email: false } }),
      });
      assert.equal(failedDm.dm?.ok, false);
      assert.equal(failedDm.feedCreated, true);
      const failedEmit = await notifyDanOfBugReport(TICKET, "https://charsi-app.vercel.app", {
        sendDm: async () => ({ configured: true, ok: true }),
        emit: async () => {
          throw new Error("db down");
        },
      });
      assert.equal(failedEmit.dm?.ok, true);
      assert.equal(failedEmit.feedCreated, false);
    });
  });
});
