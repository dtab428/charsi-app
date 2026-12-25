import { money } from "@/lib/format";
import { orderImageUrl } from "@/lib/order-images";
import { orderTimeline, type Order } from "@/lib/orders";
import { CardPicture } from "@/components/card-picture";
import { OrderActions } from "@/components/order-actions";

const SECTION = "rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4";
const HEADING = "mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase";

/** A label/value row inside a details section. */
function DetailRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <p className="flex flex-wrap items-baseline justify-between gap-2 py-1 text-sm">
      <span className="text-[#b3a694]">{label}</span>
      <span className="text-[#f3ecdf]">{children}</span>
    </p>
  );
}

/** A money row in the price breakdown; null means not recorded, never $0. */
function PriceRow({ label, cents, strong }: { label: string; cents: number | null; strong?: boolean }) {
  return (
    <p className={`flex flex-wrap items-baseline justify-between gap-2 py-1 text-sm ${strong ? "border-t border-white/10 pt-2 font-medium" : ""}`}>
      <span className="text-[#b3a694]">{label}</span>
      <span className={strong ? "font-serif text-lg text-[#f3ecdf]" : "text-[#f3ecdf]"}>{money(cents == null ? null : cents / 100, "USD")}</span>
    </p>
  );
}

/**
 * The full details for one order: item, status timeline, price breakdown,
 * buyer/seller, shipping and payment. Anything with no real data shows
 * "Not recorded" — demo orders have no shipping, fee, tax or payment data,
 * and this page never invents it.
 */
