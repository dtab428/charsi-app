import { Skeleton } from "@/components/ui/skeleton";

/**
 * The one home for every skeleton in the app. Each skeleton mirrors the
 * shape of the content it stands in for — same grid, same aspect ratios,
 * same paddings — so the page fills in without a layout jump when the
 * data lands. Built on the shared Skeleton primitive; add a new export
 * here instead of inlining a one-off block in a page.
 *
 * Surfaces use these two ways:
 * - Server pages get a `loading.tsx` next to `page.tsx` that renders one
 *   of the page shells below (marketplace, listing detail, card page,
 *   account, list-a-copy).
 * - Client components that fetch after mount render the matching
 *   skeleton while their data is null (collection tiles, trade rows,
 *   desk rows, market feed rows, Charsi listings, the card-page
 *   charts, the Reddit import preview).
 */

const BLOCK = "bg-white/10";

export function SiteHeaderSkeleton() {
  return (
    <header aria-hidden className="sticky top-0 z-30 border-b border-white/10 bg-[#14110e]/90 backdrop-blur-md">
      <div className="mx-auto flex max-w-[1200px] flex-wrap items-center justify-between gap-3 px-4 py-3">
        <Skeleton className={`h-8 w-24 ${BLOCK}`} />
        <Skeleton className={`h-8 w-40 rounded-full ${BLOCK}`} />
      </div>
    </header>
  );
}

export function PageHeaderSkeleton({ titleWidth = "w-64 sm:w-80", sub = true }: { titleWidth?: string; sub?: boolean }) {
  return (
    <div aria-hidden>
      <Skeleton className={`h-10 sm:h-12 ${titleWidth} ${BLOCK}`} />
      {sub ? <Skeleton className={`mt-2 h-4 w-full max-w-xl ${BLOCK}`} /> : null}
    </div>
  );
}

function PageShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen">
      <SiteHeaderSkeleton />
      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">{children}</main>
    </div>
  );
}

/** Mirrors ListingCard: tall card photo, title, meta line, condition pill, price, seller. */
export function ListingCardSkeleton() {
  return (
    <li aria-hidden className="flex min-w-0 flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#1c1814]/80">
      <Skeleton className={`aspect-[5/7] w-full rounded-none ${BLOCK}`} />
      <div className="flex min-w-0 flex-1 flex-col p-3 sm:p-4">
        <Skeleton className={`h-6 w-3/4 ${BLOCK}`} />
        <Skeleton className={`mt-1.5 h-3.5 w-1/2 ${BLOCK}`} />
        <Skeleton className={`mt-3 h-5 w-20 rounded-full ${BLOCK}`} />
        <Skeleton className={`mt-3 h-7 w-24 ${BLOCK}`} />
        <Skeleton className={`mt-auto h-3.5 w-16 pt-2 ${BLOCK}`} />
      </div>
    </li>
  );
}

export function ListingGridSkeleton({ count = 6 }: { count?: number }) {
  return (
    <ul aria-busy="true" aria-label="Loading listings" className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
      {Array.from({ length: count }, (_, index) => (
        <ListingCardSkeleton key={index} />
      ))}
    </ul>
  );
}

/** Mirrors the marketplace filter sidebar: labeled fields and the apply button. */
export function FiltersSkeleton() {
  return (
    <div aria-hidden className="flex flex-col gap-4">
      {["Year printed", "Set", "Print / edition", "Kind", "Grader", "Price (USD)"].map((label) => (
        <div key={label}>
          <Skeleton className={`mb-1.5 h-3 w-20 ${BLOCK}`} />
          <Skeleton className={`h-10 w-full rounded-lg ${BLOCK}`} />
        </div>
      ))}
      <Skeleton className={`h-10 w-full rounded-lg ${BLOCK}`} />
    </div>
  );
}

export function MarketplaceLoadingSkeleton() {
  return (
    <PageShell>
      <PageHeaderSkeleton />
      <div className="flex flex-col gap-6 lg:flex-row lg:items-start">
        <aside className="w-full shrink-0 lg:w-60">
          <FiltersSkeleton />
        </aside>
        <div className="flex min-w-0 flex-1 flex-col gap-4">
          <Skeleton className={`h-4 w-24 ${BLOCK}`} />
          <ListingGridSkeleton />
        </div>
      </div>
    </PageShell>
  );
}

