import test from "node:test";
import assert from "node:assert/strict";
import {
  __resetWiisCache,
  fetchWiisRisers,
  parseWiisCardCell,
  parseWiisTrendPage,
  resolveWiisRisers,
  wiisTrendUrl,
  type WiisRiser,
} from "./wiis-trend-spotter";

const WIIS_HTML = `<h1>Card Trend Spotter — 2026-12-20</h1>
<p>Rising / accelerating Pokémon &amp; One Piece cards from PriceCharting.</p>
<h2>Pokémon — top risers</h2>
<table>
<tr><th>Card</th><th>Set</th><th>Raw $</th><th>1d</th><th>7d</th><th>30d</th><th>Vol/yr</th></tr>
<tr><td>Nidorina #101</td><td>Pokemon Promo</td><td>$4.00</td><td>+167%</td><td>+85%</td><td>+33%</td><td>299</td></tr>
<tr><td>Eevee [Reverse Holo] #74</td><td>Pokemon Legendary Collection</td><td>$700.00</td><td>+0%</td><td>+51%</td><td>+64%</td><td>157</td></tr>
<tr><td>Ancient Mew [II]</td><td>Pokemon Japanese Promo</td><td>$167.63</td><td>+71%</td><td>+71%</td><td>+73%</td><td>250</td></tr>
</table>
<h2>Pokémon — top losers</h2>
<table>
<tr><th>Card</th><th>Set</th><th>Raw $</th><th>1d</th><th>7d</th><th>30d</th><th>Vol/yr</th></tr>
<tr><td>Chandelure #16</td><td>Pokemon Plasma Freeze</td><td>$3.56</td><td>-30%</td><td>-49%</td><td>-50%</td><td>180</td></tr>
</table>
<h2>Pokémon — accelerating (7d pace beating 30d)</h2>
<table>
<tr><th>Card</th><th>Set</th><th>Raw $</th><th>1d</th><th>7d</th><th>30d</th><th>Vol/yr</th></tr>
<tr><td>Charizard [Cosmos Holo] #14</td><td>Pokemon Team Up</td><td>$204.02</td><td>+0%</td><td>+203%</td><td>+185%</td><td>167</td></tr>
</table>`;

const WIIS_MARKDOWN = `## Pokémon — top risers

| Card | Set | Raw $ | 1d | 7d | 30d | Vol/yr |
|---|---|---|---|---|---|---|
| Nidorina #101 | Pokemon Promo | $4.00 | +167% | +85% | +33% | 299 |
| Pikachu #46 | Pokemon Chinese 30th Celebration | $6.75 | +125% | +171% | +134% | 286 |

## Pokémon — top losers

| Card | Set | Raw $ | 1d | 7d | 30d | Vol/yr |
|---|---|---|---|---|---|---|
| Chandelure #16 | Pokemon Plasma Freeze | $3.56 | -30% | -49% | -50% | 180 |

## Pokémon — accelerating (7d pace beating 30d)

| Card | Set | Raw $ | 1d | 7d | 30d | Vol/yr |
|---|---|---|---|---|---|---|
| Groudon #53 | Pokemon Delta Reign | $6.04 | +168% | +383% | +73% | 584 |
`;

test("wiisTrendUrl is the dated daily page", () => {
  assert.equal(wiisTrendUrl(new Date("2026-12-20T00:00:00.000Z")), "https://wiis.com/tcg-card-price-spotter/card-trends-2026-12-20");
});

test("parseWiisCardCell strips bracketed variants, keeps slash numbers, allows no number", () => {
  assert.deepEqual(parseWiisCardCell("Eevee [Reverse Holo] #74"), { name: "Eevee", number: "74" });
  assert.deepEqual(parseWiisCardCell("Deoxys #18/PCG-P"), { name: "Deoxys", number: "18/PCG-P" });
  assert.deepEqual(parseWiisCardCell("Ancient Mew [II]"), { name: "Ancient Mew", number: null });
  assert.deepEqual(parseWiisCardCell("Booster Box"), { name: "Booster Box", number: null });
  assert.deepEqual(parseWiisCardCell("Latias & Latios GX #170"), { name: "Latias & Latios GX", number: "170" });
});

test("parseWiisTrendPage reads risers + accelerating from HTML, never losers", () => {
  const risers = parseWiisTrendPage(WIIS_HTML);
  assert.equal(risers.length, 4);
  const nidorina = risers.find((riser) => riser.name === "Nidorina");
  assert.deepEqual(
    { ...nidorina, cardId: null },
    {
      name: "Nidorina",
      number: "101",
      setName: "Pokemon Promo",
      rawPriceCents: 400,
      move1dPct: 167,
      move7dPct: 85,
      move30dPct: 33,
      volumePerYear: 299,
      accelerating: false,
      cardId: null,
    },
  );
  const eevee = risers.find((riser) => riser.name === "Eevee");
  assert.equal(eevee?.number, "74");
  assert.equal(eevee?.rawPriceCents, 70_000);
  const mew = risers.find((riser) => riser.name === "Ancient Mew");
  assert.equal(mew?.number, null);
  const zard = risers.find((riser) => riser.name === "Charizard");
  assert.equal(zard?.accelerating, true);
  assert.equal(zard?.move7dPct, 203);
  assert.equal(risers.some((riser) => riser.name === "Chandelure"), false);
});

test("parseWiisTrendPage reads the same tables from a markdown-text copy, skipping separators", () => {
  const risers = parseWiisTrendPage(WIIS_MARKDOWN);
  assert.equal(risers.length, 3);
  assert.deepEqual(
    risers.map((riser) => riser.name),
    ["Nidorina", "Pikachu", "Groudon"],
  );
  assert.equal(risers[2]?.accelerating, true);
  assert.equal(risers.some((riser) => riser.name === "---"), false);
});

