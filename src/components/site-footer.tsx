import Link from "next/link";
import { Tooltip } from "@/components/tooltip";
import { FOOTER_SECTIONS } from "@/lib/nav";

/**
 * Site-wide footer (spec §38.3). The footer used to live only on the Desk
 * (src/components/desk.tsx) — it now renders from the root layout on every
 * page, with the full site map grouped by section. Same attribution line
 * as the Desk footer, verbatim.
 *
 * IA slice 4: blurbs are one short line; anything longer lives in the
 * link's `tooltip`, one tap away — the footer is a map, not a brochure.
 *
 * Commit SHA: the short SHA of the commit serving the page, baked in at
 * build time (next.config.ts: VERCEL_GIT_COMMIT_SHA, else local git HEAD,
 * else "dev") so Dan can tell whether a deploy has landed. Read from the
 * env at render time (not module load) so tests can vary it. Never the
 * full 40-char SHA — the value is sliced to 7 chars here as a backstop.
 */
export function SiteFooter() {
  const rawSha = process.env.NEXT_PUBLIC_COMMIT_SHA?.trim() || "dev";
  const commitSha = rawSha === "dev" ? "dev" : rawSha.slice(0, 7);
  return (
    <footer className="border-t border-white/10">
      <div className="mx-auto max-w-[1200px] px-4 pt-6 pb-10">
        <nav aria-label="Site map" className="grid gap-6 sm:grid-cols-3">
          {FOOTER_SECTIONS.map((section) => (
            <div key={section.heading}>
              <h2 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">{section.heading}</h2>
              <ul className="flex flex-col gap-1.5">
                {section.links.map((link) => (
                  <li key={link.href}>
                    <Link href={link.href} className="inline-flex items-center gap-1.5 text-sm text-[#f3ecdf] hover:underline">
                      <link.icon className="size-3.5 shrink-0 text-[#d4a574]" aria-hidden />
                      {link.label}
                    </Link>
                    {link.blurb ? (
                      <p className="text-xs text-[#b3a694]">
                        {link.blurb}{" "}
                        {link.tooltip ? <Tooltip label={`More about ${link.label}`}>{link.tooltip}</Tooltip> : null}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
        <p className="mt-6 text-xs leading-relaxed text-[#b3a694]">
          Card data and images are © Pokémon, Nintendo, Creatures, and GAME FREAK. Charsi isn’t affiliated with them, or with eBay, TCGplayer, Cardmarket, Goldin, Facebook, or Discord. Prices come from TCGdex (TCGplayer and Cardmarket) unless a Scrydex key is connected. eBay listings load with an eBay application key. Goldin, Facebook Marketplace, and Discord are links and hand-typed notes, not a scrape.
        </p>
        <p className="mt-3 text-xs text-[#b3a694]" title="Commit this deploy was built from">
          Build {commitSha}
        </p>
      </div>
    </footer>
  );
}