/** Mirrors ListingDetail: photo column with a facts table, info column with title, price, and actions. */
export function ListingDetailSkeleton() {
  return (
    <PageShell>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,19rem)_minmax(0,1fr)]">
        <aside className="flex flex-col gap-4" aria-hidden>
          <Skeleton className={`aspect-[480/670] w-full rounded-xl ${BLOCK}`} />
          <div className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
            {Array.from({ length: 5 }, (_, index) => (
              <div key={index} className="flex items-center justify-between gap-4 py-1.5">
                <Skeleton className={`h-3.5 w-16 ${BLOCK}`} />
                <Skeleton className={`h-3.5 w-24 ${BLOCK}`} />
              </div>
            ))}
          </div>
        </aside>
        <div className="flex min-w-0 flex-col gap-5" aria-hidden>
          <Skeleton className={`h-9 sm:h-12 w-2/3 ${BLOCK}`} />
          <Skeleton className={`h-4 w-1/2 ${BLOCK}`} />
          <div className="flex flex-wrap items-baseline gap-4">
            <Skeleton className={`h-9 w-28 ${BLOCK}`} />
            <Skeleton className={`h-4 w-48 ${BLOCK}`} />
          </div>
          <Skeleton className={`h-4 w-full max-w-md ${BLOCK}`} />
          <Skeleton className={`h-4 w-40 ${BLOCK}`} />
          <div className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
            <Skeleton className={`mb-3 h-3 w-24 ${BLOCK}`} />
            <Skeleton className={`h-10 w-40 rounded-xl ${BLOCK}`} />
          </div>
        </div>
      </div>
    </PageShell>
  );
}

/** Mirrors a PriceChart section: heading + value, chart area, note line. */
export function ChartSkeleton({ title }: { title: string }) {
  return (
    <section aria-busy="true" aria-label={`Loading ${title}`} className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
      <div className="flex items-baseline justify-between gap-3">
        <Skeleton className={`h-3 w-40 ${BLOCK}`} />
        <Skeleton className={`h-7 w-24 ${BLOCK}`} />
      </div>
      <Skeleton className={`mt-3 h-[190px] w-full rounded-xl ${BLOCK}`} />
      <Skeleton className={`mt-3 h-3 w-3/4 ${BLOCK}`} />
    </section>
  );
}

/** Mirrors the RecentSolds section: heading, big median price, middle-half range, attribution. */
export function SoldsSkeleton() {
  return (
    <section aria-busy="true" aria-label="Loading recent sold prices" className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
      <Skeleton className={`mb-3 h-3 w-44 ${BLOCK}`} />
      <div className="flex flex-wrap items-baseline gap-x-3">
        <Skeleton className={`h-8 w-32 ${BLOCK}`} />
        <Skeleton className={`h-4 w-28 ${BLOCK}`} />
      </div>
      <Skeleton className={`mt-2 h-4 w-56 ${BLOCK}`} />
      <Skeleton className={`mt-4 h-3 w-40 ${BLOCK}`} />
      <Skeleton className={`mt-2 h-3 w-72 max-w-full ${BLOCK}`} />
    </section>
  );
}

/** Mirrors the CardPage shell: picture + facts on the left, title, picker, charts, market on the right. */
export function CardPageSkeleton() {
  return (
    <PageShell>
      <Skeleton className={`h-4 w-32 ${BLOCK}`} />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,19rem)_minmax(0,1fr)]">
        <aside className="flex flex-col gap-4" aria-hidden>
          <Skeleton className={`aspect-[480/670] w-full rounded-xl ${BLOCK}`} />
          <Skeleton className={`h-11 w-full rounded-xl ${BLOCK}`} />
          <div className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
            {Array.from({ length: 6 }, (_, index) => (
              <div key={index} className="flex items-center justify-between gap-4 py-1.5">
                <Skeleton className={`h-3.5 w-14 ${BLOCK}`} />
                <Skeleton className={`h-3.5 w-28 ${BLOCK}`} />
              </div>
            ))}
          </div>
        </aside>
        <div className="flex min-w-0 flex-col gap-5" aria-hidden>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex-1">
              <Skeleton className={`h-10 sm:h-12 w-2/3 ${BLOCK}`} />
              <Skeleton className={`mt-2 h-4 w-1/2 ${BLOCK}`} />
            </div>
            <Skeleton className={`h-8 w-32 rounded-full ${BLOCK}`} />
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <ChartSkeleton title="TCGplayer market price" />
            <ChartSkeleton title="Cardmarket 7-day average" />
          </div>
          <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
            <Skeleton className={`mb-3 h-3 w-28 ${BLOCK}`} />
            {Array.from({ length: 4 }, (_, index) => (
              <Skeleton key={index} className={`mb-1.5 h-[3.4rem] w-full rounded-xl ${BLOCK}`} />
            ))}
          </section>
          <SoldsSkeleton />
        </div>
      </div>
    </PageShell>
  );
}

