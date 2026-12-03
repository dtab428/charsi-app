import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { CardPage } from "@/components/card-page";
import { PriceHistoryChart } from "@/components/price-history-chart";
import { RecentSolds } from "@/components/recent-solds";
import { ChartSkeleton, SoldsSkeleton } from "@/components/skeletons";
import { getCatalog, toPublic } from "@/lib/catalog";
import { finishTwins } from "@/lib/facts";
import { printKey } from "@/lib/prints";
import { printingName } from "@/lib/printing";

type Params = Promise<{ id: string; printing?: string[] }>;

function lookup(id: string) {
  const catalog = getCatalog();
  const card = catalog.cards.find((entry) => entry.id === id);
  return card ? toPublic(catalog, card) : null;
}

function siblingsOf(cardId: string) {
  const catalog = getCatalog();
  const card = catalog.cards.find((entry) => entry.id === cardId);
  if (!card) return [];
  const name = card.name.toLowerCase();
  return catalog.cards
    .filter((entry) => entry.id !== card.id && entry.set === card.set && entry.name.toLowerCase() === name && finishTwins(card.rarity, entry.rarity))
    .map((entry) => toPublic(catalog, entry));
}

function slugOf(printing: string[] | undefined): string | null {
  const slug = printing?.[0];
  return slug && /^[a-z0-9-]{1,40}$/.test(slug) && printing?.length === 1 ? slug : null;
}

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { id, printing } = await params;
  const card = lookup(id);
  if (!card) return { title: "Card not found · Charsi" };
  const slug = slugOf(printing);
  return {
    title: `${card.name} ${card.number}${slug ? ` · ${printingName(slug)}` : ""} · ${card.setName} · Charsi`,
    description: `Prices, recent sales, live listings and price history for ${card.name} from ${card.setName}.`,
  };
}

export default async function Page({ params }: { params: Params }) {
  const { id, printing } = await params;
  const card = lookup(id);
  if (!card || (printing && printing.length > 1)) notFound();
  // The sold-price sections are server components reading the price_history
  // cache, so they render here (server) and ride into the client CardPage
  // as props. The print follows the URL's printing segment, defaulting to
  // the "normal" print — the same default the wishlist refresh uses. Once
  // a printing is picked, the picker navigates to its URL and the sections
  // follow it.
  const slug = slugOf(printing);
  const key = printKey(card.id, slug ?? "normal");
  return (
    <CardPage
      card={card}
      printing={slug}
      siblings={siblingsOf(card.id)}
      solds={
        <Suspense fallback={<SoldsSkeleton />}>
          <RecentSolds printKey={key} card={card} />
        </Suspense>
      }
      priceHistory={
        <Suspense fallback={<ChartSkeleton title="Sold price history" />}>
          <PriceHistoryChart printKey={key} />
        </Suspense>
      }
    />
  );
}
