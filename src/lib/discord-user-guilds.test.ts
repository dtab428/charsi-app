import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  canManageGuild,
  guildRoleLabel,
  manageableGuilds,
  parseUserGuilds,
  type UserGuild,
} from "./discord-user-guilds";

// Server-owner onboarding picker (§35): the guild list comes from the
// sign-in snapshot, and every row says plainly Owner vs Manager.
// Pure parsing + filtering — no Discord, no DB.

const guild = (overrides: Partial<UserGuild> = {}): UserGuild => ({
  id: "1169678288780804176",
  name: "dan's server 2",
  icon: "abc123",
  owner: false,
  permissions: BigInt(0),
  ...overrides,
});

describe("parseUserGuilds", () => {
  it("keeps well-formed rows and drops malformed ones", () => {
    const parsed = parseUserGuilds([
      { id: "111111111111111111", name: "Owned", icon: null, owner: true, permissions: "0" },
      { id: "222222222222222222", name: "Managed", icon: "hash", owner: false, permissions: "32" },
      { id: "not-a-snowflake", name: "Bad id" },
      { name: "No id" },
      "not an object",
      null,
    ]);
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].id, "111111111111111111");
    assert.equal(parsed[0].owner, true);
    assert.equal(parsed[1].permissions, BigInt(32));
  });

  it("returns empty for a non-array payload", () => {
    assert.deepEqual(parseUserGuilds(null), []);
    assert.deepEqual(parseUserGuilds({}), []);
  });

  it("accepts numeric permissions too", () => {
    const [row] = parseUserGuilds([{ id: "111111111111111111", name: "N", permissions: 32 }]);
    assert.equal(row.permissions, BigInt(32));
  });
});

describe("canManageGuild", () => {
  it("owners always manage, whatever the bitfield says", () => {
    assert.equal(canManageGuild(guild({ owner: true, permissions: BigInt(0) })), true);
  });

  it("MANAGE_GUILD (0x20) counts; other permissions do not", () => {
    assert.equal(canManageGuild(guild({ permissions: BigInt(32) })), true);
    assert.equal(canManageGuild(guild({ permissions: BigInt(0x400) })), false);
    assert.equal(canManageGuild(guild({ permissions: BigInt(0) })), false);
  });

  it("a combined bitfield with MANAGE_GUILD counts", () => {
    assert.equal(canManageGuild(guild({ permissions: BigInt(0x8) | BigInt(0x20) })), true);
  });
});

describe("manageableGuilds + guildRoleLabel", () => {
  it("filters to owned or managed guilds only", () => {
    const list = manageableGuilds([
      guild({ id: "111111111111111111", owner: true }),
      guild({ id: "222222222222222222", permissions: BigInt(32) }),
      guild({ id: "333333333333333333", permissions: BigInt(0) }),
    ]);
    assert.deepEqual(list.map((entry) => entry.id), ["111111111111111111", "222222222222222222"]);
  });

  it("labels Owner vs Manager plainly", () => {
    assert.equal(guildRoleLabel(guild({ owner: true })), "Owner");
    assert.equal(guildRoleLabel(guild({ owner: false })), "Manager");
  });
});