/** Mirrors a collection/wishlist tile: card photo left, name, set line, condition pill, actions row. */
export function CollectionTileSkeleton() {
  return (
    <li aria-hidden className="flex gap-3 rounded-2xl border border-white/10 bg-[#1c1814]/80 p-3">
      <Skeleton className={`aspect-[245/342] w-24 shrink-0 rounded-md ${BLOCK}`} />
      <div className="flex min-w-0 flex-1 flex-col">
        <Skeleton className={`h-6 w-2/3 ${BLOCK}`} />
        <Skeleton className={`mt-1.5 h-3.5 w-1/2 ${BLOCK}`} />
        <Skeleton className={`mt-3 h-5 w-16 rounded-full ${BLOCK}`} />
        <div className="flex flex-wrap items-center gap-2 pt-3">
          <Skeleton className={`h-7 w-7 ${BLOCK}`} />
          <Skeleton className={`h-4 w-6 ${BLOCK}`} />
          <Skeleton className={`h-7 w-7 ${BLOCK}`} />
          <Skeleton className={`ml-auto h-4 w-24 ${BLOCK}`} />
        </div>
      </div>
    </li>
  );
}

export function CollectionGridSkeleton({ count = 6 }: { count?: number }) {
  return (
    <ul aria-busy="true" aria-label="Loading collection" className="grid items-start gap-3 md:grid-cols-2 xl:grid-cols-3">
      {Array.from({ length: count }, (_, index) => (
        <CollectionTileSkeleton key={index} />
      ))}
    </ul>
  );
}

/** Mirrors a trade post row: title, author/date, picture strip, matched-card lines. */
export function TradeRowSkeleton() {
  return (
    <div aria-hidden className="rounded-2xl border border-white/10 bg-[#1c1814] p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <Skeleton className={`h-5 w-3/4 ${BLOCK}`} />
        <Skeleton className={`h-3 w-24 ${BLOCK}`} />
      </div>
      <div className="mt-3 flex gap-2">
        <Skeleton className={`h-28 w-28 rounded-lg ${BLOCK}`} />
        <Skeleton className={`h-28 w-28 rounded-lg ${BLOCK}`} />
      </div>
      <Skeleton className={`mt-3 h-3.5 w-1/2 ${BLOCK}`} />
      <Skeleton className={`mt-2 h-3.5 w-1/3 ${BLOCK}`} />
    </div>
  );
}

/** Mirrors a desk result row: card photo left, name, heard line, market block. */
export function DeskRowSkeleton() {
  return (
    <li aria-hidden className="rounded-[24px] border border-white/10 bg-[#1c1814]/80 p-3 sm:p-5">
      <div className="flex gap-3 sm:gap-5">
        <Skeleton className={`aspect-[63/88] w-24 shrink-0 rounded-md sm:w-40 ${BLOCK}`} />
        <div className="min-w-0 flex-1">
          <Skeleton className={`h-8 w-1/2 ${BLOCK}`} />
          <Skeleton className={`mt-2 h-3.5 w-3/4 ${BLOCK}`} />
          <Skeleton className={`mt-1 h-3.5 w-1/2 ${BLOCK}`} />
          <div className="mt-4 flex gap-2">
            <Skeleton className={`h-[3.4rem] flex-1 rounded-xl ${BLOCK}`} />
            <Skeleton className={`h-[3.4rem] flex-1 rounded-xl ${BLOCK}`} />
          </div>
        </div>
      </div>
    </li>
  );
}

/** One market feed row — the same h-[3.4rem] row CardMarket renders per price line. */
export function FeedRowSkeleton({ label }: { label?: string }) {
  return label ? <Skeleton aria-label={label} className={`h-[3.4rem] w-full rounded-xl ${BLOCK}`} /> : <Skeleton aria-hidden className={`h-[3.4rem] w-full rounded-xl ${BLOCK}`} />;
}

