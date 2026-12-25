import type { Metadata } from "next";
import Link from "next/link";
import { ExternalLink } from "lucide-react";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ListingSalesView } from "@/components/listing-sales";
import { PriceHistoryChart } from "@/components/price-history-chart";
import { SealedWatchButton } from "@/components/sealed-watch-button";
import { ChartSkeleton, SoldsSkeleton } from "@/components/skeletons";
import { getPriceSales } from "@/lib/price-history";
import { compSummaryForPrint } from "@/lib/sales-ingest";
import { findSealedProduct, sealedDisplayName, sealedEbaySearchUrl, sealedPrintKey, sealedSet, sealedTypeLabel, SEALED_GRADE_SCOPE } from "@/lib/sealed";

type Params = Promise<{ id: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { id } = await params;
  const product = findSealedProduct(id);
  if (!product) return { title: "Sealed product not found · Charsi" };
  const set = sealedSet(product);
  return {
    title: `${product.name} · ${set.name} · Charsi`,
    description: `Prices, recent sales, live listings and price history for the ${product.name} from ${set.name}.`,
  };
}

async function SealedSales({ productId }: { productId: string }) {
  const key = sealedPrintKey(productId);
  const [summary, sales] = await Promise.all([
    compSummaryForPrint(key, SEALED_GRADE_SCOPE).catch(() => null),
    getPriceSales(key, SEALED_GRADE_SCOPE).catch(() => []),
  ]);
  return <ListingSalesView scope={SEALED_GRADE_SCOPE} summary={summary} sales={sales} priceCents={null} />;
}

export default async function Page({ params }: { params: Params }) {
  const { id } = await params;
  const product = findSealedProduct(id);
  if (!product) notFound();
  const set = sealedSet(product);
  const key = sealedPrintKey(product.id);
  const packs = product.packs === 1 ? "1 pack" : `${product.packs} packs`;
  return (
    <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
      <header className="flex flex-col gap-3">
        <p className="text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">
          Sealed product · {sealedTypeLabel(product.type)}
        </p>
        <h1 className="font-serif text-3xl text-[#f3ecdf]">{sealedDisplayName(product)}</h1>
        <p className="text-sm text-[#b3a694]">
          {set.name}
          {set.released ? ` · released ${set.released}` : ""} · {packs} · sealed
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <SealedWatchButton productId={product.id} productName={product.name} />
          <a
            href={sealedEbaySearchUrl(product)}
            target="_blank"
            rel="noreferrer"
            className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-white/10 px-5 py-2.5 text-sm text-[#f3ecdf] transition-colors hover:bg-white/5"
          >
            Search eBay <ExternalLink className="size-4 shrink-0" aria-hidden />
          </a>
          <Link href="/sealed" className="text-sm text-[#d4a574] underline underline-offset-4">
            All sealed products
          </Link>
        </div>
      </header>

      <Suspense fallback={<SoldsSkeleton />}>
        <SealedSales productId={product.id} />
      </Suspense>

      <Suspense fallback={<ChartSkeleton title="Sold price history" />}>
        <PriceHistoryChart printKey={key} />
      </Suspense>

      <p className="text-xs leading-relaxed text-[#b3a694]">
        Sales are recorded from eBay sold listings and Charsi&apos;s own sales, deduplicated by item — the same sale never shows up twice.
        Sold prices come from SoldComps and are a guide, not a guaranteed price.
      </p>
    </main>
  );
}
