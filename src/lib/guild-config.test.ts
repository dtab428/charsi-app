import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import {
  AlreadyEnlistedError,
  BOT_INSTALL_PERMISSIONS,
  DISCORD_APP_ID,
  TEST_SERVER_GUILD_ID,
  alreadyEnlistedLine,
  billingLabel,
  botInstallUrl,
  buildEnlistment,
  canManageServer,
  detectCategoriesFromChannels,
  enlistDateLabel,
  enlistServer,
  getGuildConfig,
  mergeBranding,
  NotServerMemberError,
  pilotDaysRemaining,
  pilotEndsAt,
  resolveCategories,
  resolveStorefrontIconUrl,
  sanitizeBranding,
  serverInitial,
  storefrontStyle,
  testServerDefault,
  type GuildConfig,
} from "./guild-config";
import { DatabaseUnavailableError, dbConfigured } from "./db";

// Slice 11 — per-server storefronts (spec §16.3, §19.3, §26 A). Pure
// helpers run always; anything needing Postgres skips cleanly without
// DATABASE_URL, the same rule as the other store suites. Discord reads
// are mocked via global fetch; no bot token is ever needed.

const HAS_DB = dbConfigured();

function config(overrides: Partial<GuildConfig> = {}): GuildConfig {
  return {
    ...testServerDefault(),
    guildId: "123456789012345678",
    name: "Test Server",
    ownerId: "111111111111111111",
    categories: [],
    categoriesSource: "auto",
    billingStatus: "pilot",
    pilotStartedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("botInstallUrl", () => {
  it("points at the Charsi app with bot + applications.commands and Read Message History", () => {
    const url = new URL(botInstallUrl());
    assert.equal(url.hostname, "discord.com");
    assert.equal(url.pathname, "/oauth2/authorize");
    assert.equal(url.searchParams.get("client_id"), DISCORD_APP_ID);
    assert.equal(url.searchParams.get("client_id"), "1572637928260374538");
    assert.equal(url.searchParams.get("scope"), "bot applications.commands");
    assert.equal(url.searchParams.get("permissions"), String(BOT_INSTALL_PERMISSIONS));
    assert.equal(url.searchParams.get("permissions"), "19456");
  });

  it("preselects the guild when one is given", () => {
    const url = new URL(botInstallUrl("123456789012345678"));
    assert.equal(url.searchParams.get("guild_id"), "123456789012345678");
    assert.equal(url.searchParams.get("disable_guild_select"), "true");
  });
});

describe("sanitizeBranding", () => {
  it("keeps valid hex colors (lowercased) and https URLs, drops everything else", () => {
    assert.deepEqual(
      sanitizeBranding({
        primaryColor: "#D4A574",
        accentColor: "not-a-color",
        bannerUrl: "https://cdn.discordapp.com/banners/1/abc.png",
        iconUrl: "http://example.com/icon.png",
        theme: "dark",
      }),
      { bannerUrl: "https://cdn.discordapp.com/banners/1/abc.png", iconUrl: null, primaryColor: "#d4a574", accentColor: null, theme: "dark" },
    );
  });

  it("drops javascript: URLs and invalid themes", () => {
    assert.deepEqual(sanitizeBranding({ bannerUrl: "javascript:alert(1)", theme: "neon" }), {
      bannerUrl: null,
      iconUrl: null,
      primaryColor: null,
      accentColor: null,
      theme: null,
    });
  });

  it("accepts snake_case keys too", () => {
    const clean = sanitizeBranding({ primary_color: "#112233", banner_url: "https://example.com/b.png" });
    assert.equal(clean.primaryColor, "#112233");
    assert.equal(clean.bannerUrl, "https://example.com/b.png");
  });
});

describe("mergeBranding", () => {
  it("replaces provided keys and keeps absent ones", () => {
    const existing = { bannerUrl: "https://example.com/old.png", iconUrl: null, primaryColor: "#111111", accentColor: null, theme: "dark" as const };
    const merged = mergeBranding(existing, { primaryColor: "#222222" });
    assert.equal(merged.primaryColor, "#222222");
    assert.equal(merged.bannerUrl, "https://example.com/old.png");
    assert.equal(merged.theme, "dark");
  });
});

describe("detectCategoriesFromChannels", () => {
  it("detects Pokémon, Magic and Yu-Gi-Oh! from channel names", () => {
    assert.deepEqual(
      detectCategoriesFromChannels([{ name: "pokemon-sell-graded" }, { name: "mtg-trades" }, { name: "yugioh-buy" }, { name: "general" }]),
      ["pokemon", "magic", "yugioh"],
    );
  });

  it("ignores generic trade channel names and dedupes", () => {
    assert.deepEqual(detectCategoriesFromChannels([{ name: "sell-graded" }, { name: "sell-raw" }, { name: "chat-buy-sell-trade" }]), []);
    assert.deepEqual(detectCategoriesFromChannels([{ name: "pokemon-chat" }, { name: "pokemon-sales" }]), ["pokemon"]);
  });
});

describe("resolveCategories", () => {
  it("declared categories win over auto-detected ones", () => {
    const declared = config({ categories: ["magic"], categoriesSource: "declared" });
    assert.deepEqual(resolveCategories(declared, ["pokemon"]), ["magic"]);
  });

  it("auto-detected categories apply when nothing was declared", () => {
    assert.deepEqual(resolveCategories(config(), ["pokemon", "magic"]), ["pokemon", "magic"]);
  });

  it("falls back to Pokémon, the default vertical's category", () => {
    assert.deepEqual(resolveCategories(config()), ["pokemon"]);
  });
});

describe("storefrontStyle", () => {
  it("emits CSS variables only for colors that are set", () => {
    assert.deepEqual(storefrontStyle({ bannerUrl: null, iconUrl: null, primaryColor: "#d4a574", accentColor: null, theme: null }), {
      "--store-primary": "#d4a574",
    });
    assert.deepEqual(storefrontStyle({ bannerUrl: null, iconUrl: null, primaryColor: null, accentColor: null, theme: null }), {});
  });
});

describe("serverInitial", () => {
  it("takes the first letter or digit, uppercased, or ? when there is none", () => {
    assert.equal(serverInitial("dan's server 2"), "D");
    assert.equal(serverInitial("  9lives"), "9");
    assert.equal(serverInitial("!!!"), "?");
    assert.equal(serverInitial(""), "?");
  });
});

describe("resolveStorefrontIconUrl (fetch mocked, no DB)", () => {
  const realFetch = globalThis.fetch;
  let icon: string | null = "abc123";
  let status = 200;
  let calls: string[] = [];

  before(() => {
    process.env.DISCORD_BOT_TOKEN = "test-token";
    globalThis.fetch = (async (url: string) => {
      calls.push(String(url));
      return { ok: status >= 200 && status < 300, status, json: async () => ({ id: "123456789012345678", name: "Test Server", icon, owner_id: "111111111111111111" }) } as unknown as Response;
    }) as unknown as typeof fetch;
  });

  after(() => {
    globalThis.fetch = realFetch;
    delete process.env.DISCORD_BOT_TOKEN;
  });

  it("prefers the live Discord avatar over a custom branding icon", async () => {
    icon = "abc123";
    status = 200;
    calls = [];
    const branded = config({ branding: { bannerUrl: null, iconUrl: "https://example.com/custom.png", primaryColor: null, accentColor: null, theme: null } });
    assert.equal(await resolveStorefrontIconUrl(branded), "https://cdn.discordapp.com/icons/123456789012345678/abc123.png?size=128");
    assert.equal(calls[0], "https://discord.com/api/v10/guilds/123456789012345678");
  });

  it("falls back to the server's real Discord guild icon", async () => {
    icon = "abc123";
    status = 200;
    calls = [];
    assert.equal(await resolveStorefrontIconUrl(config()), "https://cdn.discordapp.com/icons/123456789012345678/abc123.png?size=128");
    assert.equal(calls[0], "https://discord.com/api/v10/guilds/123456789012345678");
  });

  it("uses the custom branding icon only when the server has no Discord avatar", async () => {
    icon = null;
    status = 200;
    const branded = config({ branding: { bannerUrl: null, iconUrl: "https://example.com/custom.png", primaryColor: null, accentColor: null, theme: null } });
    assert.equal(await resolveStorefrontIconUrl(branded), "https://example.com/custom.png");
  });

  it("ignores a stale enlistment snapshot once the guild read proves there is no avatar", async () => {
    icon = null;
    status = 200;
    const snapshot = config({ branding: { bannerUrl: null, iconUrl: "https://cdn.discordapp.com/icons/123456789012345678/oldhash.png", primaryColor: null, accentColor: null, theme: null } });
    assert.equal(await resolveStorefrontIconUrl(snapshot), null);
  });

  it("keeps the branding icon when the Discord read itself fails", async () => {
    status = 404;
    const branded = config({ branding: { bannerUrl: null, iconUrl: "https://cdn.discordapp.com/icons/123456789012345678/abc123.png?size=128", primaryColor: null, accentColor: null, theme: null } });
    assert.equal(await resolveStorefrontIconUrl(branded), "https://cdn.discordapp.com/icons/123456789012345678/abc123.png?size=128");
    status = 200;
  });

  it("returns null when the guild has no icon and no branding icon was set", async () => {
    icon = null;
    status = 200;
    assert.equal(await resolveStorefrontIconUrl(config()), null);
  });

  it("returns null when the Discord read fails", async () => {
    status = 404;
    assert.equal(await resolveStorefrontIconUrl(config()), null);
    status = 200;
  });
});

describe("billing — free 30-day pilot, then $19/mo + 2% (seller pays)", () => {
  it("pilot ends 30 days after it starts", () => {
    const ends = pilotEndsAt(config());
    assert.equal(ends?.toISOString(), "2026-12-31T00:00:00.000Z");
    assert.equal(pilotEndsAt(config({ billingStatus: "active" })), null);
  });

  it("counts whole days remaining, 0 once ended", () => {
    assert.equal(pilotDaysRemaining(config(), new Date("2026-12-15T12:00:00.000Z")), 16);
    assert.equal(pilotDaysRemaining(config(), new Date("2027-01-05T00:00:00.000Z")), 0);
    assert.equal(pilotDaysRemaining(config({ billingStatus: "active" })), null);
  });

  it("labels the pilot with days left and the paid tiers plainly", () => {
    assert.equal(billingLabel(config(), new Date("2026-12-15T12:00:00.000Z")), "Free 30-day pilot — 16 days left, then $19/mo + 2% per sale (seller pays)");
    assert.equal(billingLabel(config({ billingStatus: "active" })), "Active — $19/mo + 2% per sale (seller pays, ~5% total with Stripe)");
    assert.equal(billingLabel(config({ billingStatus: "past_due" })), "Past due — update billing to keep the storefront live");
  });
});

describe("buildEnlistment", () => {
  it("declared categories win; detected ones are stored when nothing is declared", () => {
    const declared = buildEnlistment({
      guildId: "123456789012345678",
      ownerId: "111111111111111111",
      categories: ["magic"],
      guildIcon: null,
      detectedCategories: ["pokemon"],
    });
    assert.deepEqual(declared.categories, ["magic"]);
    assert.equal(declared.categoriesSource, "declared");
    const detected = buildEnlistment({
      guildId: "123456789012345678",
      ownerId: "111111111111111111",
      guildIcon: null,
      detectedCategories: ["pokemon"],
    });
    assert.deepEqual(detected.categories, ["pokemon"]);
    assert.equal(detected.categoriesSource, "auto");
  });

  it("a first enlistment starts the pilot; an enabled row keeps its billing (a removed row re-enlists fresh — enlistServer passes no existing billing for it)", () => {
    const first = buildEnlistment({ guildId: "123456789012345678", ownerId: "111111111111111111", guildIcon: null, detectedCategories: [] });
    assert.equal(first.billingStatus, "pilot");
    assert.ok(first.pilotStartedAt);
    const again = buildEnlistment({
      guildId: "123456789012345678",
      ownerId: "111111111111111111",
      existing: config({ billingStatus: "active", pilotStartedAt: null }),
      guildIcon: null,
      detectedCategories: [],
    });
    assert.equal(again.billingStatus, "active");
    assert.equal(again.pilotStartedAt, null);
  });

  it("the guild icon becomes the storefront icon unless branding sets one", () => {
    const withIcon = buildEnlistment({ guildId: "123456789012345678", ownerId: "111111111111111111", guildIcon: "abc123", detectedCategories: [] });
    assert.equal(withIcon.branding.iconUrl, "https://cdn.discordapp.com/icons/123456789012345678/abc123.png?size=128");
    const branded = buildEnlistment({
      guildId: "123456789012345678",
      ownerId: "111111111111111111",
      branding: { iconUrl: "https://example.com/icon.png" },
      guildIcon: "abc123",
      detectedCategories: [],
    });
    assert.equal(branded.branding.iconUrl, "https://example.com/icon.png");
  });
});

describe("canManageServer (Dec 25 final model: ONLY the stakeholder manages)", () => {
  it("the stakeholder can; a staff-role member cannot; anyone else cannot; no stakeholder means no one can", () => {
    const owned = config({ roleGating: { staffRoleIds: ["999999999999999999"], verifiedSellerRoleId: null, canListRoleIds: [] } });
    assert.equal(canManageServer("111111111111111111", owned, null), true);
    assert.equal(canManageServer("111111111111111111", owned, ["999999999999999999"]), true);
    assert.equal(canManageServer("222222222222222222", owned, ["999999999999999999"]), false);
    assert.equal(canManageServer("222222222222222222", owned, ["888888888888888888"]), false);
    assert.equal(canManageServer("222222222222222222", owned, null), false);
    assert.equal(canManageServer("111111111111111111", config({ ownerId: null }), null), false);
  });
});

describe("alreadyEnlistedLine / enlistDateLabel", () => {
  it("names the stakeholder and the date; 'you' for the viewer; no one for the grandfathered test server", () => {
    assert.equal(alreadyEnlistedLine("@vex", "2026-12-25T00:00:00.000Z"), "Already enlisted by @vex on Dec 25, 2026");
    assert.equal(alreadyEnlistedLine("you", "2026-12-25T00:00:00.000Z"), "Already enlisted by you on Dec 25, 2026");
    assert.equal(alreadyEnlistedLine(null, "2026-12-25T00:00:00.000Z"), "Already enlisted on Dec 25, 2026");
    assert.equal(alreadyEnlistedLine("@vex", ""), "Already enlisted by @vex");
    assert.equal(alreadyEnlistedLine("another member", "not-a-date"), "Already enlisted by another member");
  });

  it("formats the enlist date, or an em dash when the row has none", () => {
    assert.equal(enlistDateLabel("2026-12-25T00:00:00.000Z"), "Dec 25, 2026");
    assert.equal(enlistDateLabel(""), "—");
    assert.equal(enlistDateLabel("not-a-date"), "—");
  });
});

describe("test server grandfathering (spec §17)", () => {
  it("the default is enlisted, storefront live, treated as already paying", () => {
    const defaults = testServerDefault();
    assert.equal(defaults.guildId, TEST_SERVER_GUILD_ID);
    assert.equal(defaults.enabled, true);
    assert.equal(defaults.storefrontEnabled, true);
    assert.equal(defaults.billingStatus, "active");
    assert.equal(defaults.vertical, "pokemon_cards");
  });

  it("getGuildConfig resolves the test server without a database and throws for anyone else", { skip: HAS_DB }, async () => {
    const saved = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;
    try {
      const found = await getGuildConfig(TEST_SERVER_GUILD_ID);
      assert.equal(found?.guildId, TEST_SERVER_GUILD_ID);
      assert.equal(found?.billingStatus, "active");
      await assert.rejects(() => getGuildConfig("123456789012345678"), DatabaseUnavailableError);
    } finally {
      if (saved !== undefined) process.env.DATABASE_URL = saved;
    }
  });
});

describe("AlreadyEnlistedError / NotServerMemberError", () => {
  it("carry the plain messages the join flow and the API route surface", () => {
    assert.equal(new AlreadyEnlistedError().message, "That server is already enlisted on Charsi.");
    assert.equal(new NotServerMemberError().message, "You need to be in that server to enlist it.");
  });
});

describe("enlistServer verification gates (fetch mocked, no DB write reached)", () => {
  const realFetch = globalThis.fetch;

  before(() => {
    globalThis.fetch = (async (url: string) => {
      const path = String(url);
      if (path.endsWith("/guilds/123456789012345678")) {
        return { ok: true, status: 200, json: async () => ({ id: "123456789012345678", name: "Other Server", icon: null, owner_id: "999999999999999999" }) } as unknown as Response;
      }
      // A member of the guild (not its owner): roles come back, so
      // the member gate passes. Anyone else 404s — not a member.
      if (path.endsWith("/guilds/123456789012345678/members/111111111111111111")) {
        return { ok: true, status: 200, json: async () => ({ user: { id: "111111111111111111" }, roles: [] }) } as unknown as Response;
      }
      return { ok: false, status: 404, json: async () => ({}) } as unknown as Response;
    }) as unknown as typeof fetch;
  });

  after(() => {
    globalThis.fetch = realFetch;
    delete process.env.DISCORD_BOT_TOKEN;
  });

  it("rejects a malformed server id before any fetch", async () => {
    process.env.DISCORD_BOT_TOKEN = "test-token";
    await assert.rejects(() => enlistServer({ guildId: "not-an-id", ownerId: "111111111111111111" }), /server id/);
  });

  it("refuses when the bot is not in the guild", async () => {
    process.env.DISCORD_BOT_TOKEN = "test-token";
    await assert.rejects(() => enlistServer({ guildId: "123456789012345679", ownerId: "111111111111111111" }), /not in that server/);
  });

  it("refuses when the caller is not a member of the guild", async () => {
    process.env.DISCORD_BOT_TOKEN = "test-token";
    await assert.rejects(() => enlistServer({ guildId: "123456789012345678", ownerId: "222222222222222222" }), NotServerMemberError);
  });

  it("lets a member who does not own the guild past the gates (Dec 25 final model: anyone in the server can enlist)", async () => {
    process.env.DISCORD_BOT_TOKEN = "test-token";
    // No database in this test: the gates pass and the config read
    // is what stops it — proving no owner check ran first.
    const saved = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;
    try {
      await assert.rejects(() => enlistServer({ guildId: "123456789012345678", ownerId: "111111111111111111" }), DatabaseUnavailableError);
    } finally {
      if (saved !== undefined) process.env.DATABASE_URL = saved;
    }
  });
});
