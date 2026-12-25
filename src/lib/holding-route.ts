import { getCatalog, toPublic } from "@/lib/catalog";
import { asCertNumber } from "@/lib/cert";
import { holoScan } from "@/lib/facts";
import { findSealedProduct, sealedToPublic } from "@/lib/sealed";
import {
  addToCollection,
  FullError,
  listCollection,
  removeFromCollection,
  setCert,
  setNotifyFlags,
  setQuantity,
  type Bucket,
  type CollectionEntry,
} from "@/lib/collection-store";
import { GRADES, type Company } from "@/lib/feed";
import { requireViewer } from "@/lib/guard";
import { limited } from "@/lib/rate-limit";
import { currentUser, sameOrigin } from "@/lib/session";
import { resolveSlabPhotos } from "@/lib/slab";
import { asWear, isWear } from "@/lib/wear";

const noStore = { "cache-control": "private, no-store" };

function view(entries: CollectionEntry[]) {
  const catalog = getCatalog();
  const index = new Map(catalog.cards.map((card) => [card.id, card]));
  return entries.flatMap((entry) => {
    // Sealed products are first-class catalog items too — a wishlist
    // entry for one resolves to the sealed display object, never
    // dropped as an unknown card id.
    const sealed = findSealedProduct(entry.cardId);
    if (sealed) return [{ ...entry, card: sealedToPublic(sealed) }];
    const card = index.get(entry.cardId);
    if (!card) return [];
    const pub = toPublic(catalog, card);
    const family = catalog.cards.filter((other) => other.set === card.set && other.name.toLowerCase() === card.name.toLowerCase());
    const large = holoScan(pub, entry.printing, family.map((other) => ({ id: other.id, rarity: other.rarity, large: other.large })));
    return [{ ...entry, card: { ...pub, large } }];
  });
}