test("parseWiisTrendPage answers no rows for an unpublished day", () => {
  assert.deepEqual(parseWiisTrendPage("<h1>Monitor Daily TCG cards price</h1><p><b>Page not found.</b></p>"), []);
  assert.deepEqual(parseWiisTrendPage(""), []);
});

test("resolveWiisRisers matches name + number, breaks set ties, never guesses", () => {
  const cards = [
    { id: "nidorina", name: "Nidorina", num: "101", set: "promo" },
    { id: "pikachu-base", name: "Pikachu", num: "25", set: "base" },
    { id: "pikachu-jungle", name: "Pikachu", num: "25", set: "jungle" },
    { id: "espeon", name: "Espeon ☆", num: "16", set: "pop5" },
  ];
  const setNames = new Map([
    ["promo", "Pokemon Promo"],
    ["base", "Base Set"],
    ["jungle", "Jungle"],
    ["pop5", "POP Series 5"],
  ]);
  const risers: WiisRiser[] = [
    { name: "Nidorina", number: "101", setName: "Pokemon Promo", rawPriceCents: 400, move1dPct: 167, move7dPct: 85, move30dPct: 33, volumePerYear: 299, accelerating: false, cardId: null },
    { name: "Pikachu", number: "25", setName: "Base Set", rawPriceCents: 500, move1dPct: 10, move7dPct: 20, move30dPct: 30, volumePerYear: 100, accelerating: false, cardId: null },
    { name: "Pikachu", number: "25", setName: null, rawPriceCents: 500, move1dPct: 10, move7dPct: 20, move30dPct: 30, volumePerYear: 100, accelerating: false, cardId: null },
    { name: "Missingno", number: "000", setName: null, rawPriceCents: 100, move1dPct: 1, move7dPct: 2, move30dPct: 3, volumePerYear: 10, accelerating: false, cardId: null },
    { name: "Espeon", number: "16", setName: "POP Series 5", rawPriceCents: 100, move1dPct: 1, move7dPct: 2, move30dPct: 3, volumePerYear: 10, accelerating: false, cardId: null },
  ];
  const resolved = resolveWiisRisers(risers, cards, setNames);
  assert.equal(resolved[0]?.cardId, "nidorina");
  assert.equal(resolved[1]?.cardId, "pikachu-base");
  // Same name + number, no set to break the tie: unresolved, never guessed.
  assert.equal(resolved[2]?.cardId, null);
  assert.equal(resolved[3]?.cardId, null);
  // The riser prints "Espeon", the catalog "Espeon ☆" — the star is dropped for matching, so it resolves.
  assert.equal(resolved[4]?.cardId, "espeon");
});

test("resolveWiisRisers ignores leading zeros on the number", () => {
  const cards = [{ id: "umbreon", name: "Umbreon", num: "91", set: "vs1" }];
  const risers: WiisRiser[] = [
    { name: "Umbreon", number: "091", setName: null, rawPriceCents: 100, move1dPct: 1, move7dPct: 2, move30dPct: 3, volumePerYear: 10, accelerating: false, cardId: null },
  ];
  assert.equal(resolveWiisRisers(risers, cards)[0]?.cardId, "umbreon");
});

test("fetchWiisRisers walks back from an unpublished today to the latest daily page", async () => {
  __resetWiisCache();
  const seen: string[] = [];
  const result = await fetchWiisRisers(new Date("2026-12-25T12:00:00.000Z"), {
    fetchPage: async (url) => {
      seen.push(url);
      if (url.endsWith("card-trends-2026-12-25") || url.endsWith("card-trends-2026-12-24")) {
        return { ok: false, status: 404, text: async () => "" };
      }
      if (url.endsWith("card-trends-2026-12-23")) {
        return { ok: true, status: 200, text: async () => WIIS_HTML };
      }
      return { ok: false, status: 404, text: async () => "" };
    },
  });
  assert.equal(result.day, "2026-12-23");
  assert.equal(result.risers.length, 4);
  assert.deepEqual(seen.slice(0, 3), [
    "https://wiis.com/tcg-card-price-spotter/card-trends-2026-12-25",
    "https://wiis.com/tcg-card-price-spotter/card-trends-2026-12-24",
    "https://wiis.com/tcg-card-price-spotter/card-trends-2026-12-23",
  ]);
});

test("fetchWiisRisers degrades to an empty list when no daily page exists", async () => {
  __resetWiisCache();
  const result = await fetchWiisRisers(new Date("2026-12-25T12:00:00.000Z"), {
    fetchPage: async () => ({ ok: false, status: 404, text: async () => "" }),
  });
  assert.equal(result.day, null);
  assert.deepEqual(result.risers, []);
});

test("fetchWiisRisers caches within the TTL so poll ticks share one fetch", async () => {
  __resetWiisCache();
  let calls = 0;
  const fetchPage = async (url: string) => {
    calls++;
    if (url.endsWith("card-trends-2026-12-25")) return { ok: true, status: 200, text: async () => WIIS_HTML };
    return { ok: false, status: 404, text: async () => "" };
  };
  const first = await fetchWiisRisers(new Date("2026-12-25T12:00:00.000Z"), { fetchPage });
  const second = await fetchWiisRisers(new Date("2026-12-25T12:15:00.000Z"), { fetchPage });
  assert.equal(first.risers.length, 4);
  assert.equal(second.risers.length, 4);
  assert.equal(calls, 1);
});