export function OrderDetails({ order }: { order: Order }) {
  const timeline = orderTimeline(order);
  const demo = order.isDemo;
  const notRecorded = demo ? "Not recorded — demo order." : "Not recorded.";
  const isNonCard = order.productType !== undefined && order.productType !== "card";
  const isPaid = order.status === "paid" || order.status === "shipped" || order.status === "delivered";
  return (
    <div className="flex flex-col gap-6">
      {demo ? (
        <p className="rounded-2xl border border-dashed border-white/15 p-4 text-sm text-[#ecd0ab]">
          Demo order — placeholder values, not a real purchase.
        </p>
      ) : null}

      <section className={SECTION}>
        <h3 className={HEADING}>Order {order.id}</h3>
        <div className="flex items-start gap-3">
          <span className="w-16 shrink-0">
            <CardPicture src={orderImageUrl(order) ?? ""} alt={order.cardName} finish={null} width={63} height={88} />
          </span>
          <div className="min-w-0">
            <p className="font-serif text-2xl leading-tight text-[#f3ecdf] sm:text-3xl">
              {order.cardName}
              {order.printLabel ? ` · ${order.printLabel}` : ""}
            </p>
            <p className="mt-2 text-sm text-[#b3a694]">
              {order.role === "sold" ? "Sold" : "Bought"} · {order.date} · {order.status}
            </p>
            {order.condition ? <p className="mt-1 text-sm text-[#b3a694]">Condition: {order.condition}</p> : null}
          </div>
        </div>
        {isNonCard && order.productType ? (
          <p className="mt-1 text-sm text-[#b3a694]">
            {order.productType === "digital_download"
              ? "Digital download — no shipping."
              : order.productType === "license_key"
                ? "License key — no shipping."
                : order.productType === "physical_item"
                  ? "Physical item — ships to you, like a card."
                  : "Service — no shipping. The seller coordinates with you after payment."}
          </p>
        ) : null}
      </section>

      <section className={SECTION}>
        <h3 className={HEADING}>Status</h3>
        <ol className="flex flex-col gap-2">
          {timeline.map((step) => (
            <li key={step.label} className="flex items-baseline gap-2 text-sm">
              <span aria-hidden className={step.state === "done" ? "text-[#d4a574]" : "text-[#b3a694]"}>
                {step.state === "done" ? "✓" : "○"}
              </span>
              <span className={step.state === "done" ? "text-[#f3ecdf]" : "text-[#b3a694]"}>{step.label}</span>
              {step.state === "pending" ? <span className="text-xs text-[#b3a694]">pending</span> : null}
            </li>
          ))}
        </ol>
      </section>

      <section className={SECTION}>
        <h3 className={HEADING}>Price breakdown</h3>
        <PriceRow label="Item" cents={order.breakdown.itemCents} />
        <PriceRow label="Shipping" cents={order.breakdown.shippingCents} />
        <PriceRow label="Fees" cents={order.breakdown.feesCents} />
        <PriceRow label="Tax" cents={order.breakdown.taxCents} />
        <PriceRow label="Total" cents={order.breakdown.totalCents} strong />
        {demo ? <p className="mt-2 text-xs text-[#b3a694]">“—” means not recorded. Demo orders have no shipping, fee, tax or payment data.</p> : null}
      </section>

      <section className={SECTION}>
        <h3 className={HEADING}>Buyer &amp; seller</h3>
        <DetailRow label="Buyer">{order.buyer}</DetailRow>
        <DetailRow label="Seller">{order.seller}</DetailRow>
      </section>

      <section className={SECTION}>
        <h3 className={HEADING}>Shipping</h3>
        <DetailRow label="Carrier">{order.shipping.carrier ?? notRecorded}</DetailRow>
        <DetailRow label="Tracking">{order.shipping.trackingNumber ?? notRecorded}</DetailRow>
        <DetailRow label="Ship to">{order.shipping.address ?? notRecorded}</DetailRow>
      </section>

      {isNonCard && (order.productType === "digital_download" || order.productType === "license_key") ? (
        <section className={SECTION}>
          <h3 className={HEADING}>Delivery</h3>
          {!isPaid ? (
            <p className="text-sm leading-relaxed text-[#b3a694]">Delivered here once payment confirms — nothing is sent before then.</p>
          ) : order.delivery ? (
            order.role === "bought" ? (
              <>
                {order.delivery.deliveryUrl ? (
                  <p className="text-sm leading-relaxed text-[#f3ecdf]">
                    Your download:{" "}
                    <a href={order.delivery.deliveryUrl} target="_blank" rel="noreferrer" className="text-[#ecd0ab] hover:underline">
                      {order.delivery.deliveryUrl}
                    </a>
                  </p>
                ) : null}
                {order.delivery.deliveryKey ? (
                  <>
                    <p className="mt-2 text-sm text-[#b3a694]">Your license key:</p>
                    <p className="mt-1 rounded-lg bg-white/5 px-3 py-2 font-mono text-sm break-all text-[#f3ecdf]">{order.delivery.deliveryKey}</p>
                    <p className="mt-2 text-xs text-[#b3a694]">Keep this key private — it was delivered here once payment confirmed.</p>
                  </>
                ) : null}
                <p className="mt-2 text-xs text-[#b3a694]">Delivered {new Date(order.delivery.deliveredAt).toLocaleString()}.</p>
              </>
            ) : (
              <p className="text-sm leading-relaxed text-[#b3a694]">Delivered to the buyer on {new Date(order.delivery.deliveredAt).toLocaleString()}.</p>
            )
          ) : (
            <p className="text-sm leading-relaxed text-[#b3a694]">
              Delivery is being prepared — it appears here once ready. If it doesn’t show up, contact the seller.
            </p>
          )}
        </section>
      ) : null}

      {isNonCard && order.productType === "service" ? (
        <section className={SECTION}>
          <h3 className={HEADING}>Delivery</h3>
          <p className="text-sm leading-relaxed text-[#b3a694]">
            No shipping — {isPaid ? "the seller coordinates with you now that payment has confirmed." : "the seller coordinates with you after payment confirms."}
          </p>
        </section>
      ) : null}

      <section className={SECTION}>
        <h3 className={HEADING}>Payment</h3>
        <DetailRow label="Method">{order.paymentMethod ?? notRecorded}</DetailRow>
      </section>

      {!demo ? <OrderActions order={order} /> : null}
    </div>
  );
}

/** Plain not-found state for an unknown order id, with the way back. */
export function OrderNotFound() {
  return (
    <section className={SECTION}>
      <h3 className={HEADING}>Order not found</h3>
      <p className="text-sm text-[#f3ecdf]">No order with that ID.</p>
      <p className="mt-2 text-sm text-[#b3a694]">Check the order number, or go back to your order history.</p>
    </section>
  );
}
