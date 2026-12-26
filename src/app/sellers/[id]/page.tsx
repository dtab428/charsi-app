import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { SiteHeader } from "@/components/account-menu";
import { DatabaseSetupNotice, ListingGrid } from "@/components/listings";
import { DatabaseUnavailableError } from "@/lib/db";
import { DEFAULT_PAGE_SIZE } from "@/lib/listing-filters";
import { listListingsPage } from "@/lib/marketplace-store";
import { resolveSellerProfile, sellerHref } from "@/lib/seller-profile";
import { getSellerUserRow } from "@/lib/seller-profile-store";

type Params = Promise<{ id: string }>;
type SearchParams = Promise<{ page?: string }>;

/**
 * Public seller profile (v1): who the seller is and their active
 * listings — the eBay seller page equivalent. No customization yet:
 * the header below is one block, so a future background / SVG flair
 * (from a `users.profile` field) slots in there without touching the
 * listings. Unknown sellers 404; a seller with no active listings
 * still shows their identity with an empty state.
 */
export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { id } = await params;
  const user = await getSellerUserRow(id).catch(() => null);
  const name = user?.name.trim() ? user.name : "Seller";
  return { title: `${name} · Charsi` };
}

function memberSinceLine(isoDate: string): string {
  const parsed = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return "";
  return `Member since ${parsed.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" })}`;
}

function profileHref(id: string, page: number): string {
  return page <= 1 ? sellerHref(id) : `${sellerHref(id)}?page=${page}`;
}

/** Prev / numbered pages / next for one seller's listings. Plain links, so the view stays a shareable URL. */
function SellerPagination({ sellerId, page, totalPages }: { sellerId: string; page: number; totalPages: number }) {
  if (totalPages <= 1) return null;
  const link = "inline-flex min-h-11 items-center justify-center rounded-lg border border-white/10 px-4 py-2 text-sm text-[#f3ecdf] hover:border-white/30";
  const window: number[] = [...new Set([1, totalPages, page - 1, page, page + 1])]
    .filter((entry) => entry >= 1 && entry <= totalPages)
    .sort((a, b) => a - b);
  return (
    <nav aria-label="Seller listings pages" className="flex flex-wrap items-center gap-1.5">
      {page > 1 ? (
        <Link href={profileHref(sellerId, page - 1)} className={link} aria-label="Previous page">
          ← Prev
        </Link>
      ) : (
        <span aria-hidden="true" className={`${link} cursor-not-allowed opacity-40`}>
          ← Prev
        </span>
      )}
      {window.map((entry, index) => {
        const previous = window[index - 1];
        const gap = previous !== undefined && entry - previous > 1;
        return (
          <span key={entry} className="contents">
            {gap ? (
              <span aria-hidden="true" className="px-1 text-sm text-[#b3a694]">
                …
              </span>
            ) : null}
            {entry === page ? (
              <span aria-current="page" className="inline-flex min-h-11 items-center justify-center rounded-lg border border-[#d4a574] bg-[#d4a574]/15 px-4 py-2 text-sm font-medium text-[#f3ecdf]">
                {entry}
              </span>
            ) : (
              <Link href={profileHref(sellerId, entry)} className={link} aria-label={`Page ${entry}`}>
                {entry}
              </Link>
            )}
          </span>
        );
      })}
      {page < totalPages ? (
        <Link href={profileHref(sellerId, page + 1)} className={link} aria-label="Next page">
          Next →
        </Link>
      ) : (
        <span aria-hidden="true" className={`${link} cursor-not-allowed opacity-40`}>
          Next →
        </span>
      )}
    </nav>
  );
}

export default async function SellerProfilePage({ params, searchParams }: { params: Params; searchParams: SearchParams }) {
  const { id } = await params;
  const query = await searchParams;
  const requestedPage = Number.parseInt(query.page ?? "", 10);
  const pageNumber = Number.isFinite(requestedPage) && requestedPage > 0 ? requestedPage : 1;
  let user = null as Awaited<ReturnType<typeof getSellerUserRow>>;
  let page = null as Awaited<ReturnType<typeof listListingsPage>> | null;
  let unconfigured = false;
  try {
    user = await getSellerUserRow(id);
    page = await listListingsPage({ sellerId: id, status: "active" }, pageNumber, DEFAULT_PAGE_SIZE);
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) unconfigured = true;
    else throw error;
  }

  if (unconfigured) {
    return (
      <div className="min-h-screen">
        <SiteHeader />
        <main className="mx-auto w-full max-w-[1200px] px-4 py-6">
          <DatabaseSetupNotice />
        </main>
      </div>
    );
  }

  let identity = resolveSellerProfile({ user, latestListing: page?.items[0] ?? null });
  if (!identity.known && (page?.total ?? 0) === 0) {
    // No active listings and no users row: the seller may still exist
    // with only sold/cancelled listings. One cheap check before 404ing.
    const any = await listListingsPage({ sellerId: id, status: "all" }, 1, 10).catch(() => null);
    identity = resolveSellerProfile({ user, latestListing: any?.items[0] ?? null });
  }
  if (!identity.known) notFound();

  const since = identity.memberSince ? memberSinceLine(identity.memberSince) : "";
  const total = page?.total ?? 0;
  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
        {/* Profile header — the customization seam: a future background /
            SVG flair renders in this block, above the identity row. */}
        <div className="flex items-center gap-4">
          {identity.avatarUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={identity.avatarUrl} alt="" width={80} height={80} className="size-20 shrink-0 rounded-full border border-white/15" />
          ) : (
            <span aria-hidden="true" className="flex size-20 shrink-0 items-center justify-center rounded-full border border-white/15 bg-[#2a241e] font-serif text-3xl text-[#ecd0ab]">
              {identity.name.slice(0, 1).toUpperCase()}
            </span>
          )}
          <div className="min-w-0">
            <h1 className="truncate font-serif text-4xl leading-none tracking-tight sm:text-5xl">{identity.name}</h1>
            {identity.username ? <p className="mt-1 text-sm text-[#b3a694]">@{identity.username} on Discord</p> : null}
            <p className="mt-2 text-sm text-[#b3a694]">
              {since ? `${since} · ` : ""}
              {total} active listing{total === 1 ? "" : "s"}
            </p>
          </div>
        </div>
        {total === 0 ? (
          <p className="rounded-2xl border border-dashed border-white/15 p-6 text-sm text-[#b3a694]">No active listings yet.</p>
        ) : (
          <>
            <ListingGrid listings={page?.items ?? []} />
            <SellerPagination sellerId={id} page={page?.page ?? 1} totalPages={page?.totalPages ?? 1} />
          </>
        )}
      </main>
    </div>
  );
}
