import type { Metadata } from "next";
import Link from "next/link";
import { ListFilter } from "lucide-react";
import { SiteHeader } from "@/components/account-menu";
import { CharsiSoldSales } from "@/components/charsi-sold-sales";
import { FiltersCollapse } from "@/components/filters-collapse";
import { DatabaseSetupNotice, ListingGrid, Pagination } from "@/components/listings";
import { getCatalog } from "@/lib/catalog";
import { DatabaseUnavailableError, dbConfigured } from "@/lib/db";
import { listDiscordServers } from "@/lib/discord-scrape-store";
import { releaseYear } from "@/lib/format";
import { GRADE_OPTIONS, GRADING_COMPANIES, PRINT_SLUG_OPTIONS, hasActiveFilters, listingsHref, parseListingParams, type ListingFilters, type SearchParamsInput } from "@/lib/listing-filters";
import { candidateCardIds, listListingsPage } from "@/lib/marketplace-store";
import { getCharsiInternalSales } from "@/lib/price-history";
import { printingName } from "@/lib/printing";
import { CTA_LINK_CLASS } from "@/lib/cta-link";

export const metadata: Metadata = { title: "Marketplace · Charsi" };

const FIELD = "w-full rounded-lg border border-white/10 bg-[#1c1814] px-2.5 py-2 text-sm text-[#f3ecdf]";
const LABEL = "mb-1 block text-xs font-medium tracking-wide text-[#b3a694] uppercase";

/** Grade scope a sold filter maps to: "raw" for raw, "PSA-8" for a graded company+grade. */
function soldGradeScope(filters: ListingFilters): string | undefined {
  if (filters.kind === "raw") return "raw";
  if (filters.company && filters.grade) return `${filters.company}-${filters.grade}`;
  return undefined;
}

/** Company prefix when a grader is picked but no grade — "PSA" matches every PSA-*. */
function soldGradeCompany(filters: ListingFilters): string | undefined {
  if (filters.kind === "raw" || !filters.company || filters.grade) return undefined;
  return filters.company;
}

