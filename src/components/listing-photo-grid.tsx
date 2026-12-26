"use client";

import { useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { GripVertical } from "lucide-react";

/**
 * One photo in a reorderable listing-photo grid. The id is the photo's
 * stable identity — a picked file's id on the create forms, the URL
 * itself for saved photos on the detail page — and every piece of
 * per-photo state (upload progress, a failure line, a Retry) is keyed
 * by it, never by index, so the state follows the photo when it moves.
 * `status` is that per-photo state rendered under the thumb; PR #127's
 * in-flight rows plug in here when that PR lands.
 */
export type PhotoGridItem = {
  id: string;
  src: string;
  /** Short line under the thumb, e.g. "Your photo", "From Discord", "Slab photo". */
  caption?: string;
  /** Optional per-photo status under the thumb — progress, failure + Retry. */
  status?: ReactNode;
};

/**
 * Reorderable listing photos, shared by the create forms
 * (sell-anything, list-a-copy) and the listing-detail SellerPhotos.
 * The first photo is the cover — the main photo everywhere the
 * listing shows, since listings.photos is array-ordered and the cover
 * is already its first http(s) URL. No separate cover field.
 *
 * Two ways to reorder, both moving the same photo object:
 * - drag the grip handle — pointer-based, so the same handle works
 *   with mouse and touch (touch-action: none on the handle only, so
 *   the page still scrolls from anywhere else);
 * - the ‹ › buttons under each thumb — the fallback, and the
 *   keyboard path (the grip also moves on arrow keys). Every button
 *   is at least 44px on each side.
 *
 * The grid is controlled: onMove(from, to) reorders the caller's
 * array (src/lib/listing-photos movePhoto), and the drag reorders
 * live as the pointer crosses other tiles. An empty list renders
 * nothing — the caller owns the empty state and the add-photos
 * control.
 */
export function PhotoOrderGrid({
  items,
  onMove,
  onRemove,
  listLabel = "Listing photos",
}: {
  items: PhotoGridItem[];
  onMove: (from: number, to: number) => void;
  onRemove: (id: string) => void;
  listLabel?: string;
}) {
  const containerRef = useRef<HTMLUListElement>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const dragIndexRef = useRef<number>(-1);

  function tileIndex(id: string): number {
    return items.findIndex((item) => item.id === id);
  }

  function startDrag(event: ReactPointerEvent<HTMLButtonElement>, id: string) {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragIndexRef.current = tileIndex(id);
    setDraggingId(id);
  }

  function dragTo(event: ReactPointerEvent<HTMLButtonElement>) {
    if (draggingId === null) return;
    const container = containerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    // Outside the grid, the pointer isn't aiming at a slot — leave
    // the order alone instead of flinging the photo to an end.
    if (event.clientX < rect.left - 8 || event.clientX > rect.right + 8 || event.clientY < rect.top - 8 || event.clientY > rect.bottom + 8) return;
    const tiles = [...container.querySelectorAll<HTMLElement>("[data-photo-tile]")];
    let nearest: { index: number; distance: number } | null = null;
    for (const tile of tiles) {
      const tileId = tile.dataset.photoId;
      if (!tileId || tileId === draggingId) continue;
      const tileRect = tile.getBoundingClientRect();
      const dx = tileRect.left + tileRect.width / 2 - event.clientX;
      const dy = tileRect.top + tileRect.height / 2 - event.clientY;
      const distance = dx * dx + dy * dy;
      if (!nearest || distance < nearest.distance) nearest = { index: Number(tile.dataset.photoIndex), distance };
    }
    if (!nearest) return;
    const from = dragIndexRef.current;
    const to = nearest.index;
    if (from !== to && from >= 0 && to >= 0 && to < items.length) {
      onMove(from, to);
      dragIndexRef.current = to;
    }
  }

  function endDrag() {
    dragIndexRef.current = -1;
    setDraggingId(null);
  }

  if (items.length === 0) return null;
  return (
    <div>
      <p className="mb-2 text-xs leading-relaxed text-[#b3a694]">
        {items.length === 1 ? (
          <>This photo is the cover — the main photo buyers see first.</>
        ) : (
          <>First photo is the cover. Drag the grip, or use the arrows under a photo, to reorder.</>
        )}
      </p>
      <ul ref={containerRef} role="list" aria-label={listLabel} className="grid grid-cols-3 gap-2 select-none sm:grid-cols-4">
        {items.map((item, index) => {
          const isFirst = index === 0;
          const isDragging = item.id === draggingId;
          return (
            <li
              key={item.id}
              data-photo-tile
              data-photo-id={item.id}
              data-photo-index={index}
              className={`relative ${isDragging ? "opacity-60 ring-2 ring-[#f0d7a4] rounded-lg" : ""}`}
            >
              <div className="relative overflow-hidden rounded-lg bg-[#2a241e]">
                <img src={item.src} alt={isFirst ? "Cover photo" : `Photo ${index + 1}`} className="aspect-[3/4] w-full object-cover" />
                {isFirst ? (
                  <span className="absolute bottom-1 left-1 rounded-full bg-[#f0d7a4] px-2 py-0.5 text-[11px] font-medium text-[#1c1814]">Cover</span>
                ) : null}
                <button
                  type="button"
                  onPointerDown={(event) => startDrag(event, item.id)}
                  onPointerMove={dragTo}
                  onPointerUp={endDrag}
                  onPointerCancel={endDrag}
                  onKeyDown={(event) => {
                    if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
                      event.preventDefault();
                      onMove(index, index - 1);
                    } else if (event.key === "ArrowRight" || event.key === "ArrowDown") {
                      event.preventDefault();
                      onMove(index, index + 1);
                    }
                  }}
                  aria-label={`Drag to reorder photo ${index + 1}${isFirst ? " (cover)" : ""}`}
                  title="Drag to reorder"
                  className="absolute top-1 left-1 flex h-11 w-11 touch-none items-center justify-center rounded-full text-white"
                >
                  <span className="flex h-7 w-7 items-center justify-center rounded-full bg-black/70">
                    <GripVertical className="size-4 shrink-0" aria-hidden />
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => onRemove(item.id)}
                  aria-label={`Remove photo ${index + 1}${isFirst ? " (cover)" : ""}`}
                  className="absolute top-1 right-1 flex h-11 w-11 items-center justify-center rounded-full text-white"
                >
                  <span className="flex h-7 w-7 items-center justify-center rounded-full bg-black/70 text-xs">✕</span>
                </button>
              </div>
              <div className="mt-1 flex gap-1">
                <button
                  type="button"
                  onClick={() => onMove(index, index - 1)}
                  disabled={index === 0}
                  aria-label={`Move photo ${index + 1} left`}
                  className="flex min-h-11 flex-1 items-center justify-center rounded-lg border border-white/15 text-lg text-[#f3ecdf] disabled:opacity-30"
                >
                  ‹
                </button>
                <button
                  type="button"
                  onClick={() => onMove(index, index + 1)}
                  disabled={index === items.length - 1}
                  aria-label={`Move photo ${index + 1} right`}
                  className="flex min-h-11 flex-1 items-center justify-center rounded-lg border border-white/15 text-lg text-[#f3ecdf] disabled:opacity-30"
                >
                  ›
                </button>
              </div>
              <p className={`mt-1 text-center text-[10px] ${isFirst ? "font-medium text-[#f0d7a4]" : "text-[#b3a694]"}`}>
                {isFirst ? "Cover · main photo" : (item.caption ?? `Photo ${index + 1}`)}
              </p>
              {item.status ? <div className="mt-1">{item.status}</div> : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
