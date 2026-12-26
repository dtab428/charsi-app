import type { Metadata } from "next";
import Link from "next/link";
import { ListFilter } from "lucide-react";
import { SiteHeader } from "@/components/account-menu";
import { FiltersCollapse } from "@/components/filters-collapse";
import { DatabaseSetupNotice, ListingGrid, Pagination } from "@/components/listings";
import { getCatalog } from "@/lib/catalog";
import { DatabaseUnavailableError } from "@/lib/db";
import { listDiscordServers } from "@/lib/discord-scrape-store";
import { releaseYear } from "@/lib/format";
import { GRADE_OPTIONS, GRADING_COMPANIES, PRINT_SLUG_OPTIONS, hasActiveFilters, listingsHref, parseListingParams, type SearchParamsInput } from "@/lib/listing-filters";
import { listListingsPage } from "@/lib/marketplace-store";
import { printingName } from "@/lib/printing";
import { CTA_LINK_CLASS } from "@/lib/cta-link";

export const metadata: Metadata = { title: "Marketplace · Charsi" };

const FIELD = "w-full rounded-lg border border-white/10 bg-[#1c1814] px-2.5 py-2 text-sm text-[#f3ecdf]";
const LABEL = "mb-1 block text-xs font-medium tracking-wide text-[#b3a694] uppercase";

export default async function ListingsPage({ searchParams }: { searchParams: Promise<SearchParamsInput> }) {
  const parsed = parseListingParams(await searchParams);
  const { filters } = parsed;
  let page = null as Awaited<ReturnType<typeof listListingsPage>> | null;
  let servers: Awaited<ReturnType<typeof listDiscordServers>> = [];
  let unconfigured = false;
  try {
    page = await listListingsPage({ ...filters, status: "active" }, parsed.page, parsed.pageSize);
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
  const activeCount = [filters.year, filters.setId, filters.printSlug, filters.kind, filters.company, filters.grade, filters.minPriceCents, filters.maxPriceCents, filters.cardId, filters.listingType, filters.sort, filters.guildId].filter(
    (value) => value !== undefined && value !== null && value !== "",
  ).length;
  const clearHref = listingsHref(filters.cardId ? { cardId: filters.cardId } : {}, 1, 20);

  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
        <div>
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">Marketplace</h1>
          <p className="mt-2 text-sm text-[#b3a694]">
            Cards listed by Charsi sellers, one exact print at a time. Prices are in USD. List a copy from your own collection to get started, or{" "}
            <Link href="/listings/import" className="text-[#ecd0ab] hover:underline">
              import one of your r/pkmntcgtrades posts
            </Link>{" "}
            as a draft.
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
                {servers.length > 0 ? (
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
                ) : null}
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
                {activeFilters ? (
                  <Link href={clearHref} className={CTA_LINK_CLASS}>
                    Clear filters
                  </Link>
                ) : null}
              </form>
              </FiltersCollapse>
            </aside>
            <div className="min-w-0 flex-1">
              {page && page.total > 0 ? (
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