export default async function ListingsPage({ searchParams }: { searchParams: Promise<SearchParamsInput> }) {
  const parsed = parseListingParams(await searchParams);
  const { filters } = parsed;
  let page = null as Awaited<ReturnType<typeof listListingsPage>> | null;
  let soldPage = null as Awaited<ReturnType<typeof getCharsiInternalSales>> | null;
  let servers: Awaited<ReturnType<typeof listDiscordServers>> = [];
  let unconfigured = false;
  try {
    if (filters.sold) {
      // The Sold view reads Charsi's own sales (price_sales source
      // 'charsi_internal'), never the orders table — a sale lands
      // there from the Stripe webhook's paid gate and is deduped by
      // item_id, so a sale appears exactly once.
      if (!dbConfigured()) {
        unconfigured = true;
      } else {
        const soldCardIds = candidateCardIds(filters.year, filters.setId);
        if (soldCardIds !== null && soldCardIds.length === 0) {
          soldPage = { rows: [], total: 0, page: 1, pageSize: parsed.pageSize, totalPages: 1 };
        } else {
          soldPage = await getCharsiInternalSales(
            {
              cardId: filters.cardId,
              cardIds: soldCardIds ?? undefined,
              printSlug: filters.printSlug,
              gradeScope: soldGradeScope(filters),
              gradeCompany: soldGradeCompany(filters),
              minPriceCents: filters.minPriceCents,
              maxPriceCents: filters.maxPriceCents,
            },
            parsed.page,
            parsed.pageSize,
          );
        }
      }
    } else {
      page = await listListingsPage({ ...filters, status: "active" }, parsed.page, parsed.pageSize);
    }
    servers = await listDiscordServers();
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) unconfigured = true;
    else throw error;
  }

  // Filter options come from the catalog, so the sidebar only ever offers
  // years and sets that exist. Computed here, not at build time.
  const catalog = getCatalog();
  const years = [...new Set([...catalog.sets.values()].map((set) => releaseYear(set.released)).filter(Boolean))].sort((a, b) => Number(b) - Number(a));
  const sets = [...catalog.sets.values()].sort((a, b) => (b.released < a.released ? -1 : b.released > a.released ? 1 : a.name.localeCompare(b.name)));
  const activeFilters = hasActiveFilters(filters);
  // "Clear filters" only shows when a narrowing filter exists — sold
  // alone is not clearable, or the link would reload the same page.
  const hasClearableFilters = hasActiveFilters({ ...filters, sold: undefined });
  const activeCount = [filters.year, filters.setId, filters.printSlug, filters.kind, filters.company, filters.grade, filters.minPriceCents, filters.maxPriceCents, filters.cardId, filters.listingType, filters.sort, filters.guildId, filters.sold].filter(
    (value) => value !== undefined && value !== null && value !== "",
  ).length;
  // Clearing keeps the card context (a card page links here) and the
  // sold view — dropping sold would silently switch the user back
  // to active listings.
  const clearHref = listingsHref(
    { ...(filters.cardId ? { cardId: filters.cardId } : {}), ...(filters.sold ? { sold: true } : {}) },
    1,
    20,
  );
  // In sold mode the empty state differs: with no narrowing filter
  // it is "no Charsi sales exist yet" (the expected live state until
  // checkout lands); with one it is "nothing matches".
  const soldNarrowed = [filters.year, filters.setId, filters.printSlug, filters.kind, filters.company, filters.grade, filters.minPriceCents, filters.maxPriceCents, filters.cardId].some(
    (value) => value !== undefined && value !== null && value !== "",
  );

  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
        <div>
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">Marketplace</h1>
          <p className="mt-2 text-sm text-[#b3a694]">
            {filters.sold ? (
              "Sales completed on Charsi, newest first — every row is a sale that happened on this marketplace."
            ) : (
              <>
                Cards listed by Charsi sellers, one exact print at a time. Prices are in USD. List a copy from your own collection to get started, or{" "}
                <Link href="/listings/import" className="text-[#ecd0ab] hover:underline">
                  import one of your r/pkmntcgtrades posts
                </Link>{" "}
                as a draft.
              </>
            )}
          </p>
        </div>
        {unconfigured ? (
          <DatabaseSetupNotice />
        ) : (
          <div className="flex flex-col gap-6 lg:flex-row lg:items-start">
            <aside className="w-full shrink-0 lg:w-60">
              <FiltersCollapse activeCount={activeCount}>
              <form method="get" action="/listings" className="flex flex-col gap-4">
                {filters.cardId ? <input type="hidden" name="card" value={filters.cardId} /> : null}
                <div className="flex items-center gap-2">
                  <input type="checkbox" id="filter-sold" name="sold" value="1" defaultChecked={filters.sold} className="size-4 shrink-0 accent-[#d4a574]" />
                  <label htmlFor="filter-sold" className="text-sm text-[#f3ecdf]">
                    Sold only — sales completed on Charsi
                  </label>
                </div>
                <div>
                  <label htmlFor="filter-year" className={LABEL}>
                    Year printed
                  </label>
                  <select id="filter-year" name="year" defaultValue={filters.year ? String(filters.year) : ""} className={FIELD}>
                    <option value="">Any year</option>
                    {years.map((year) => (
                      <option key={year} value={year}>
                        {year}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="filter-set" className={LABEL}>
                    Set
                  </label>
                  <select id="filter-set" name="set" defaultValue={filters.setId ?? ""} className={FIELD}>
                    <option value="">Any set</option>
                    {sets.map((set) => (
                      <option key={set.id} value={set.id}>
                        {set.name} ({releaseYear(set.released)})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="filter-print" className={LABEL}>
                    Print / edition
                  </label>
                  <select id="filter-print" name="print" defaultValue={filters.printSlug ?? ""} className={FIELD}>
                    <option value="">Any print</option>
                    {PRINT_SLUG_OPTIONS.map((slug) => (
                      <option key={slug} value={slug}>
                        {printingName(slug)}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="filter-kind" className={LABEL}>
                    Kind
                  </label>
                  <select id="filter-kind" name="kind" defaultValue={filters.kind ?? ""} className={FIELD}>
                    <option value="">Raw or graded</option>
                    <option value="raw">Raw</option>
                    <option value="graded">Graded</option>
                  </select>
                </div>
                {filters.sold ? null : (
                  <div>
                    <label htmlFor="filter-type" className={LABEL}>
                      Type
                    </label>
                    <select id="filter-type" name="type" defaultValue={filters.listingType ?? ""} className={FIELD}>
                      <option value="">Fixed price or auction</option>
                      <option value="fixed">Fixed price</option>
                      <option value="auction">Auctions</option>
                    </select>
                  </div>
                )}
                {filters.sold ? null : (
                  <div>
                    <label htmlFor="filter-sort" className={LABEL}>
                      Sort
                    </label>
                    <select id="filter-sort" name="sort" defaultValue={filters.sort === "endingSoonest" ? "ending" : filters.sort === "newest" ? "newest" : ""} className={FIELD}>
                      <option value="">Newest first</option>
                      <option value="newest">Newest first</option>
                      <option value="ending">Ending soonest</option>
                    </select>
                  </div>
                )}
                {filters.sold || servers.length === 0 ? null : (
                  <div>
                    <label htmlFor="filter-guild" className={LABEL}>
                      Discord server
                    </label>
                    <select id="filter-guild" name="guild" defaultValue={filters.guildId ?? ""} className={FIELD}>
                      <option value="">Any server</option>
                      {servers.map((server) => (
                        <option key={server.guildId} value={server.guildId}>
                          {server.name || server.guildId}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="filter-company" className={LABEL}>
                      Grader
                    </label>
                    <select id="filter-company" name="company" defaultValue={filters.company ?? ""} className={FIELD}>
                      <option value="">Any</option>
                      {GRADING_COMPANIES.map((company) => (
                        <option key={company} value={company}>
                          {company}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="filter-grade" className={LABEL}>
                      Grade
                    </label>
                    <select id="filter-grade" name="grade" defaultValue={filters.grade ?? ""} className={FIELD}>
                      <option value="">Any</option>
                      {GRADE_OPTIONS.map((grade) => (
                        <option key={grade} value={grade}>
                          {grade}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div>
                  <span className={LABEL}>Price (USD)</span>
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      name="min"
                      min="0"
                      step="0.01"
                      inputMode="decimal"
                      placeholder="Min"
                      aria-label="Minimum price in dollars"
                      defaultValue={filters.minPriceCents !== undefined ? String(filters.minPriceCents / 100) : ""}
                      className={FIELD}
                    />
                    <span aria-hidden="true" className="text-[#b3a694]">
                      –
                    </span>
                    <input
                      type="number"
                      name="max"
                      min="0"
                      step="0.01"
                      inputMode="decimal"
                      placeholder="Max"
                      aria-label="Maximum price in dollars"
                      defaultValue={filters.maxPriceCents !== undefined ? String(filters.maxPriceCents / 100) : ""}
                      className={FIELD}
                    />
                  </div>
                </div>
                <button type="submit" className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#d4a574] px-3 py-2 text-sm font-medium text-[#1c1814] hover:bg-[#e2bd8d]">
                  <ListFilter className="size-4 shrink-0" aria-hidden />
                  Apply filters
                </button>
                {hasClearableFilters ? (
                  <Link href={clearHref} className={CTA_LINK_CLASS}>
                    Clear filters
                  </Link>
                ) : null}
              </form>
              </FiltersCollapse>
            </aside>
            <div className="min-w-0 flex-1">
              {filters.sold ? (
                soldPage && soldPage.total > 0 ? (
                  <div className="flex flex-col gap-4">
                    <p className="text-sm text-[#b3a694]">
                      {soldPage.total} {soldPage.total === 1 ? "sale" : "sales"} on Charsi
                      {soldPage.totalPages > 1 ? ` · page ${soldPage.page} of ${soldPage.totalPages}` : ""}
                    </p>
                    <CharsiSoldSales sales={soldPage.rows} />
                    <Pagination total={soldPage.total} page={soldPage.page} pageSize={soldPage.pageSize} totalPages={soldPage.totalPages} filters={filters} />
                  </div>
                ) : (
                  <p className="rounded-2xl border border-dashed border-white/15 p-8 text-center text-sm text-[#b3a694]">
                    {soldNarrowed
                      ? "No Charsi sales match these filters. Try widening the price range or clearing a filter."
                      : "No sales on Charsi yet. Sales completed on Charsi will appear here once the first sale completes."}
                  </p>
                )
              ) : page && page.total > 0 ? (
                <div className="flex flex-col gap-4">
                  <p className="text-sm text-[#b3a694]">
                    {page.total} {page.total === 1 ? "listing" : "listings"}
                    {page.totalPages > 1 ? ` · page ${page.page} of ${page.totalPages}` : ""}
                    {filters.cardId && page.items[0]?.card ? ` for ${page.items[0].card.name}` : ""}
                    {filters.guildId ? (
                      <>
                        {" · "}
                        <Link href={`/servers/${filters.guildId}`} className="text-[#ecd0ab] hover:underline">
                          Visit {servers.find((server) => server.guildId === filters.guildId)?.name || "this server"}&apos;s storefront →
                        </Link>
                      </>
                    ) : null}
                  </p>
                  <ListingGrid listings={page.items} />
                  <Pagination total={page.total} page={page.page} pageSize={page.pageSize} totalPages={page.totalPages} filters={filters} />
                </div>
              ) : (
                <p className="rounded-2xl border border-dashed border-white/15 p-8 text-center text-sm text-[#b3a694]">
                  {activeFilters
                    ? "No listings match these filters. Try widening the price range or clearing a filter."
                    : "Nothing listed yet. Open a card in your collection and list a copy — it takes a price and a note."}
                </p>
              )}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
