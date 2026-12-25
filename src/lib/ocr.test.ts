import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { readImage } from "./ocr";

// OCR on Vercel — Dec 25: every Discord pull crashed ~1s in because
// tesseract.js cannot load its worker thread in the serverless
// runtime, and the failure is an uncaught worker-thread exception no
// try/catch can catch. On Vercel readImage must therefore reject with
// a plain, catchable error and never touch tesseract at all — callers
// fall back (Discord import → Gemini vision; /api/ocr → 503).
// Tests never run real tesseract; the off-Vercel worker path is
// exercised by the gateway on its own host, not here.

const realWarn = console.warn;
const realVercel = process.env.VERCEL;

before(() => {
  console.warn = () => undefined;
});

after(() => {
  console.warn = realWarn;
  if (realVercel === undefined) delete process.env.VERCEL;
  else process.env.VERCEL = realVercel;
});

describe("readImage on Vercel", () => {
  it("rejects with a catchable error instead of crashing the process", async () => {
    process.env.VERCEL = "1";
    await assert.rejects(readImage(Buffer.from([0x89, 0x50, 0x4e, 0x47])), /unavailable/i);
  });

  it("a rejected read does not poison later reads", async () => {
    process.env.VERCEL = "1";
    await assert.rejects(readImage(Buffer.from([0x89, 0x50, 0x4e, 0x47])), /unavailable/i);
    await assert.rejects(readImage(Buffer.from([0x89, 0x50, 0x4e, 0x47])), /unavailable/i);
  });

  it("the rejection happens fast — no worker spawn, no hang", async () => {
    process.env.VERCEL = "1";
    const started = Date.now();
    await assert.rejects(readImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), /unavailable/i);
    assert.ok(Date.now() - started < 5_000, `took ${Date.now() - started}ms`);
  });
});
