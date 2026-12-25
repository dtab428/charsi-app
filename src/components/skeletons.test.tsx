import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
  AccountSkeleton,
  CardPageSkeleton,
  CharsiListingsSkeleton,
  ChartSkeleton,
  CollectionGridSkeleton,
  DeskRowSkeleton,
  FeedRowSkeleton,
  FiltersSkeleton,
  FormSkeleton,
  ImportPreviewSkeleton,
  ListingCardSkeleton,
  ListingDetailSkeleton,
  ListingGridSkeleton,
  MarketplaceLoadingSkeleton,
  OrderDetailsSkeleton,
  PageHeaderSkeleton,
  SiteHeaderSkeleton,
  SoldsSkeleton,
  TradeRowSkeleton,
} from "./skeletons";

// Skeletons are the shared loading UI: one set of shape-matched pieces
// reused everywhere, built on the Skeleton primitive. Every skeleton must
// render pulsing blocks, and grid skeletons must render the count asked
// for — a silent empty render would leave the page blank while loading.
const PULSE = /animate-pulse/;

function html(element: React.ReactElement): string {
  return renderToStaticMarkup(element);
}

test("every shared skeleton renders pulsing blocks", () => {
  const rendered = [
    html(<SiteHeaderSkeleton />),
    html(<PageHeaderSkeleton />),
    html(<ListingCardSkeleton />),
    html(<ListingGridSkeleton />),
    html(<FiltersSkeleton />),
    html(<MarketplaceLoadingSkeleton />),
    html(<ListingDetailSkeleton />),
    html(<ChartSkeleton title="TCGplayer market price" />),
    html(<SoldsSkeleton />),
    html(<CardPageSkeleton />),
    html(<CollectionGridSkeleton />),
    html(<TradeRowSkeleton />),
    html(<DeskRowSkeleton />),
    html(<FeedRowSkeleton />),
    html(<CharsiListingsSkeleton />),
    html(<FormSkeleton />),
    html(<ImportPreviewSkeleton />),
    html(<AccountSkeleton />),
    html(<OrderDetailsSkeleton />),
  ];
  for (const markup of rendered) assert.match(markup, PULSE);
});

test("listing grid skeleton renders the requested number of cards", () => {
  const markup = html(<ListingGridSkeleton count={6} />);
  assert.equal(markup.match(/aspect-\[5\/7\]/g)?.length, 6);
  const three = html(<ListingGridSkeleton count={3} />);
  assert.equal(three.match(/aspect-\[5\/7\]/g)?.length, 3);
});

test("collection grid skeleton renders the requested number of tiles", () => {
  const markup = html(<CollectionGridSkeleton count={6} />);
  assert.equal(markup.match(/aspect-\[245\/342\]/g)?.length, 6);
});

test("collection tiles hug their own height so a short raw tile never strands its price above a void", () => {
  // A graded slab is much taller than a raw picture; stretching short
  // tiles to the row height left the raw price floating above a gap.
  const collection = readFileSync(new URL("../components/collection.tsx", import.meta.url), "utf8");
  assert.match(collection, /<ul className="grid items-start gap-3 md:grid-cols-2 xl:grid-cols-3">/);
  const skeleton = html(<CollectionGridSkeleton count={2} />);
  assert.match(skeleton, /grid items-start gap-3 md:grid-cols-2 xl:grid-cols-3/);
});

test("tile actions flow after the content and never crush the list link", () => {
  // A tall slab sets the tile height, so bottom-pinning the stepper with
  // mt-auto stranded it at the bottom of graded tiles; and one crowded
  // flex row wrapped "List this copy" onto three lines on collection tiles.
  const collection = readFileSync(new URL("../components/collection.tsx", import.meta.url), "utf8");
  assert.match(collection, /<div className="flex flex-wrap items-center gap-2 pt-3">/);
  assert.doesNotMatch(collection, /mt-auto flex items-center gap-2 pt-3/);
  assert.match(collection, /className="ml-auto inline-flex shrink-0 items-center gap-1\.5 whitespace-nowrap text-sm text-\[#ecd0ab\] hover:underline"/);
  const skeleton = html(<CollectionGridSkeleton count={1} />);
  assert.doesNotMatch(skeleton, /mt-auto/);
  assert.match(skeleton, /flex flex-wrap items-center gap-2 pt-3/);
});

test("loading shells exist for every server-rendered page that awaits data", () => {
  for (const route of ["listings", "listings/[id]", "card/[id]/[[...printing]]", "account", "listings/new"]) {
    const source = readFileSync(new URL(`../app/${route}/loading.tsx`, import.meta.url), "utf8");
    assert.match(source, /export default function Loading/);
  }
});

test("card page streams sold prices and price history behind Suspense with skeleton fallbacks", () => {
  const source = readFileSync(new URL("../app/card/[id]/[[...printing]]/page.tsx", import.meta.url), "utf8");
  assert.match(source, /<Suspense fallback=\{<SoldsSkeleton \/>\}>/);
  assert.match(source, /<Suspense fallback=\{<ChartSkeleton title="Sold price history" \/>\}>/);
});
