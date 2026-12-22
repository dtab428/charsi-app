import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { identifyCertFromPhotos } from "./discord-cert";

// Cert OCR on a draft photo (slice 8): the cert reads off a slab
// photo, or the draft carries on without one. Fetch and OCR are
// stubbed — no test ever runs tesseract or hits Discord live.

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]);

function fetchOk(bytes: Buffer, ok = true): typeof fetch {
  return (async () => ({
    ok,
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  })) as unknown as typeof fetch;
}

describe("identifyCertFromPhotos", () => {
  it("reads the cert off a slab photo", async () => {
    const read = await identifyCertFromPhotos(["https://cdn.discordapp.com/attachments/1/slab.jpg"], {
      fetcher: fetchOk(JPEG),
      readText: async () => "Karen's Umbreon PSA 8 Cert # 12345678",
    });
    assert.deepEqual(read, { certNumber: "12345678", company: "PSA", photoUrl: "https://cdn.discordapp.com/attachments/1/slab.jpg" });
  });

  it("a failed read does not block the draft — it returns null", async () => {
    const read = await identifyCertFromPhotos(["https://cdn.discordapp.com/attachments/1/slab.jpg"], {
      fetcher: fetchOk(JPEG),
      readText: async () => "a blurry photo with no numbers that fit",
    });
    assert.equal(read, null);
  });

  it("an unreadable photo is skipped, not an error", async () => {
    const read = await identifyCertFromPhotos(["https://cdn.discordapp.com/attachments/1/slab.jpg"], {
      fetcher: fetchOk(JPEG, false),
      readText: async () => {
        throw new Error("never called");
      },
    });
    assert.equal(read, null);
  });

  it("a non-image file is skipped", async () => {
    const read = await identifyCertFromPhotos(["https://cdn.discordapp.com/attachments/1/note.txt"], {
      fetcher: fetchOk(Buffer.from("hello, not an image")),
      readText: async () => "Cert # 12345678",
    });
    assert.equal(read, null);
  });

  it("an OCR throw on one photo falls through to the next", async () => {
    let calls = 0;
    const read = await identifyCertFromPhotos(
      ["https://cdn.discordapp.com/attachments/1/bad.jpg", "https://cdn.discordapp.com/attachments/1/good.jpg"],
      {
        fetcher: fetchOk(JPEG),
        readText: async () => {
          calls += 1;
          if (calls === 1) throw new Error("tesseract failed");
          return "BGS 9.5 Cert 0012345678";
        },
      },
    );
    assert.equal(calls, 2);
    assert.equal(read?.certNumber, "0012345678");
    assert.equal(read?.company, "BGS");
  });

  it("returns null with no photos", async () => {
    assert.equal(await identifyCertFromPhotos([]), null);
  });
});
