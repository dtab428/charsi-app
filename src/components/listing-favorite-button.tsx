"use client";

import { useState } from "react";
import { Heart } from "lucide-react";
import { toast } from "sonner";

/**
 * The heart that favorites one Charsi listing (Dec 26, 2026 —
 * wishlist category 3). A real button, 44px, filled when the
 * listing is favorited — never plain text with an arrow, and never
 * a bare icon that doesn't read as tappable.
 *
 * Signed-out users still see the heart: tapping it takes them to
 * Discord sign-in at the point of use, and `returnTo` brings them
 * back to the page they were on. The toggle is optimistic with a
 * server-confirmed state — a failed save flips it back and says
 * so, instead of leaving a heart that lied.
 */
export function ListingFavoriteButton({
  listingId,
  initialFavorited,
  signedIn,
  returnTo,
  onChange,
}: {
  listingId: string;
  initialFavorited: boolean;
  signedIn: boolean;
  returnTo?: string;
  onChange?: (favorited: boolean) => void;
}) {
  const [favorited, setFavorited] = useState(initialFavorited);
  const [busy, setBusy] = useState(false);

  if (!signedIn) {
    const next = returnTo ?? `/listings/${listingId}`;
    return (
      <a
        href={`/api/auth/discord?next=${encodeURIComponent(next)}`}
        aria-label="Sign in with Discord to favorite this listing"
        title="Sign in to favorite this listing"
        className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-white/15 text-[#f3ecdf] hover:bg-white/5"
      >
        <Heart className="size-5" aria-hidden />
      </a>
    );
  }

  async function toggle() {
    if (busy) return;
    const next = !favorited;
    setFavorited(next);
    setBusy(true);
    try {
      const response = await fetch("/api/listing-favorites", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ listingId, favorited: next }),
      });
      const payload = (await response.json().catch(() => null)) as { favorited?: boolean; error?: string } | null;
      if (!response.ok) {
        setFavorited(!next);
        toast.error(payload?.error ?? "That didn't save.");
        return;
      }
      const confirmed = typeof payload?.favorited === "boolean" ? payload.favorited : next;
      setFavorited(confirmed);
      onChange?.(confirmed);
      toast.success(confirmed ? "Favorited — price changes, sales, and removals will ping you." : "Removed from your favorites.");
    } catch {
      setFavorited(!next);
      toast.error("That didn't save.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <button
      type="button"
      onClick={() => void toggle()}
      disabled={busy}
      aria-pressed={favorited}
      aria-label={favorited ? "Remove this listing from your favorites" : "Favorite this listing"}
      title={favorited ? "Favorited — tap to remove" : "Favorite this listing"}
      className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-white/15 text-[#f3ecdf] hover:bg-white/5 disabled:opacity-60"
    >
      <Heart className="size-5" aria-hidden fill={favorited ? "currentColor" : "none"} />
    </button>
  );
}
