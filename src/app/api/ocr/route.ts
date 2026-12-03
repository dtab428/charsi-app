import { extractCertNumber } from "@/lib/cert";
import { readImage } from "@/lib/ocr";
import { limited } from "@/lib/rate-limit";

export const runtime = "nodejs";

const MAX_BYTES = 700_000;

/**
 * Read a cert number off a slab photo. POST multipart with an `image`
 * (JPEG, PNG or WebP, 700 KB max) and a `company` (PSA, BGS, CGC, TAG,
 * SGC). Answers { certNumber } — null when nothing fits that company's
 * shape. The seller always confirms or edits the result: OCR misreads
 * digits, and a wrong cert is worse than none.
 *
 * Limits: Tesseract runs server-side on the shared worker, so a cold
 * start (language data download) can take seconds; the route has no
 * client-side OCR and needs no API key.
 */
function band(form: FormData, field: string): File | null {
  const value = form.get(field);
  if (!(value instanceof File)) return null;
  if (value.size === 0 || value.size > MAX_BYTES) return null;
  return value;
}

async function imageBytes(file: File): Promise<Buffer | null> {
  const bytes = Buffer.from(await file.arrayBuffer());
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
  const png = bytes[0] === 0x89 && bytes.toString("ascii", 1, 4) === "PNG";
  const webp = bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
  if (!jpeg && !png && !webp) return null;
  return bytes;
}

export async function POST(request: Request) {
  const blocked = limited(request, "ocr", 40);
  if (blocked) return blocked;

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return Response.json({ error: "That photo didn’t come through." }, { status: 400 });
  }

  const file = band(form, "image");
  if (!file) {
    return Response.json({ error: "Drop a JPEG, PNG, or WebP of the slab, 700 KB max." }, { status: 400 });
  }
  const bytes = await imageBytes(file);
  if (!bytes) {
    return Response.json({ error: "That file isn’t a JPEG, PNG, or WebP." }, { status: 400 });
  }
  const company = typeof form.get("company") === "string" ? (form.get("company") as string) : "";
  try {
    const text = await readImage(bytes);
    return Response.json({ certNumber: extractCertNumber(text, company), text });
  } catch {
    return Response.json({ error: "That photo didn’t read. Try a closer shot of the label." }, { status: 503 });
  }
}