/** One row of a text list (Charsi listings on a card page, account lists): label left, price right. */
export function ListRowSkeleton() {
  return (
    <div aria-hidden className="flex items-baseline justify-between gap-2 py-1">
      <Skeleton className={`h-4 w-2/3 ${BLOCK}`} />
      <Skeleton className={`h-5 w-20 ${BLOCK}`} />
    </div>
  );
}

export function CharsiListingsSkeleton() {
  return (
    <section aria-busy="true" aria-label="Loading Charsi listings" className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
      <Skeleton className={`mb-3 h-3 w-28 ${BLOCK}`} />
      {Array.from({ length: 3 }, (_, index) => (
        <ListRowSkeleton key={index} />
      ))}
    </section>
  );
}

/** Labeled form fields + submit button — the shape of the list-a-copy form. */
export function FormSkeleton({ fields = 4 }: { fields?: number }) {
  return (
    <div aria-busy="true" aria-label="Loading form" className="flex flex-col gap-5 rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
      {Array.from({ length: fields }, (_, index) => (
        <div key={index}>
          <Skeleton className={`mb-1.5 h-3 w-24 ${BLOCK}`} />
          <Skeleton className={`h-11 w-full rounded-xl ${BLOCK}`} />
        </div>
      ))}
      <Skeleton className={`h-10 w-36 rounded-xl ${BLOCK}`} />
    </div>
  );
}

/** Mirrors the import preview card: listing title, seller, photo thumbs, matched cards, price, save button. */
export function ImportPreviewSkeleton({ label = "Reading the Reddit post" }: { label?: string } = {}) {
  return (
    <div aria-busy="true" aria-label={label} className="flex flex-col gap-4 rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
      <div>
        <Skeleton className={`h-6 w-3/4 ${BLOCK}`} />
        <Skeleton className={`mt-2 h-3 w-48 ${BLOCK}`} />
      </div>
      <div className="flex flex-wrap gap-2">
        {Array.from({ length: 3 }, (_, index) => (
          <Skeleton key={index} className={`aspect-[120/168] w-20 rounded-md ${BLOCK}`} />
        ))}
      </div>
      <div>
        <Skeleton className={`mb-2 h-3 w-40 ${BLOCK}`} />
        <Skeleton className={`mb-2 h-5 w-2/3 ${BLOCK}`} />
        <Skeleton className={`h-5 w-1/2 ${BLOCK}`} />
      </div>
      <div className="flex items-center gap-2">
        <Skeleton className={`h-4 w-14 ${BLOCK}`} />
        <Skeleton className={`h-10 w-32 rounded-xl ${BLOCK}`} />
      </div>
      <Skeleton className={`h-10 w-36 rounded-xl ${BLOCK}`} />
    </div>
  );
}

/** Mirrors the account page: heading, then the signed-in, alerts, listings, offers, and orders sections. */
export function AccountSkeleton() {
  return (
    <PageShell>
      <PageHeaderSkeleton titleWidth="w-48" />
      <div className="flex flex-col gap-6" aria-hidden>
        {["Signed in", "Listing alerts", "My listings", "My offers", "Order history"].map((heading) => (
          <section key={heading} className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
            <Skeleton className={`mb-3 h-3 w-28 ${BLOCK}`} />
            <Skeleton className={`mb-2 h-4 w-2/3 ${BLOCK}`} />
            <Skeleton className={`h-4 w-1/2 ${BLOCK}`} />
          </section>
        ))}
      </div>
    </PageShell>
  );
}

/** Mirrors the order details page: back link + title, then stacked detail sections. */
export function OrderDetailsSkeleton() {
  return (
    <PageShell>
      <div aria-hidden>
        <Skeleton className={`mb-2 h-4 w-32 ${BLOCK}`} />
        <Skeleton className={`h-10 w-64 sm:w-80 ${BLOCK}`} />
      </div>
      <div className="flex flex-col gap-6" aria-hidden>
        {["Order", "Status", "Price breakdown", "Buyer & seller", "Shipping", "Payment"].map((heading) => (
          <section key={heading} className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
            <Skeleton className={`mb-3 h-3 w-28 ${BLOCK}`} />
            <Skeleton className={`mb-2 h-4 w-2/3 ${BLOCK}`} />
            <Skeleton className={`h-4 w-1/2 ${BLOCK}`} />
          </section>
        ))}
      </div>
    </PageShell>
  );
}
