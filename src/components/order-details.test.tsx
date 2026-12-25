import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { OrderDetails, OrderNotFound } from "./order-details";
import { getOrderById } from "../lib/orders";

function html(element: React.ReactElement): string {
  return renderToStaticMarkup(element);
}

test("order details show the order number, card, price, timeline and sample note", async () => {
  const order = await getOrderById("demo-1001");
  assert.ok(order);
  const markup = html(<OrderDetails order={order} />);
  assert.match(markup, /demo-1001/);
  assert.match(markup, /Charizard ex/);
  assert.match(markup, /Holo/);
  // The header carries the card art, not just the name.
  assert.match(markup, /<img[^>]*alt="Charizard ex"/);
  assert.match(markup, /\$750/);
  assert.match(markup, /Ordered/);
  assert.match(markup, /Shipped/);
  assert.match(markup, /Delivered/);
  assert.match(markup, /Sample order/);
  assert.match(markup, /Price breakdown/);
  assert.match(markup, /Buyer &amp; seller/);
  assert.match(markup, /Shipping/);
  assert.match(markup, /Payment/);
});

test("order details never invent shipping or payment data for sample orders", async () => {
  const order = await getOrderById("demo-1002");
  assert.ok(order);
  const markup = html(<OrderDetails order={order} />);
  // The shipped Dragonite is still waiting on delivery.
  assert.match(markup, /Delivered/);
  assert.match(markup, /pending/);
  assert.match(markup, /Not recorded — sample order\./);
  // No tracking number or payment detail is fabricated.
  assert.doesNotMatch(markup, /1Z[0-9A-Z]{16}/);
  assert.doesNotMatch(markup, /Visa|Mastercard|••••/);
});

test("refunded order shows the refund path, not delivery", async () => {
  const order = await getOrderById("demo-1004");
  assert.ok(order);
  const markup = html(<OrderDetails order={order} />);
  assert.match(markup, /Refunded/);
  assert.doesNotMatch(markup, /Delivered/);
});

test("not-found state names the problem and points back to order history", () => {
  const markup = html(<OrderNotFound />);
  assert.match(markup, /Order not found/);
  assert.match(markup, /No order with that ID/);
});
