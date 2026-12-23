import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { getGuildMemberRoleNames, getGuildMemberRoles } from "./discord";
import {
  bestRoleBadge,
  getRoleBadgesForSellers,
  getUserRoleBadges,
  isRoleBadgeTier,
  listRoleBadgeMappings,
  refreshRoleBadgesIfStale,
  roleBadgeDisplay,
  roleBadgeLabel,
  roleBadgeLine,
  resolveRoleBadgeTier,
  syncRoleBadgesForUser,
  tierFromRoleName,
  tierLabel,
  type DiscordRole,
  type RoleBadge,
  type RoleBadgeMapping,
} from "./role-badges";

// Discord server seller-role badges (spec §30 Half 3): a role badge is
// a real Discord property — the server sets the role, Charsi reads the
// member's roles and shows the tier, labeled by source server. Pure
// mapping + display; the Discord read is mocked fetch; the DB reads
// degrade to [] with no DATABASE_URL (no live DB in tests).

const GUILD = "1169678288780804176";
const USER = "80351110224678912";

function role(id: string, name: string): DiscordRole {
  return { id, name };
}

function mapping(roleId: string, tier: RoleBadgeMapping["tier"]): RoleBadgeMapping {
  return { guildId: GUILD, roleId, roleName: "Mapped", tier };
}

function badge(overrides: Partial<RoleBadge> = {}): RoleBadge {
  return {
    userId: USER,
    guildId: GUILD,
    serverName: "dan's server 2",
    tier: "gold",
    roleId: "111111111111111111",
    roleName: "Gold Seller",
    checkedAt: new Date("2026-12-23T00:00:00.000Z"),
    ...overrides,
  };
}

describe("tierFromRoleName", () => {
  it("maps Gold/Silver/Bronze Seller by name, case-insensitive", () => {
    assert.equal(tierFromRoleName("Gold Seller"), "gold");
    assert.equal(tierFromRoleName("SILVER seller"), "silver");
    assert.equal(tierFromRoleName("bronze Seller"), "bronze");
    assert.equal(tierFromRoleName("Gold Trader"), "gold");
  });

  it("needs a seller word — a bare tier word is not a seller tier", () => {
    assert.equal(tierFromRoleName("Gold"), null);
    assert.equal(tierFromRoleName("Silver"), null);
    assert.equal(tierFromRoleName("Bronze Member"), null);
    assert.equal(tierFromRoleName("Nitro Gold"), null);
  });

  it("needs a tier word — a bare Seller role has no tier", () => {
    assert.equal(tierFromRoleName("Seller"), null);
    assert.equal(tierFromRoleName("Verified Trader"), null);
    assert.equal(tierFromRoleName("Mod"), null);
  });

  it("gold wins when a name carries two tier words", () => {
    assert.equal(tierFromRoleName("Gold Silver Sellers"), "gold");
    assert.equal(tierFromRoleName("Silver Bronze Seller"), "silver");
  });
});

describe("resolveRoleBadgeTier", () => {
  it("an explicit mapping by role id wins over the name", () => {
    const mappings = [mapping("111111111111111111", "bronze")];
    assert.equal(resolveRoleBadgeTier(role("111111111111111111", "Gold Seller"), mappings), "bronze");
  });

  it("falls back to the name when no mapping matches the id", () => {
    assert.equal(resolveRoleBadgeTier(role("222222222222222222", "Gold Seller"), [mapping("111111111111111111", "bronze")]), "gold");
    assert.equal(resolveRoleBadgeTier(role("222222222222222222", "Gold Seller"), []), "gold");
  });

  it("an explicit mapping gives a tier to a name the fallback would miss", () => {
    const mappings = [mapping("333333333333333333", "silver")];
    assert.equal(resolveRoleBadgeTier(role("333333333333333333", "Trusted III"), mappings), "silver");
  });

  it("returns null for a role that is neither mapped nor seller-tiered", () => {
    assert.equal(resolveRoleBadgeTier(role("444444444444444444", "Member"), []), null);
  });
});

describe("bestRoleBadge", () => {
  it("picks the highest tier when a member holds several", () => {
    const best = bestRoleBadge(
      [role("1", "Bronze Seller"), role("2", "Gold Seller"), role("3", "Silver Seller")],
      [],
    );
    assert.deepEqual(best, { tier: "gold", roleId: "2", roleName: "Gold Seller" });
  });

  it("ignores non-seller roles and returns null when none map", () => {
    assert.equal(bestRoleBadge([role("1", "Member"), role("2", "Mod")], []), null);
    assert.equal(bestRoleBadge([], []), null);
  });

  it("an explicit mapping can promote a plain-named role above a name match", () => {
    const best = bestRoleBadge(
      [role("1", "Silver Seller"), role("2", "Top Trader")],
      [mapping("2", "gold")],
    );
    assert.deepEqual(best, { tier: "gold", roleId: "2", roleName: "Top Trader" });
  });
});

