import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { JoinChannels, type JoinChannel } from "./join-channels";

// The join page's channels checklist (step 3). The authorize link
// opens Discord in a new tab with no redirect back, so this
// component notices the bot's arrival itself — it polls
// /api/servers/[guildId]/bot-status and re-checks when the tab
// regains focus — instead of telling the user to reload. Effects
// never run under renderToStaticMarkup, so these tests cover the
// initial render (ready list vs checking state) plus source-level
// assertions for the polling/focus wiring, the same split other
// component tests in this repo use.

const GUILD = "1169678288780804176";

const CHANNELS: JoinChannel[] = [
  { id: "111", name: "buy-graded" },
  { id: "222", name: "general" },
  { id: "333", name: "sold-archive" },
];

function html(channels: JoinChannel[], optedInIds: string[] = [], decidedIds: string[] = []): string {
  return renderToStaticMarkup(
    <JoinChannels guildId={GUILD} initialChannels={channels} optedInIds={optedInIds} decidedIds={decidedIds} />,
  );
}

test("ready list pre-checks trading channels and leaves chat unchecked", () => {
  const rendered = html(CHANNELS);
  assert.match(rendered, /Channels Charsi reads/);
  assert.match(rendered, /#buy-graded/);
  assert.match(rendered, /#general/);
  assert.match(rendered, /#sold-archive/);
  // Channels show their NAME with a # prefix — never the raw id as
  // the name. The id lives only in the tooltip (aria-label here;
  // the panel opens on tap/hover).
  assert.match(rendered, /aria-label="Channel ID 111"/);
  assert.doesNotMatch(rendered, /#111/);
  assert.doesNotMatch(rendered, /\(both\)/);
  // buy-graded is trading → checked; general is chat → unchecked;
  // sold-archive is dead history → never pre-checked.
  const buy = rendered.match(/<input[^>]*value="111"[^>]*>/);
  const general = rendered.match(/<input[^>]*value="222"[^>]*>/);
  const sold = rendered.match(/<input[^>]*value="333"[^>]*>/);
  assert.ok(buy?.[0].includes("checked"), "trading channel must start checked");
  assert.ok(general && !general[0].includes("checked"), "chat channel must start unchecked");
  assert.ok(sold && !sold[0].includes("checked"), "dead-history channel must never pre-check");
  assert.doesNotMatch(rendered, /Checking for the bot/);
  assert.doesNotMatch(rendered, /reload/);
});

test("a saved choice always wins over the name guess", () => {
  const rendered = html(CHANNELS, ["222"], ["222", "333"]);
  const general = rendered.match(/<input[^>]*value="222"[^>]*>/);
  const sold = rendered.match(/<input[^>]*value="333"[^>]*>/);
  assert.ok(general?.[0].includes("checked"), "saved opt-in must stay checked");
  assert.ok(sold && !sold[0].includes("checked"), "saved opt-out must stay unchecked even though decided");
});

test("empty list starts in the checking state with a disabled checking button", () => {
  const rendered = html([]);
  assert.match(rendered, /Checking for the bot…/);
  assert.match(rendered, />Checking…<\/button>/);
  assert.match(rendered, /disabled=""/);
  assert.doesNotMatch(rendered, /type="checkbox"/);
  assert.doesNotMatch(rendered, /reload/);
});

test("the component polls bot-status, re-checks on focus/visibility, and never reloads", () => {
  const source = readFileSync(new URL("./join-channels.tsx", import.meta.url), "utf8");
  assert.match(source, /\/api\/servers\/\$\{guildId\}\/bot-status/);
  assert.match(source, /setInterval/);
  assert.match(source, /addEventListener\("focus"/);
  assert.match(source, /addEventListener\("visibilitychange"/);
  assert.match(source, /Check again/);
  assert.doesNotMatch(source, /router\.refresh/);
  assert.doesNotMatch(source, /location\.reload/);
});
