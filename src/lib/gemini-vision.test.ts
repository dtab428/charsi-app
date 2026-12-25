import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { parseVisionCards, visionReadPhoto } from "./gemini";
import { slicePhoto } from "./photo-slicer";

describe("parseVisionCards — defensive JSON parsing", () => {
  test("reads a clean JSON array", () => {
    const cards = parseVisionCards(
      `[{"name": "Espeon", "set": "POP Series 5", "number": "16", "graded": false, "company": null, "grade": null, "cert": null, "confidence": 0.92, "box": {"xMin": 100, "yMin": 80, "xMax": 400, "yMax": 500}}]`,
    );
    assert.equal(cards.length, 1);
    assert.equal(cards[0]?.name, "Espeon");
    assert.equal(cards[0]?.number, "16");
    assert.equal(cards[0]?.confidence, 0.92);
    assert.deepEqual(cards[0]?.box, { xMin: 100, yMin: 80, xMax: 400, yMax: 500 });
  });

  test("tolerates prose around the JSON and drops malformed entries", () => {
    const cards = parseVisionCards(
      `Here are the cards I found:\n[{"name": "Karen's Umbreon", "set": "VS", "number": "90", "graded": true, "company": "PSA", "grade": "8", "cert": "41085631", "confidence": 0.88, "box": null}, {"foo": "bar"}, {"name": "", "confidence": 0.5}]\nHope that helps.`,
    );
    assert.equal(cards.length, 1);
    assert.equal(cards[0]?.name, "Karen's Umbreon");
    assert.equal(cards[0]?.graded, true);
    assert.equal(cards[0]?.certNumber, "41085631");
  });

  test("an empty array and garbage both read as no cards", () => {
    assert.deepEqual(parseVisionCards("[]"), []);
    assert.deepEqual(parseVisionCards("I don't see any cards here."), []);
    assert.deepEqual(parseVisionCards("[{broken"), []);
  });

  test("an impossible box is dropped, not trusted", () => {
    const cards = parseVisionCards(
      `[{"name": "Pikachu", "confidence": 0.7, "box": {"xMin": 900, "yMin": 100, "xMax": 100, "yMax": 500}}]`,
    );
    assert.equal(cards[0]?.box, null);
  });
});

describe("visionReadPhoto + slicePhoto — mocked Gemini", () => {
  const image = { base64: Buffer.from("fake").toString("base64"), mimeType: "image/jpeg" };

  function fetchReturning(text: string) {
    return (async () =>
      new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }), { status: 200 })) as unknown as typeof fetch;
  }

  test("visionReadPhoto returns the parsed cards", async () => {
    const result = await visionReadPhoto(image, {
      apiKey: "test-key",
      fetchImpl: fetchReturning(
        `[{"name": "Espeon", "set": "POP Series 5", "number": "16", "graded": false, "confidence": 0.9, "box": {"xMin": 10, "yMin": 10, "xMax": 500, "yMax": 600}}]`,
      ),
    });
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.cards[0]?.name, "Espeon");
  });

  test("visionReadPhoto reports missing-key without calling fetch", async () => {
    let called = false;
    const result = await visionReadPhoto(image, {
      apiKey: "",
      fetchImpl: (async () => {
        called = true;
        return new Response("{}", { status: 200 });
      }) as unknown as typeof fetch,
    });
    assert.deepEqual(result, { ok: false, reason: "missing-key" });
    assert.equal(called, false);
  });

  test("slicePhoto returns one slice per located card, top to bottom", async () => {
    const result = await slicePhoto(image, {
      apiKey: "test-key",
      fetchImpl: fetchReturning(
        `[{"name": "Espeon", "confidence": 0.9, "box": {"xMin": 600, "yMin": 400, "xMax": 900, "yMax": 900}}, {"name": "Karen's Umbreon", "confidence": 0.85, "box": {"xMin": 50, "yMin": 100, "xMax": 400, "yMax": 500}}]`,
      ),
    });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.slices.length, 2);
      assert.equal(result.slices[0]?.description, "Karen's Umbreon");
      assert.equal(result.slices[1]?.description, "Espeon");
    }
  });

  test("slicePhoto with no located cards returns zero slices, not an error", async () => {
    const result = await slicePhoto(image, {
      apiKey: "test-key",
      fetchImpl: fetchReturning(`[{"name": "Espeon", "confidence": 0.9, "box": null}]`),
    });
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.slices.length, 0);
  });
});
