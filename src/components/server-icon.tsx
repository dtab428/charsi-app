import { serverInitial } from "@/lib/guild-config";

/**
 * A server's avatar: its icon image when one resolves (custom branding
 * icon, else the server's real Discord guild icon), else a letter tile
 * with the first letter of the name — so a server without an icon never
 * renders as just a bare name. Callers pass the sizing: the /servers
 * directory uses h-10 w-10, the storefront h-16 w-16.
 */
export function ServerIcon({ name, iconUrl, className }: { name: string; iconUrl: string | null; className: string }) {
  if (iconUrl) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={iconUrl} alt={`${name} server icon`} className={`${className} shrink-0 object-cover`} />;
  }
  return (
    <span aria-hidden="true" className={`${className} flex shrink-0 items-center justify-center bg-[#2e2620] font-serif text-[#ecd0ab]`}>
      {serverInitial(name)}
    </span>
  );
}
