import { visionReadPhoto, type GeminiDeps, type VisionCard } from "./gemini";

/**
 * Photo slicer (slice 23, shared by the Discord import and the
 * bulk-photo upload — do not build it twice).
 *
 * One photo can hold several cards. The slicer asks Gemini vision to
 * locate each card in the photo (bounding box + a short description)
 * and returns one slice per card it can place. Each slice then runs
 * the same matching ladder as a single-card post — the caller feeds
 * the description back through resolveText.
 *
 * No server-side crop: vision reads the full photo and returns the
 * boxes, so identification does not need a cropped image. The box
 * travels with the slice so the draft can say where in the photo its
 * card sits ("top-left card in the photo") and the draft photo stays
 * the original full photo, as today. Hard cases (overlapping, fanned,
 * glare, angled slabs) come back with no box or low confidence and
 * fall through to the unmatched draft — never a guess.
 */

export type PhotoSlice = {
  /** The card's normalized 0–1000 box in the photo. */
  box: { xMin: number; yMin: number; xMax: number; yMax: number };
  /** What vision says the card is — name, set, number, grading when read. */
  description: string;
  /** The card vision read, when it named one. */
  card: VisionCard | null;
  confidence: number;
};

export type SlicePhotoResult =
  | { ok: true; slices: PhotoSlice[] }
  | { ok: false; reason: "missing-key" | "rate-limited" | "failed" };

export type SlicePhotoDeps = GeminiDeps;

/** Where in the photo a box sits, in plain words for a draft note. */
export function boxPosition(box: PhotoSlice["box"]): string {
  const cx = (box.xMin + box.xMax) / 2;
  const cy = (box.yMin + box.yMax) / 2;
  const horizontal = cx < 333 ? "left" : cx > 666 ? "right" : "middle";
  const vertical = cy < 333 ? "top" : cy > 666 ? "bottom" : "middle";
  if (vertical === "middle" && horizontal === "middle") return "the middle of the photo";
  if (vertical === "middle") return `the ${horizontal} of the photo`;
  if (horizontal === "middle") return `the ${vertical} of the photo`;
  return `the ${vertical}-${horizontal} of the photo`;
}

function describeVisionCard(card: VisionCard): string {
  const parts = [card.name];
  if (card.setName) parts.push(card.setName);
  if (card.number) parts.push(`#${card.number}`);
  if (card.graded && card.company && card.grade) parts.push(`${card.company} ${card.grade}`);
  return parts.join(" ");
}

/**
 * Locate the cards in one photo. Returns one slice per card vision
 * could place a box on, in reading order (top to bottom, then left to
 * right). Zero slices means "one photo, no separable cards" — the
 * caller keeps the whole photo as one draft.
 */
export async function slicePhoto(
  image: { base64: string; mimeType: string },
  deps: SlicePhotoDeps = {},
): Promise<SlicePhotoResult> {
  const read = await visionReadPhoto(image, deps);
  if (!read.ok) return read;
  const slices = read.cards
    .filter((card) => card.box !== null && card.confidence >= 0.4)
    .map((card) => ({
      box: card.box as PhotoSlice["box"],
      description: describeVisionCard(card),
      card,
      confidence: card.confidence,
    }))
    .sort((a, b) => a.box.yMin - b.box.yMin || a.box.xMin - b.box.xMin);
  return { ok: true, slices };
}