export function holdingRoute(bucket: Bucket, name: string) {
  async function guard(request: Request, mutating: boolean) {
    const viewer = await requireViewer(request);
    if (viewer) return { response: viewer } as const;
    if (mutating && !sameOrigin(request)) return { response: Response.json({ error: "Not allowed." }, { status: 403 }) } as const;
    const blocked = limited(request, `${bucket}-${mutating ? "write" : "read"}`, mutating ? 60 : 120);
    if (blocked) return { response: blocked } as const;
    const user = await currentUser();
    if (!user) return { response: Response.json({ error: `Sign in with Discord to use ${name}.` }, { status: 401 }) } as const;
    return { user } as const;
  }

  async function body(request: Request): Promise<Record<string, unknown> | null> {
    try {
      const parsed = (await request.json()) as unknown;
      return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }

  return {
    async GET(request: Request) {
      const checked = await guard(request, false);
      if ("response" in checked) return checked.response;
      return Response.json({ entries: view(await listCollection(checked.user.id, bucket)) }, { headers: noStore });
    },
    async POST(request: Request) {
      const checked = await guard(request, true);
      if ("response" in checked) return checked.response;
      const input = await body(request);
      if (!input) return Response.json({ error: "That wasn’t readable." }, { status: 400 });

      const cardId = typeof input.cardId === "string" ? input.cardId : "";
      // A sealed product id is a valid catalog item too — the sealed
      // catalog is the same id space as cards, not a parallel one.
      if (!findSealedProduct(cardId) && !getCatalog().cards.some((card) => card.id === cardId))
        return Response.json({ error: "That card isn’t in the catalog." }, { status: 400 });
      // Sealed products are never graded and never have a cert — a
      // graded kind on a sealed id is a bad request, not a slab.
      if (findSealedProduct(cardId) && input.kind === "graded")
        return Response.json({ error: "Sealed products are never graded." }, { status: 400 });
      const quantity = Number.isInteger(input.quantity) ? Math.max(1, Math.min(99, input.quantity as number)) : 1;

      let company: string | null = null;
      let grade: string | null = null;
      if (input.kind === "graded") {
        const asked = typeof input.company === "string" ? input.company : "";
        if (!(asked in GRADES)) return Response.json({ error: "Pick a grading company." }, { status: 400 });
        const allowed = GRADES[asked as Company];
        if (typeof input.grade !== "string" || !allowed.includes(input.grade)) return Response.json({ error: "Pick a grade." }, { status: 400 });
        company = asked;
        grade = input.grade;
      } else if (input.kind !== "raw") {
        return Response.json({ error: "Choose raw or graded." }, { status: 400 });
      }

      // A cert number is a bonus, never a blocker: a bad one is rejected
      // so the seller can fix it, a missing one just means no slab photo.
      let certNumber: string | null = null;
      if (input.kind === "graded" && typeof input.certNumber === "string" && input.certNumber.trim() !== "") {
        certNumber = asCertNumber(input.certNumber, company ?? "");
        if (!certNumber) return Response.json({ error: `That cert number doesn't look right for ${company}.` }, { status: 400 });
      }

      const printing = typeof input.printing === "string" && /^[a-z0-9-]{1,40}$/.test(input.printing) ? input.printing : null;
      const wear = input.kind === "raw" && isWear(typeof input.wear === "string" ? input.wear : null) ? asWear(typeof input.wear === "string" ? input.wear : null) : null;
      // Alert toggles (Dec 25, ~02:46am): a wishlist save can arrive
      // with them already set (card-page dialog); absent means on.
      const notifyNew = typeof input.notifyNew === "boolean" ? input.notifyNew : undefined;
      const notifySold = typeof input.notifySold === "boolean" ? input.notifySold : undefined;

      try {
        const entries = await addToCollection(checked.user.id, { cardId, kind: input.kind, company, grade, printing, quantity, wear, certNumber, notifyNew, notifySold }, bucket);
        // Resolve the official slab photo once per cert and cache it on
        // the entry. A failed lookup leaves the cert in place with no
        // photos — the add still succeeds.
        if (input.kind === "graded" && company && certNumber) {
          const saved = entries.find(
            (entry) =>
              entry.cardId === cardId && entry.kind === "graded" && entry.company === company && entry.grade === grade && (entry.printing ?? null) === printing && (entry.certNumber ?? null) === certNumber,
          );
          if (saved && !(saved.slabPhotos ?? []).length) {
            const slab = await resolveSlabPhotos(company, certNumber);
            if (slab.images.length > 0) {
              const updated = await setCert(checked.user.id, saved.id, certNumber, slab.images, bucket);
              if (updated) return Response.json({ entries: view(updated) }, { headers: noStore });
            }
          }
        }
        return Response.json({ entries: view(entries) }, { headers: noStore });
      } catch (error) {
        if (error instanceof FullError) return Response.json({ error: `${name} is full.` }, { status: 409 });
        return Response.json({ error: `${name} couldn’t be saved right now.` }, { status: 503 });
      }
    },
    async PATCH(request: Request) {
      const checked = await guard(request, true);
      if ("response" in checked) return checked.response;
      const input = await body(request);
      if (!input || typeof input.id !== "string") {
        return Response.json({ error: "That wasn’t readable." }, { status: 400 });
      }
      // Attach a cert number to a graded entry saved earlier, and resolve
      // its slab photo. A failed lookup keeps the cert with no photos.
      if (typeof input.certNumber === "string" && !Number.isInteger(input.quantity)) {
        const entries = await listCollection(checked.user.id, bucket);
        const entry = entries.find((candidate) => candidate.id === input.id);
        if (!entry) return Response.json({ error: "That copy isn’t saved any more." }, { status: 404 });
        if (entry.kind !== "graded" || !entry.company) return Response.json({ error: "Cert numbers are for graded copies." }, { status: 400 });
        const certNumber = input.certNumber.trim() === "" ? null : asCertNumber(input.certNumber, entry.company);
        if (input.certNumber.trim() !== "" && !certNumber) {
          return Response.json({ error: `That cert number doesn't look right for ${entry.company}.` }, { status: 400 });
        }
        let slabPhotos: string[] = [];
        if (certNumber) {
          const slab = await resolveSlabPhotos(entry.company, certNumber);
          slabPhotos = slab.images;
        }
        const updated = await setCert(checked.user.id, entry.id, certNumber, slabPhotos, bucket);
        if (!updated) return Response.json({ error: "That didn’t save." }, { status: 503 });
        return Response.json({ entries: view(updated) }, { headers: noStore });
      }
      // Flip the per-copy alert toggles (Dec 25, ~02:46am): "notify me
      // on new listings" / "notify me when one sells" for one wishlist
      // copy. Absent flags keep their current value.
      if ((typeof input.notifyNew === "boolean" || typeof input.notifySold === "boolean") && !Number.isInteger(input.quantity)) {
        const updated = await setNotifyFlags(
          checked.user.id,
          input.id,
          { notifyNew: typeof input.notifyNew === "boolean" ? input.notifyNew : undefined, notifySold: typeof input.notifySold === "boolean" ? input.notifySold : undefined },
          bucket,
        );
        if (!updated) return Response.json({ error: "That copy isn’t saved any more." }, { status: 404 });
        return Response.json({ entries: view(updated) }, { headers: noStore });
      }
      if (!Number.isInteger(input.quantity)) {
        return Response.json({ error: "That wasn’t readable." }, { status: 400 });
      }
      const entries = await setQuantity(checked.user.id, input.id, input.quantity as number, bucket);
      return Response.json({ entries: view(entries) }, { headers: noStore });
    },
    async DELETE(request: Request) {
      const checked = await guard(request, true);
      if ("response" in checked) return checked.response;
      const id = new URL(request.url).searchParams.get("id");
      if (!id) return Response.json({ error: "Missing card." }, { status: 400 });
      const entries = await removeFromCollection(checked.user.id, id, bucket);
      return Response.json({ entries: view(entries) }, { headers: noStore });
    },
  };
}