describe("role badge display", () => {
  it("labels the badge by tier and source server", () => {
    assert.equal(roleBadgeLabel(badge()), "◆ Gold seller · dan's server 2");
    assert.equal(roleBadgeLabel(badge({ tier: "silver", serverName: "LowPopping" })), "◆ Silver seller · LowPopping");
    assert.equal(roleBadgeLabel(badge({ tier: "bronze", serverName: "" })), "◆ Bronze seller · Discord server");
  });

  it("the line names the role and says it is earned, never sold", () => {
    const line = roleBadgeLine(badge());
    assert.match(line, /dan's server 2/);
    assert.match(line, /Gold Seller/);
    assert.match(line, /never sold/);
  });

  it("roleBadgeDisplay gives the { label, line } pair the listing takes", () => {
    assert.deepEqual(roleBadgeDisplay(badge()), {
      label: "◆ Gold seller · dan's server 2",
      line: `◆ Gold seller · dan's server 2 — Discord role "Gold Seller". Earned standing from that server, never sold.`,
    });
  });

  it("tierLabel and isRoleBadgeTier agree on the three tiers", () => {
    assert.equal(tierLabel("gold"), "Gold");
    assert.equal(tierLabel("silver"), "Silver");
    assert.equal(tierLabel("bronze"), "Bronze");
    assert.equal(isRoleBadgeTier("gold"), true);
    assert.equal(isRoleBadgeTier("platinum"), false);
    assert.equal(isRoleBadgeTier(null), false);
  });
});

describe("getGuildMemberRoles", () => {
  const realFetch = globalThis.fetch;
  let memberPayload: unknown = { user: { id: USER }, roles: ["111111111111111111", "999999999999999999"] };
  const rolesPayload: unknown = [
    { id: "111111111111111111", name: "Gold Seller" },
    { id: "222222222222222222", name: "Member" },
  ];
  let status = 200;
  let calls: string[] = [];

  before(() => {
    globalThis.fetch = (async (url: string) => {
      calls.push(String(url));
      const body = String(url).endsWith("/roles") ? rolesPayload : memberPayload;
      return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
    }) as unknown as typeof fetch;
  });

  after(() => {
    globalThis.fetch = realFetch;
    delete process.env.DISCORD_BOT_TOKEN;
  });

  it("returns null without a token and never fetches", async () => {
    delete process.env.DISCORD_BOT_TOKEN;
    calls = [];
    assert.equal(await getGuildMemberRoles(GUILD, USER), null);
    assert.equal(calls.length, 0);
  });

  it("returns null on bad ids without fetching", async () => {
    process.env.DISCORD_BOT_TOKEN = "test-token";
    calls = [];
    assert.equal(await getGuildMemberRoles("not-a-snowflake", USER), null);
    assert.equal(await getGuildMemberRoles(GUILD, "x"), null);
    assert.equal(calls.length, 0);
  });

  it("returns the member's roles as id + name pairs, dropping unknown ids", async () => {
    process.env.DISCORD_BOT_TOKEN = "test-token";
    status = 200;
    calls = [];
    assert.deepEqual(await getGuildMemberRoles(GUILD, USER), [{ id: "111111111111111111", name: "Gold Seller" }]);
    assert.deepEqual(calls, [
      `https://discord.com/api/v10/guilds/${GUILD}/members/${USER}`,
      `https://discord.com/api/v10/guilds/${GUILD}/roles`,
    ]);
  });

  it("returns an empty list when the member holds no roles", async () => {
    process.env.DISCORD_BOT_TOKEN = "test-token";
    memberPayload = { user: { id: USER }, roles: [] };
    assert.deepEqual(await getGuildMemberRoles(GUILD, USER), []);
    memberPayload = { user: { id: USER }, roles: ["111111111111111111", "999999999999999999"] };
  });

  it("returns null when Discord answers non-ok", async () => {
    process.env.DISCORD_BOT_TOKEN = "test-token";
    status = 403;
    assert.equal(await getGuildMemberRoles(GUILD, USER), null);
    status = 200;
  });

  it("getGuildMemberRoleNames folds null and pairs down to names", async () => {
    process.env.DISCORD_BOT_TOKEN = "test-token";
    status = 200;
    assert.deepEqual(await getGuildMemberRoleNames(GUILD, USER), ["Gold Seller"]);
    status = 403;
    assert.deepEqual(await getGuildMemberRoleNames(GUILD, USER), []);
    status = 200;
  });
});

describe("role badge DB reads without a database", () => {
  it("the getters report no database (callers show the setup notice)", async () => {
    delete process.env.DATABASE_URL;
    await assert.rejects(() => getUserRoleBadges(USER), /database/i);
    await assert.rejects(() => listRoleBadgeMappings(GUILD), /database/i);
    await assert.rejects(() => getRoleBadgesForSellers([USER]), /database/i);
  });

  it("the sync and refresh funnels never throw — they return the empty snapshot", async () => {
    delete process.env.DATABASE_URL;
    assert.deepEqual(await syncRoleBadgesForUser(USER), []);
    assert.deepEqual(await refreshRoleBadgesIfStale(USER), []);
  });
});
