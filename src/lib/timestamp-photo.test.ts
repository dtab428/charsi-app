import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  checkDiscordDraftPublish,
  hasTimestampPhoto,
  TIMESTAMP_ATTEST_REQUIRED_MESSAGE,
  TIMESTAMP_BADGE_LABEL,
  TIMESTAMP_PHOTO_PICK_MESSAGE,
  TIMESTAMP_PHOTO_REQUIRED_MESSAGE,
} from "./timestamp-photo";

// Timestamp-photo verification badge (slice 9, spec §15.3) v1: a Discord
// draft needs a photo + the author's attestation to publish, and the
// badge reads from the photo-attached + author-attested state — never
// from timestamp_verified, which stays false in v1.

const DISCORD_PHOTO = "https://cdn.discordapp.com/attachments/1/timestamp.jpg";
const OWN_PHOTO = "https://public.blob.vercel-storage.com/own.jpg";

describe("checkDiscordDraftPublish", () => {
  it("a Discord draft publish without a photo fails", () => {
    const result = checkDiscordDraftPublish(
      { source: "discord", status: "draft", photos: [] },
      { status: "active", attestTimestamp: true },
    );
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error, TIMESTAMP_PHOTO_REQUIRED_MESSAGE);
  });

  it("a Discord draft publish with a photo + attestation succeeds, attesting the first photo", () => {
    const result = checkDiscordDraftPublish(
      { source: "discord", status: "draft", photos: [DISCORD_PHOTO, OWN_PHOTO] },
      { status: "active", attestTimestamp: true },
    );
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.timestampPhotoUrl, DISCORD_PHOTO);
  });

  it("a Discord draft publish with a photo + attestation succeeds on an explicitly picked photo", () => {
    const result = checkDiscordDraftPublish(
      { source: "discord", status: "draft", photos: [DISCORD_PHOTO, OWN_PHOTO] },
      { status: "active", attestTimestamp: true, timestampPhotoUrl: OWN_PHOTO },
    );
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.timestampPhotoUrl, OWN_PHOTO);
  });

  it("a Discord draft publish without the attestation checkbox fails", () => {
    const result = checkDiscordDraftPublish(
      { source: "discord", status: "draft", photos: [DISCORD_PHOTO] },
      { status: "active" },
    );
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error, TIMESTAMP_ATTEST_REQUIRED_MESSAGE);
  });

  it("a Discord draft publish fails when the picked timestamp photo is not on the listing", () => {
    const result = checkDiscordDraftPublish(
      { source: "discord", status: "draft", photos: [DISCORD_PHOTO] },
      { status: "active", attestTimestamp: true, timestampPhotoUrl: OWN_PHOTO },
    );
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error, TIMESTAMP_PHOTO_PICK_MESSAGE);
  });

  it("a Discord draft's own post attachments count as photos — no upload needed", () => {
    // The attachment IS the timestamp photo; the own-photo rule that
    // other drafts follow does not apply to source 'discord'.
    const result = checkDiscordDraftPublish(
      { source: "discord", status: "draft", photos: [DISCORD_PHOTO] },
      { status: "active", attestTimestamp: true },
    );
    assert.equal(result.ok, true);
  });

  it("a photo supplied with the publish itself counts", () => {
    const result = checkDiscordDraftPublish(
      { source: "discord", status: "draft", photos: [] },
      { status: "active", photos: [OWN_PHOTO], attestTimestamp: true },
    );
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.timestampPhotoUrl, OWN_PHOTO);
  });

  it("a non-Discord draft passes through untouched — its own-photo rule still applies elsewhere", () => {
    const result = checkDiscordDraftPublish(
      { source: "reddit", status: "draft", photos: [] },
      { status: "active" },
    );
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.timestampPhotoUrl, null);
  });

  it("manual web creation is unchanged — no attestation asked for, no timestamp photo recorded", () => {
    const result = checkDiscordDraftPublish(
      { source: "charsi", status: "draft", photos: [OWN_PHOTO] },
      { status: "active" },
    );
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.timestampPhotoUrl, null);
  });

  it("non-publish transitions pass through", () => {
    const result = checkDiscordDraftPublish(
      { source: "discord", status: "draft", photos: [] },
      { status: "cancelled" },
    );
    assert.equal(result.ok, true);
  });
});

describe("hasTimestampPhoto", () => {
  it("renders the badge on a listing with an attested photo", () => {
    assert.equal(hasTimestampPhoto({ timestampPhotoUrl: DISCORD_PHOTO, photos: [DISCORD_PHOTO, OWN_PHOTO] }), true);
  });

  it("does NOT render without an attested photo", () => {
    assert.equal(hasTimestampPhoto({ timestampPhotoUrl: null, photos: [DISCORD_PHOTO] }), false);
    assert.equal(hasTimestampPhoto({ photos: [DISCORD_PHOTO] }), false);
  });

  it("does NOT render when the attested photo left the listing", () => {
    assert.equal(hasTimestampPhoto({ timestampPhotoUrl: DISCORD_PHOTO, photos: [OWN_PHOTO] }), false);
  });

  it("treats missing columns as unattested — a pre-migration listing has no badge", () => {
    assert.equal(hasTimestampPhoto({}), false);
  });

  it("the badge never reads timestamp_verified: a 'verified' row with no attested photo has no badge", () => {
    assert.equal(hasTimestampPhoto({ timestampPhotoUrl: null, timestampVerified: true, photos: [] }), false);
  });

  it("the badge reads the attested photo even though timestamp_verified stays false in v1", () => {
    assert.equal(hasTimestampPhoto({ timestampPhotoUrl: DISCORD_PHOTO, timestampVerified: false, photos: [DISCORD_PHOTO] }), true);
  });

  it("the badge label says what it is — photo included, never 'verified'", () => {
    assert.equal(TIMESTAMP_BADGE_LABEL, "Timestamp photo included");
    assert.doesNotMatch(TIMESTAMP_BADGE_LABEL, /verif/i);
  });
});
