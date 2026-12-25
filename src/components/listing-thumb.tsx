"use client";

import { useEffect, useState } from "react";
import { CardPicture } from "@/components/card-picture";
import { certLookupUrl } from "@/lib/cert";
import type { Finish } from "@/lib/format";

/**
 * The photo ladder for a listing, in one place — My Listings rows and
 * the public listing card render the same ladder.
 *
 * 1. The seller's own photo: `photos[0]`, whatever they put as the
 *    listing's default photo (an upload, or a slab photo inherited
 *    from the cert lookup).
 * 2. A PSA slab: the official cert photo, fetched lazily from
 *    /api/cert-photo only when the listing has a PSA cert and no own
 *    photo — PSA Data is never cached and never enters the server
 *    render, so a key-less deploy simply skips this rung.
 * 3. The catalog picture: Charsi has a photo of every card, so a
 *    listing never renders photo-less. Lots resolve to their first
 *    card's art (the listing row carries the first card in cardId).
 *    The caller passes the image for the listing's exact print — a
 *    holo listing's catalog image is the holo twin's scan, never the
 *    flat one (Skyridge Umbreon #32 vs H30).
 * 4. Nothing at all: the name tile.
 *
 * While the cert photo is still loading, the catalog picture shows as
 * the placeholder. A photo that fails to load falls to the next rung.
 * When the cert photo is showing, the PSA attribution (§9) renders
 * under it.
 */
export function ListingThumb({
  photos,
  company,
  certNumber,
  catalogImage,
  finish,
  title,
  className,
  imgClassName,
  linkCredit,
}: {
  photos?: readonly string[] | null;
  company?: string | null;
  certNumber?: string | null;
  /** Catalog art for the card (large preferred). Null for non-card listings with no art. */
  catalogImage?: string | null;
  /** The listing's finish, for the catalog picture's stamp/badge. Null when unknown. */
  finish?: Finish | null;
  title: string;
  /** Wrapper classes (size / position). */
  className?: string;
  /** Classes for the own/cert <img> (aspect + object fit). */
  imgClassName?: string;
  /** Render the PSA credit as a link — only where the thumb is not already inside a link. */
  linkCredit?: boolean;
}) {
  const ownPhoto = (photos ?? []).find((url) => typeof url === "string" && url.trim())?.trim() ?? null;
  // The cert rung only runs when there is no own photo: a Cert API
  // call per listing would burn the daily limit for nothing.
  const cert =
    !ownPhoto && company?.trim().toUpperCase() === "PSA" && certNumber?.trim() ? certNumber.trim().toUpperCase() : null;
  // The cert fetch result is keyed by cert: when the cert changes, the
  // previous result is stale by construction (its `for` no longer
  // matches), so the render treats it as still loading with no
  // synchronous reset inside the effect. Same for a failed own photo:
  // the failure is remembered per URL, so a new photo is not stuck
  // failed because an earlier one errored.
  const [certState, setCertState] = useState<{ for: string | null; image: string | null; failed: boolean }>({
    for: null,
    image: null,
    failed: false,
  });
  const [ownFailedFor, setOwnFailedFor] = useState<string | null>(null);

  useEffect(() => {
    if (!cert) return;
    let live = true;
    fetch(`/api/cert-photo?company=PSA&cert=${encodeURIComponent(cert)}`, { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : null))
      .then((payload) => {
        if (!live) return;
        setCertState({
          for: cert,
          image: typeof payload?.imageUrl === "string" && payload.imageUrl ? payload.imageUrl : null,
          failed: false,
        });
      })
      .catch(() => {
        if (live) setCertState({ for: cert, image: null, failed: false });
      });
    return () => {
      live = false;
    };
  }, [cert]);

  const ownFailed = ownFailedFor !== null && ownFailedFor === ownPhoto;
  const certImage = certState.for === cert ? certState.image : null;
  const certImgFailed = certState.for === cert ? certState.failed : false;
  const showOwn = ownPhoto !== null && !ownFailed;
  const showCert = !showOwn && certImage !== null && !certImgFailed;
  const lookupUrl = cert ? certLookupUrl("PSA", cert) : null;

  return (
    <span className={className ?? "block"}>
      {showOwn ? (
        <img
          src={ownPhoto}
          alt={title}
          className={imgClassName ?? "aspect-[5/7] w-full object-cover"}
          onError={() => setOwnFailedFor(ownPhoto)}
        />
      ) : showCert && certImage ? (
        <>
          <img
            src={certImage}
            alt={title}
            className={imgClassName ?? "aspect-[5/7] w-full object-cover"}
            onError={() => setCertState((prev) => (prev.for === cert ? { ...prev, failed: true } : prev))}
          />
          <span className="mt-1 block text-center text-[10px] leading-tight text-[#b3a694]">
            {linkCredit && lookupUrl ? (
              <a href={lookupUrl} target="_blank" rel="noreferrer" className="hover:underline">
                Slab photo · PSA
              </a>
            ) : (
              "Slab photo · PSA"
            )}
          </span>
        </>
      ) : (
        <CardPicture src={catalogImage ?? ""} alt={title} finish={finish ?? null} width={120} height={168} className="w-full rounded-md bg-[#2a241e]" />
      )}
    </span>
  );
}
