import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { OrderDetails, OrderNotFound } from "./order-details";
import type { Order } from "../lib/orders";

function html(element: React.ReactElement): string {
  return renderToStaticMarkup(element);
}

/** A delivered order with every field filled, the way a real completed order stores it. */
function filledOrder(overrides: Partial<Order> = {}): Order {
  return {
    id: "5a9e0001-0001-4000-8000-000000000011",
    date: "2026-12-20",
    cardName: "Umbreon",
    printLabel: "Holo",
    condition: "PSA 9",
    priceCents: 425000,
    status: "delivered",
    role: "sold",
    buyer: "cardhunter92",
    seller: "you",
    breakdown: { itemCents: 425000, shippingCents: null, feesCents: 8500, taxCents: null, totalCents: 425000 },
    shipping: { carrier: "USPS", trackingNumber: "9400111202555012345678", address: "48 Maple Ave, Columbus, OH 43215" },
    paymentMethod: "Visa ••4242",
    ...overrides,
  };
}

test("order details show the order number, card, price, timeline and recorded shipping and payment", () => {
  const markup = html(<OrderDetails order={filledOrder()} />);
  assert.match(markup, /5a9e0001-0001-4000-8000-000000000011/);
  assert.match(markup, /Umbreon/);
  assert.match(markup, /Holo/);
  // The header carries the card art, not just the name.
  assert.match(markup, /<img[^>]*alt="Umbreon"/);
  assert.match(markup, /\$4,250/);
  assert.match(markup, /Ordered/);
  assert.match(markup, /Shipped/);
  assert.match(markup, /Delivered/);
  assert.match(markup, /Price breakdown/);
  assert.match(markup, /Buyer &amp; seller/);
  assert.match(markup, /Shipping/);
  assert.match(markup, /Payment/);
  // The recorded shipping and payment render as values, not placeholders.
  assert.match(markup, /USPS/);
  assert.match(markup, /9400111202555012345678/);
  assert.match(markup, /48 Maple Ave, Columbus, OH 43215/);
  assert.match(markup, /Visa ••4242/);
  assert.match(markup, /\$85\.00/);
  // Nothing on the page marks the row as sample or demo.
  assert.doesNotMatch(markup, /Sample/i);
  assert.doesNotMatch(markup, /Not recorded/);
});

test("order details never invent shipping or payment data when nothing is recorded", () => {
  const markup = html(
    <OrderDetails
      order={filledOrder({
        status: "shipped",
        shipping: { carrier: null, trackingNumber: null, address: null },
        paymentMethod: null,
      })}
    />,
  );
  // The shipped order is still waiting on delivery.
  assert.match(markup, /Delivered/);
  assert.match(markup, /pending/);
  assert.match(markup, /Not recorded\./);
  // No tracking number or payment detail is fabricated.
  assert.doesNotMatch(markup, /1Z[0-9A-Z]{16}/);
  assert.doesNotMatch(markup, /Visa|Mastercard|••••/);
});

test("refunded order shows the refund path, not delivery", () => {
  const markup = html(<OrderDetails order={filledOrder({ status: "refunded" })} />);
  assert.match(markup, /Refunded/);
  assert.doesNotMatch(markup, /Delivered/);
});

test("not-found state names the problem and points back to order history", () => {
  const markup = html(<OrderNotFound />);
  assert.match(markup, /Order not found/);
  assert.match(markup, /No order with that ID/);
});
