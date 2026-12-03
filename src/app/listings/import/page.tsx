import type { Metadata } from "next";
import { SiteHeader } from "@/components/account-menu";
import { ImportRedditForm } from "@/components/import-reddit-form";

export const metadata: Metadata = { title: "Import from Reddit · Charsi" };

export default function ImportRedditPage() {
  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[720px] flex-col gap-6 px-4 py-6">
        <div>
          <h1 className="font-serif text-3xl leading-none tracking-tight sm:text-5xl">Import from Reddit</h1>
          <p className="mt-2 text-sm text-[#b3a694]">
            Turn one of your r/pkmntcgtrades posts into a Charsi draft listing. You review it, add your own photos, and publish it — Charsi never lists
            anything on its own.
          </p>
        </div>
        <ImportRedditForm />
      </main>
    </div>
  );
}
