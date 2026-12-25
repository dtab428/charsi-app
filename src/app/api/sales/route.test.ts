import assert from "node:assert/strict";
import { test } from "node:test";
import { GET } from "./route";

function request(url: string): Request {
  return new Request(url);
}

test("api/sales: a missing printKey is a 400", async () => {
  const response = await GET(request("http://localhost/api/sales?scope=PSA-8"));
  assert.equal(response.status, 400);
  const payload = (await response.json()) as { error?: string };
  assert.match(payload.error ?? "", /printKey is required/);
});

test("api/sales: a printKey without a print slug is a 400", async () => {
  const response = await GET(request("http://localhost/api/sales?printKey=pop5-16&scope=PSA-8"));
  assert.equal(response.status, 400);
});

test("api/sales: without a database it answers empty rows, never an error", async () => {
  const response = await GET(request("http://localhost/api/sales?printKey=pop5-16%3A%3Anormal&scope=PSA-8"));
  assert.equal(response.status, 200);
  const payload = (await response.json()) as { rows?: unknown[]; summary?: unknown };
  assert.deepEqual(payload.rows, []);
  assert.equal(payload.summary, null);
});
