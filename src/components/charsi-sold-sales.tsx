import Link from "next/link";
import { getCatalog } from "@/lib/catalog";
import { money, quoteDate, SALE_PRICE_CLASS } from "@/lib/format";
import { gradeScopeLabel } from "@/lib/grade-scope";
import type { PriceSaleRow } from "@/lib/price-history";
import { parsePrintKey } from "@/lib/prints";
import { ListRow, ListRowAside, ListRowBody, ListRowMeta, ListRowMetaText, ListRowTile, ListRowTitle, ListRows } from "./list-row";
import { MarketplaceMark, MarketplaceSprite } from "./marketplace-logos";

/**
 * Charsi's own completed sales, for the marketplace Sold view
 * (?sold=1). One row per sale, newest first — the same rows the
 * card-page sales panel reads (price_sales source
 * 'charsi_internal'), so the two views can never disagree.
 *
 * Row shape follows the shared list-row pattern: card art, then the
 * card name + set, grade and date underneath, price at the right in
 * the shared sale green. No buyer identity anywhere — price_sales
 * has no buyer column, and this component never joins orders/users.
 *
 * The card name comes from the catalog by card_id, never from the
 * row title: charsi_internal rows store listingTitleRaw "" (the
 * title is whatever the seller typed). A row whose card left the
 * catalog still renders, named by its card id.
 */
export function CharsiSoldSales({ sales }: { sales: PriceSaleRow[] }) {
  let byId = new Map<string, { name: string; alias?: string; set: string; small: string }>();
  let setNames = new Map<string, string>();
  let setCodes = new Map<string, string>();
  try {
    const catalog = getCatalog();
    byId = new Map(catalog.cards.map((card) => [card.id, card]));
    setNames = new Map([...catalog.sets.values()].map((set) => [set.id, set.name]));
    setCodes = new Map([...catalog.sets.values()].map((set) => [set.id, set.code]));
  } catch {
    // A catalog that cannot load still renders the rows, named by id.
  }
  return (
    <>
      <MarketplaceSprite />
      <ListRows>
        {sales.map((sale) => {
          const parsed = parsePrintKey(sale.printKey);
          const cardId = sale.cardId || parsed?.cardId || "";
          const card = byId.get(cardId);
          const name = card?.alias ?? card?.name ?? cardId;
          const setName = card ? setNames.get(card.set) : undefined;
          const cardHref = parsed ? `/card/${parsed.cardId}/${parsed.slug}` : cardId ? `/card/${cardId}` : null;
          const date = quoteDate(sale.soldAt) ?? "date unknown";
          const isAuction = (sale.saleType ?? "").toLowerCase().includes("auction");
          return (
            <ListRow key={sale.itemId}>
              {card?.small ? (
                // Card art is the row's thumbnail, like the listing grid.
                // eslint-disable-next-line @next/next/no-img-element
                <img src={card.small} alt="" className="w-11 shrink-0 rounded-md" />
              ) : (
                <ListRowTile label={card ? (setCodes.get(card.set) ?? "—") : "—"} />
              )}
              <ListRowBody>
                <ListRowTitle>
                  {cardHref ? (
                    <Link href={cardHref} className="hover:underline">
                      {name}
                    </Link>
                  ) : (
                    name
                  )}
                  {setName ? <span className="font-normal text-[#b3a694]"> · {setName}</span> : null}
                </ListRowTitle>
                <ListRowMeta>
                  <ListRowMetaText>{gradeScopeLabel(sale.gradeScope)}</ListRowMetaText>
                  <MarketplaceMark source={sale.source} />
                  <ListRowMetaText>{date}</ListRowMetaText>
                  {isAuction ? <ListRowMetaText>auction</ListRowMetaText> : null}
                </ListRowMeta>
              </ListRowBody>
              <ListRowAside>
                <span className={`font-serif text-lg leading-none ${SALE_PRICE_CLASS}`}>{money(sale.priceCents / 100, "USD")}</span>
                {sale.url ? (
                  <Link href={sale.url} className="text-xs text-[#ecd0ab] hover:underline">
                    View listing →
                  </Link>
                ) : null}
              </ListRowAside>
            </ListRow>
          );
        })}
      </ListRows>
    </>
  );
}
