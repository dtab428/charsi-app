import type { Metadata } from "next";
import Link from "next/link";
import { getSealedCatalog, sealedSet, sealedTypeLabel } from "@/lib/sealed";

export const metadata: Metadata = {
  title: "Sealed products · Charsi",
  description: "Booster packs, booster boxes and Elite Trainer Boxes, cataloged like cards — with recorded sales and comp estimates for each.",
};

export default function Page() {
  const products = getSealedCatalog();
  const bySet = new Map<string, { name: string; released: string; products: typeof products }>();
  for (const product of products) {
    const set = sealedSet(product);
    const group = bySet.get(product.setId) ?? { name: set.name, released: set.released, products: [] };
    group.products.push(product);
    bySet.set(product.setId, group);
  }
  const sets = [...bySet.values()].sort((a, b) => (a.released < b.released ? 1 : -1));
  return (
    <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
      <header className="flex flex-col gap-2">
        <h1 className="font-serif text-3xl text-[#f3ecdf]">Sealed products</h1>
        <p className="max-w-2xl text-sm leading-relaxed text-[#b3a694]">
          Booster packs, booster boxes and Elite Trainer Boxes, cataloged like cards — each with its own page, recorded sales and a comp
          estimate. Watch one from its page and you&apos;ll be alerted on new listings and new sales, no saved search needed.
        </p>
      </header>
      {sets.map((group) => (
        <section key={group.name} className="flex flex-col gap-3">
          <h2 className="text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">
            {group.name}
            {group.released ? ` · ${group.released}` : ""}
          </h2>
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {group.products.map((product) => (
              <li key={product.id}>
                <Link
                  href={`/sealed/${product.id}`}
                  className="flex min-h-11 flex-col gap-1 rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4 transition-colors hover:border-[#d4a574]/40"
                >
                  <span className="font-medium text-[#f3ecdf]">{product.name}</span>
                  <span className="text-xs text-[#b3a694]">
                    {sealedTypeLabel(product.type)} · {product.packs === 1 ? "1 pack" : `${product.packs} packs`}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ))}
      <p className="text-xs leading-relaxed text-[#b3a694]">
        The catalog grows from the sales and listings Charsi encounters — a sealed product shows up here once it&apos;s been seen.
      </p>
    </main>
  );
}
