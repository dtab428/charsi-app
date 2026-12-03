"use client";

import { useState, type ReactNode } from "react";

/**
 * A listing's real photos: the seller's uploads first, then slab photos
 * inherited from the cert lookup. When every photo fails to load (a
 * removed blob, a blocked grader CDN), the card-art fallback shows
 * instead of a broken image. Plain <img> keeps this free of
 * next/image remote-pattern config for Blob and grader hosts.
 */
export function ListingPhotos({
  photos,
  alt,
  fallback,
  sizes,
}: {
  photos: string[];
  alt: string;
  fallback: ReactNode;
  sizes?: string;
}) {
  const [selected, setSelected] = useState(0);
  const [broken, setBroken] = useState<Record<string, boolean>>({});
  const shown = photos.filter((url) => !broken[url]);
  if (shown.length === 0) return <>{fallback}</>;
  const main = shown[Math.min(selected, shown.length - 1)] ?? shown[0];
  return (
    <div className="flex flex-col gap-2">
      <div className="overflow-hidden rounded-xl bg-[#2a241e]">
        <img
          src={main}
          alt={alt}
          sizes={sizes ?? "100vw"}
          className="aspect-[3/4] w-full object-contain"
          onError={() => setBroken((current) => ({ ...current, [main as string]: true }))}
        />
      </div>
      {shown.length > 1 ? (
        <div className="flex gap-2 overflow-x-auto pb-1" role="group" aria-label="Listing photos">
          {shown.map((url, index) => (
            <button
              key={url}
              type="button"
              onClick={() => setSelected(index)}
              aria-label={`Photo ${index + 1}`}
              aria-pressed={index === selected}
              className={`shrink-0 overflow-hidden rounded-lg ring-2 ${index === selected ? "ring-[#f0d7a4]" : "ring-transparent hover:ring-white/30"}`}
            >
              <img src={url} alt="" className="h-16 w-12 object-cover" onError={() => setBroken((current) => ({ ...current, [url]: true }))} />
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
