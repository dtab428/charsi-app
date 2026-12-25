"use client";

import { useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";

/**
 * Listing freshness split (Dec 25, Dan): a listing older than ~8 days
 * didn't sell yet, so it's niche — it goes behind pagination instead of
 * taking up real estate. The split NEVER re-sorts: each group keeps the
 * input order exactly (auctions ending soonest first, Buy It Now newest
 * first — Dan's standing default sort). Older listings are paginated,
 * never hidden or deleted.
 *
 * Page-1 cap (Dec 25, Dan): even among fresh listings a busy modern card
 * can have hundreds posted in the last couple of days, so the first page
 * is capped at 20. A quiet vintage card with four or five listings shows
 * them all — no hiding, no cap needed there.
 */
export const STALE_LISTING_DAYS = 8;
export const FIRST_PAGE_SIZE = 20;
export const OLDER_PAGE_SIZE = 20;

const STALE_MS = STALE_LISTING_DAYS * 24 * 60 * 60 * 1000;

/** Stale iff a valid listed date is more than 8 days old. Undated or
    invalid dates are fresh — never bury a listing we can't date. */
export function isStaleListing(dateMs: number | null | undefined, now = Date.now()): boolean {
  if (dateMs == null || !Number.isFinite(dateMs)) return false;
  return now - dateMs > STALE_MS;
}

/** Split a list into fresh and stale, preserving the input order inside
    each group — no re-sort. `dateOf` returns the listed date (ms epoch)
    or null when unknown. */
export function splitFreshStale<T>(
  items: readonly T[],
  dateOf: (item: T) => number | null | undefined,
  now = Date.now(),
): { fresh: T[]; stale: T[] } {
  const fresh: T[] = [];
  const stale: T[] = [];
  for (const item of items) (isStaleListing(dateOf(item), now) ? stale : fresh).push(item);
  return { fresh, stale };
}

function MoreButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-[var(--hatch-widget-border)] bg-[var(--hatch-widget-surface)] px-4 py-2.5 text-sm font-medium text-[var(--hatch-widget-text)] hover:bg-[var(--hatch-widget-surface-muted)]"
    >
      {children}
    </button>
  );
}

type FreshFirstListProps<T> = {
  /** All rows, already in display order (never re-sorted here). */
  items: readonly T[];
  dateOf: (item: T) => number | null | undefined;
  /** Render one item as an <li>. Rows are <li>s inside a <ul>, so the
      render callback must return an <li>, never a <div>. */
  renderItem: (item: T, index: number) => ReactNode;
  /** Page-1 cap for fresh rows (default 20). */
  firstPageSize?: number;
  /** Rows per older-listings page (default 20). */
  olderPageSize?: number;
  /** "now" for the freshness split — injected in tests so the boundary
      never depends on a fixed date. */
  now?: number;
  /** Initial fresh rows shown (test seam; default firstPageSize). */
  initialShown?: number;
  /** Start with older listings expanded (test seam; default collapsed). */
  initialOlderOpen?: boolean;
};

/**
 * Renders a listing list with Dan's freshness rules: fresh rows first
 * (capped at `firstPageSize` on page 1, "Show more listings" pages
 * through the rest), then listings older than 8 days behind a
 * "Show older listings (N)" button, paged at `olderPageSize`. When there
 * are no fresh rows the first page of stale rows shows directly (with the
 * older label) so the section is never just a button.
 */
export function FreshFirstList<T>({
  items,
  dateOf,
  renderItem,
  firstPageSize = FIRST_PAGE_SIZE,
  olderPageSize = OLDER_PAGE_SIZE,
  now = Date.now(),
  initialShown,
  initialOlderOpen = false,
}: FreshFirstListProps<T>) {
  const { fresh, stale } = splitFreshStale(items, dateOf, now);
  const [freshShown, setFreshShown] = useState(initialShown ?? firstPageSize);
  const [olderOpen, setOlderOpen] = useState(initialOlderOpen);
  const [olderShown, setOlderShown] = useState(olderPageSize);

  const visibleFresh = fresh.slice(0, freshShown);
  const visibleStale = stale.slice(0, olderShown);
  const olderLabel = `Older listings — listed more than ${STALE_LISTING_DAYS} days ago`;

  return (
    <>
      {visibleFresh.map((item, i) => renderItem(item, i))}
      {fresh.length > freshShown ? (
        <li>
          <MoreButton onClick={() => setFreshShown((n) => n + firstPageSize)}>
            Show more listings ({fresh.length - freshShown} more)
          </MoreButton>
        </li>
      ) : null}
      {stale.length > 0 ? (
        <>
          {olderOpen || fresh.length === 0 ? (
            <>
              <li className="pt-3 text-xs font-medium uppercase tracking-wide text-[var(--hatch-widget-muted)]">
                {olderLabel}
              </li>
              {visibleStale.map((item, i) => renderItem(item, fresh.length + i))}
              {stale.length > olderShown ? (
                <li>
                  <MoreButton onClick={() => setOlderShown((n) => n + olderPageSize)}>
                    Show more older listings ({stale.length - olderShown} more)
                  </MoreButton>
                </li>
              ) : null}
              {fresh.length > 0 ? (
                <li>
                  <MoreButton onClick={() => setOlderOpen(false)}>Hide older listings</MoreButton>
                </li>
              ) : null}
            </>
          ) : (
            <li>
              <MoreButton
                onClick={() => {
                  setOlderOpen(true);
                  setOlderShown(olderPageSize);
                }}
              >
                <ChevronDown className="size-4 shrink-0" aria-hidden />
                Show older listings ({stale.length})
              </MoreButton>
            </li>
          )}
        </>
      ) : null}
    </>
  );
}
