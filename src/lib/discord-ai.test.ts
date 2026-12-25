import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AI_TOOL_DECLARATIONS, executeAiTool, runGeneralAsk, type GeneralAskResult } from "./discord-ai";

// General AI (Dan, Dec 25 ~00:05am): Gemini + function calling over
// Charsi's own data. The model is injected (mocked generate), so no
// test calls Gemini; the tool executors are injected too, except for
// the PSA guard test, which asserts on the real tool set.

const SELLER = {
  userId: "user-1",
  sellerName: "Vexius",
  sellerAvatar: null,
  channelId: "1584680973507891260",
  guildId: "1169678288780804176",
  messageId: "msg-1",
};

describe("AI_TOOL_DECLARATIONS", () => {
  it("has no PSA Cert tool and no cert parameter anywhere", () => {
    const text = JSON.stringify(AI_TOOL_DECLARATIONS).toLowerCase();
    assert.doesNotMatch(text, /psa.?cert|certnumber|cert_number|slab photo|psa api/);
    assert.equal(AI_TOOL_DECLARATIONS.some((d) => d.name === "get_pop_count"), true);
  });

  it("declares the seven tools, own-data searches first", () => {
    const names = AI_TOOL_DECLARATIONS.map((d) => d.name);
    assert.deepEqual(names, [
      "search_charsi_listings",
      "search_ebay_listings",
      "get_price_estimate",
      "get_last_sold",
      "get_pop_count",
      "get_card_detail",
      "create_draft_listing",
    ]);
  });
});

describe("runGeneralAsk", () => {
  it("runs the tool loop: model calls get_pop_count, tool answers, model answers", async () => {
    const seenContents: unknown[] = [];
    let calls = 0;
    const result = (await runGeneralAsk("what's the pop count on Karen's Umbreon PSA 8?", "user-1", SELLER, {
      generate: async (contents) => {
        seenContents.push(contents);
        calls += 1;
        if (calls === 1) {
          return { ok: true, text: null, calls: [{ name: "get_pop_count", args: { card: "Karen's Umbreon", grade: "PSA 8" } }] };
        }
        return { ok: true, text: "There are 42 PSA 8 copies graded.", calls: [] };
      },
      executeTool: async (name, args) => {
        assert.equal(name, "get_pop_count");
        assert.equal(args.card, "Karen's Umbreon");
        return { card: "Karen's Umbreon", grader: "PSA", report: { totalGraded: 1200, grades: [["8", 42]] } };
      },
    })) as GeneralAskResult;
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.match(result.text, /42 PSA 8/);
      assert.deepEqual(result.toolsUsed, ["get_pop_count"]);
    }
    // The tool result reached the model as a function response in the third content entry.
    const secondTurn = seenContents[1] as { role: string; parts: { functionResponse?: { name: string } }[] }[];
    assert.equal(secondTurn[2]?.parts[0]?.functionResponse?.name, "get_pop_count");
  });

  it("stops after the tool-round cap instead of looping forever", async () => {
    let calls = 0;
    const result = (await runGeneralAsk("what's a good price for Charizard?", "user-1", SELLER, {
      generate: async () => {
        calls += 1;
        return { ok: true, text: null, calls: [{ name: "get_price_estimate", args: { card: "Charizard" } }] };
      },
      executeTool: async () => ({ card: "Charizard", charsiSales: null, charsiListings: [], ebay: null }),
    })) as GeneralAskResult;
    assert.equal(calls, 3);
    assert.equal(result.ok, false);
  });

  it("degrades to missing-key when Gemini has no key", async () => {
    const result = (await runGeneralAsk("hello", "user-1", SELLER, {
      generate: async () => ({ ok: false, reason: "missing-key" }),
    })) as GeneralAskResult;
    assert.deepEqual(result, { kind: "general", ok: false, reason: "missing-key" });
  });

  it("routes favorite intents to the deterministic path, never to the model", async () => {
    let generated = false;
    // An unmatched card returns favorite-ambiguous before any store
    // write, so this runs with no database at all.
    const result = await runGeneralAsk("favorite not a real card xyz", "user-1", SELLER, {
      generate: async () => {
        generated = true;
        return { ok: true, text: "x", calls: [] };
      },
    });
    // runAsk handles the favorite — no model call, and the result is
    // a BotAskResult (no "kind" field), formatted by buildAskBody.
    assert.equal(generated, false);
    assert.equal("kind" in result, false);
  });

  it("never sends PSA Cert data to the model: the prompt carries only the question, no lookup payload", async () => {
    let prompt = "";
    await runGeneralAsk("cert 12345678", "user-1", SELLER, {
      generate: async (contents) => {
        prompt = JSON.stringify(contents);
        return { ok: true, text: "Cert lookups need the PSA key.", calls: [] };
      },
    });
    assert.doesNotMatch(prompt, /totalGraded|psacard\.com\/publicapi|slabImage|certNumber/i);
    // And the voice instruction is in there too (Dan, Dec 25 ~01:30am):
    // talk like a person in a Discord chat, not a help page.
    assert.match(prompt, /like a person in a Discord chat/i);
  });
});

describe("executeAiTool create_draft_listing", () => {
  it("refuses without a seller", async () => {
    const result = await executeAiTool("create_draft_listing", { card: "Karen's Umbreon", price: "$500" }, null);
    assert.match(String(result.error ?? ""), /without knowing who you are/);
  });
});
