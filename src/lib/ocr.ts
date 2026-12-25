import path from "node:path";
import type { PSM, Worker } from "tesseract.js";

const globalOcr = globalThis as unknown as { charsiOcr?: Promise<{ reader: Worker; singleBlock: PSM }> };

let warnedUnavailable = false;

/**
 * Tesseract's worker thread cannot load on Vercel: the worker script
 * does `require('..')`, which resolves to nothing in the serverless
 * bundle (tesseract.js is externalized via `serverExternalPackages`),
 * and the failure surfaces as an UNCAUGHT exception in the worker
 * thread — no try/catch anywhere can catch it, so the whole function
 * dies before it can record anything. Dec 25: every Discord pull
 * crashed ~1s in, hung the full 300s limit, exited 129, and left no
 * discord_pull_runs row — the pull looked "paused" when it was
 * crashing.
 *
 * On Vercel, OCR is therefore unavailable: readImage rejects with a
 * plain, catchable error and every caller falls back (Discord import
 * → Gemini vision; /api/ocr + /api/identify → a friendly 5xx; cert
 * read → the photo is skipped). The tesseract import is lazy, so on
 * Vercel the module is never loaded at all. Off Vercel — the gateway
 * worker on its own host — tesseract loads normally and OCR keeps
 * working.
 */
function ocrUnavailableHere(): boolean {
  // Read per call (not at module load) so tests can toggle it.
  return process.env.VERCEL === "1";
}

async function worker(): Promise<{ reader: Worker; singleBlock: PSM }> {
  if (ocrUnavailableHere()) {
    if (!warnedUnavailable) {
      warnedUnavailable = true;
      console.warn("[ocr] tesseract disabled here (Vercel serverless cannot load its worker) — reads reject and callers fall back.");
    }
    throw new Error("OCR is unavailable in this runtime: tesseract.js cannot load its worker thread on Vercel serverless.");
  }
  if (!globalOcr.charsiOcr) {
    globalOcr.charsiOcr = (async () => {
      const { createWorker, PSM: PsmEnum } = await import("tesseract.js");
      const reader = await createWorker("eng", 1, {
        cachePath: path.join(process.cwd(), "data/ocr"),
        gzip: false,
      });
      return { reader, singleBlock: PsmEnum.SINGLE_BLOCK };
    })();
  }
  return globalOcr.charsiOcr;
}

let chain: Promise<unknown> = Promise.resolve();

export function readImage(image: Buffer): Promise<string> {
  const run = chain.then(async () => {
    const { reader, singleBlock } = await worker();
    await reader.setParameters({ tessedit_pageseg_mode: singleBlock });
    const result = await reader.recognize(image);
    return result.data.text ?? "";
  });
  chain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}
