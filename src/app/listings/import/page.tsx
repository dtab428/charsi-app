import type { Metadata } from "next";
import Link from "next/link";
import { SiteHeader } from "@/components/account-menu";
import { ImportEbayForm } from "@/components/import-ebay-form";
import { ImportRedditForm } from "@/components/import-reddit-form";

export const metadata: Metadata = { title: "Import a listing · Charsi" };

export default async function ImportPage({ searchParams }: { searchParams: Promise<{ source?: string }> }) {
  const params = await searchParams;
  const source = params.source === "ebay" ? "ebay" : "reddit";
  const tabClass = (active: boolean) =>
    `rounded-full border px-3 py-1.5 text-sm ${active ? "border-[#d4a574] bg-[#d4a574] font-medium text-[#1c1814]" : "border-white/15 text-[#f3ecdf] hover:border-white/30"}`;

  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[720px] flex-col gap-6 px-4 py-6">
        <div>
          <h1 className="font-serif text-3xl leading-none tracking-tight sm:text-5xl">Import a listing</h1>
          <p className="mt-2 text-sm text-[#b3a694]">
            {source === "ebay"
              ? "Turn one of your eBay listings into a Charsi draft listing. You review it, add your own photos, and publish it — Charsi never lists anything on its own, and nothing is changed on eBay."
              : "Turn one of your r/pkmntcgtrades posts into a Charsi draft listing. You review it, add your own photos, and publish it — Charsi never lists anything on its own."}
          </p>
        </div>
        <div className="flex gap-2" role="tablist" aria-label="Import source">
          <Link href="/listings/import" role="tab" aria-selected={source === "reddit"} className={tabClass(source === "reddit")}>
            Reddit
          </Link>
          <Link href="/listings/import?source=ebay" role="tab" aria-selected={source === "ebay"} className={tabClass(source === "ebay")}>
            eBay
          </Link>
        </div>
        {source === "ebay" ? <ImportEbayForm /> : <ImportRedditForm />}
      </main>
    </div>
  );
}
