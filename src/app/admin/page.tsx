import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { SiteHeader } from "@/components/account-menu";
import { DatabaseSetupNotice } from "@/components/listings";
import { dbConfigured, DatabaseUnavailableError } from "@/lib/db";
import {
  ADMIN_PER_SALE_BPS,
  adminAccess,
  getAdminOrders,
  getAdminOverview,
  getAdminServers,
  getAdminTickets,
  getAdminUsers,
  getCronHealth,
  getDbSize,
  getDeliveryWatchPanel,
  type CronHealth,
} from "@/lib/admin";
import { getApiMeters, type ApiMeter } from "@/lib/api-usage";

export const metadata: Metadata = { title: "Admin · Charsi" };

/** Never prerendered: the content depends on the signed-in user and on ADMIN_DISCORD_USER_ID. A static prerender would bake in the build-time "not configured" state for everyone. */
export const dynamic = "force-dynamic";

/**
 * Admin panel (spec §37, Dec 22) — Dan as platform operator, and ONLY
 * Dan. The gate is ADMIN_DISCORD_USER_ID; anyone else — signed-out,
 * signed-in as someone else, or no admin configured at all — gets the
 * generic 404, never a sign-in prompt, never a denial, never a hint
 * that this page exists. The header and account hub only link here
 * when /api/me (or the hub's own server-side check) says the viewer
 * is the admin, so a non-admin never even sees the link.
 *
 * Sections, in order: platform overview, API/limit meters, cron health,
 * servers (one row per server, grouped under its owner), users, everyone's
 * purchases, tickets across servers, database size. A failing or stale
 * cron is a red/amber banner at the top, not a line buried in a table —
 * and the banner names the error and the failing-since time (Dec 25
 * ~00:57am standing rule: never lose eyes on an enlisted server). The
 * Discord pull's last 10 runs are listed under the cron table, so how a
 * failure happened is visible, not just the latest state.
 */

function money(cents: number): string {
  return `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function rel(iso: string | null, now = Date.now()): string {
  if (!iso) return "—";
  const ms = now - Date.parse(iso);
  if (Number.isNaN(ms)) return "—";
  if (ms < 60_000) return "just now";
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function date(iso: string | null): string {
  if (!iso) return "—";
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? "—" : parsed.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function bytes(n: number | null): string {
  if (n === null) return "unknown";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function statusPill(status: string): string {
  switch (status) {
    case "ok":
      return "bg-emerald-500/15 text-emerald-300";
    case "warning":
    case "stale":
      return "bg-amber-500/15 text-amber-300";
    case "critical":
    case "failing":
      return "bg-red-500/15 text-red-300";
    default:
      return "bg-white/10 text-[#b3a694]";
  }
}

function meterBar(meter: ApiMeter): React.ReactNode {
  if (meter.limit === null) return <span className="text-xs text-[#b3a694]">no limit set</span>;
  const pct = Math.min(100, Math.round((meter.pct ?? 0) * 100));
  const color = meter.status === "critical" ? "bg-red-400" : meter.status === "warning" ? "bg-amber-400" : "bg-emerald-400";
  return (
    <span className="flex items-center gap-2">
      <span className="h-2 w-24 overflow-hidden rounded-full bg-white/10">
        <span className={`block h-full ${color}`} style={{ width: `${pct}%` }} />
      </span>
      <span className="text-xs text-[#b3a694]">{pct}%</span>
    </span>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-white/10 bg-[#1c1814] p-4">
      <h2 className="font-serif text-2xl leading-tight">{title}</h2>
      <div className="mt-3">{children}</div>
    </section>
  );
}

export default async function AdminPage() {
  const access = await adminAccess();

  // Any non-admin state is the generic 404: the page must not leak its
  // own existence — no sign-in prompt, no denial, no "not configured"
  // hint. (adminAccess still distinguishes the states for tests and
  // for the header/hub link checks; the page itself never renders them.)
  if (access.state !== "ok") notFound();

  if (!dbConfigured()) {
    return (
      <div className="min-h-screen">
        <SiteHeader />
        <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">Admin</h1>
          <DatabaseSetupNotice />
        </main>
      </div>
    );
  }

  let overview: Awaited<ReturnType<typeof getAdminOverview>>;
  let servers: Awaited<ReturnType<typeof getAdminServers>>;
  let users: Awaited<ReturnType<typeof getAdminUsers>>;
  let orders: Awaited<ReturnType<typeof getAdminOrders>>;
  let tickets: Awaited<ReturnType<typeof getAdminTickets>>;
  let crons: CronHealth[];
  let meters: ApiMeter[];
  let dbSize: Awaited<ReturnType<typeof getDbSize>>;
  let deliveryWatch: Awaited<ReturnType<typeof getDeliveryWatchPanel>>;
  try {
    [overview, servers, users, orders, tickets, crons, meters, dbSize, deliveryWatch] = await Promise.all([
      getAdminOverview(),
      getAdminServers(),
      getAdminUsers(),
      getAdminOrders(),
      getAdminTickets(),
      getCronHealth(),
      getApiMeters(),
      getDbSize(),
      getDeliveryWatchPanel(),
    ]);
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) {
      return (
        <div className="min-h-screen">
          <SiteHeader />
          <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
            <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">Admin</h1>
            <DatabaseSetupNotice />
          </main>
        </div>
      );
    }
    throw error;
  }

  const failing = crons.filter((cron) => cron.status === "failing");
  const stale = crons.filter((cron) => cron.status === "stale");
  const pull = crons.find((cron) => cron.id === "discord-pull");
  const openTickets = tickets.filter((ticket) => ticket.status !== "closed");

  // Servers grouped under their owner — the client is the person, the
  // server is their storefront (spec §37). Owner unknown until the
  // owner_id seed lands reads as "owner not set yet", never a guess.
  const byOwner = new Map<string, typeof servers>();
  for (const server of servers) {
    const key = server.ownerId ?? "unowned";
    const list = byOwner.get(key) ?? [];
    list.push(server);
    byOwner.set(key, list);
  }

  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
        <div>
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">Admin</h1>
          <p className="mt-2 text-sm text-[#b3a694]">
            Platform operator view — clients, servers, purchases, limits, and cron health. Only you can see this page.
          </p>
        </div>

        {failing.length > 0 ? (
          <div className="flex flex-col gap-3 rounded-2xl border border-red-500/40 bg-red-500/10 p-4">
            <p className="text-sm font-medium text-red-200">
              {failing.length} cron job(s) failing right now — a failing pull is a server going dark unnoticed.
            </p>
            {failing.map((cron) => (
              <div key={cron.id} className="text-sm text-red-200">
                <p className="font-medium">{cron.label}</p>
                {cron.failingSince ? (
                  <p>
                    Failing since {rel(cron.failingSince)}
                    {cron.consecutiveFailures > 0 ? ` — ${cron.consecutiveFailures} run(s) in a row` : ""}.
                  </p>
                ) : null}
                {cron.lastError ? <p className="mt-1 break-words text-red-100/90">Last error: {cron.lastError}</p> : null}
                <p className="mt-1 text-red-200/70">{cron.detail}</p>
              </div>
            ))}
          </div>
        ) : null}
        {failing.length === 0 && stale.length > 0 ? (
          <p className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm text-amber-200">
            {stale.length} cron job(s) stale (no recent activity): {stale.map((cron) => cron.label).join(", ")}. See
            Cron health below.
          </p>
        ) : null}

        <Section title="Overview">
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              ["Servers enlisted", String(overview.servers)],
              ["Users signed up", String(overview.users)],
              ["Listings", String(overview.listings)],
              ["Orders", String(overview.orders)],
              ["Gross volume", money(overview.gmvCents)],
              ["Charsi take", money(overview.charsiTakeCents)],
              ["Open tickets", String(overview.openTickets)],
              ["Paying servers", String(overview.payingServers)],
            ].map(([label, value]) => (
              <div key={label} className="rounded-xl border border-white/10 p-3">
                <dt className="text-xs text-[#b3a694]">{label}</dt>
                <dd className="mt-1 font-serif text-2xl leading-none">{value}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-3 text-xs text-[#b3a694]">
            Charsi take is the per-sale fee actually recorded on orders (2% under the decided fee). Per-sale take:{" "}
            {ADMIN_PER_SALE_BPS / 100}% + Stripe ~2.9% + 30¢, paid by the seller.
          </p>
        </Section>

        <Section title="API limits">
          <p className="mb-3 text-sm text-[#b3a694]">
            Usage this {meters.some((meter) => meter.period === "day") ? "month (Resend is per day)" : "month"}. Warning
            at 70% of a limit, critical at 90%. Counting started when this panel shipped — a provider with no calls
            recorded yet reads “not tracked yet”, not zero.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-sm">
              <thead>
                <tr className="text-xs text-[#b3a694]">
                  <th className="py-2 pr-3 font-medium">Provider</th>
                  <th className="py-2 pr-3 font-medium">Used</th>
                  <th className="py-2 pr-3 font-medium">Limit</th>
                  <th className="py-2 pr-3 font-medium">Share</th>
                  <th className="py-2 pr-3 font-medium">Status</th>
                  <th className="py-2 font-medium">Key set</th>
                </tr>
              </thead>
              <tbody>
                {meters.map((meter) => (
                  <tr key={meter.provider} className="border-t border-white/10 align-top">
                    <td className="py-2 pr-3">
                      {meter.label}
                      <span className="block text-xs text-[#b3a694]">{meter.source}</span>
                    </td>
                    <td className="py-2 pr-3 whitespace-nowrap">
                      {meter.used.toLocaleString()} {meter.unit}
                      {meter.period === "day" ? " / day" : " / mo"}
                    </td>
                    <td className="py-2 pr-3 whitespace-nowrap">
                      {meter.limit === null ? "unknown" : `${meter.limit.toLocaleString()} ${meter.unit} / ${meter.period === "day" ? "day" : "mo"}`}
                    </td>
                    <td className="py-2 pr-3">{meter.tracked ? meterBar(meter) : <span className="text-xs text-[#b3a694]">not tracked yet</span>}</td>
                    <td className="py-2 pr-3">
                      <span className={`inline-block rounded-full px-2 py-0.5 text-xs ${statusPill(meter.configured ? meter.status : "unconfigured")}`}>
                        {meter.configured ? meter.status : "unconfigured"}
                      </span>
                    </td>
                    <td className="py-2">{meter.configured ? "yes" : "no"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-xs text-[#b3a694]">
            Vercel compute and Neon usage aren&apos;t visible from inside the app — check the{" "}
            <a href="https://vercel.com/dashboard" className="text-[#ecd0ab] hover:underline">
              Vercel dashboard
            </a>{" "}
            and the{" "}
            <a href="https://console.neon.tech" className="text-[#ecd0ab] hover:underline">
              Neon dashboard
            </a>
            . Database size below is measured live from Postgres.
          </p>
        </Section>

        <Section title="Cron health">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-sm">
              <thead>
                <tr className="text-xs text-[#b3a694]">
                  <th className="py-2 pr-3 font-medium">Job</th>
                  <th className="py-2 pr-3 font-medium">Schedule</th>
                  <th className="py-2 pr-3 font-medium">Last activity</th>
                  <th className="py-2 pr-3 font-medium">Status</th>
                  <th className="py-2 font-medium">Detail</th>
                </tr>
              </thead>
              <tbody>
                {crons.map((cron) => (
                  <tr
                    key={cron.id}
                    className={`border-t border-white/10 align-top ${cron.status === "failing" ? "bg-red-500/10" : ""}`}
                  >
                    <td className="py-2 pr-3">{cron.label}</td>
                    <td className="py-2 pr-3 text-[#b3a694]">{cron.schedule}</td>
                    <td className="py-2 pr-3 whitespace-nowrap">{rel(cron.lastActivity)}</td>
                    <td className="py-2 pr-3">
                      <span className={`inline-block rounded-full px-2 py-0.5 text-xs ${statusPill(cron.status)}`}>
                        {cron.status}
                      </span>
                    </td>
                    <td className="py-2 text-[#b3a694]">
                      {cron.detail}
                      {cron.lastError ? (
                        <span className="mt-1 block break-words text-red-200">Last error: {cron.lastError}</span>
                      ) : null}
                      {cron.failingSince ? (
                        <span className="mt-1 block text-red-200/80">
                          Failing since {rel(cron.failingSince)}
                          {cron.consecutiveFailures > 0 ? ` (${cron.consecutiveFailures} run(s) in a row)` : ""}
                        </span>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {pull && pull.history.length > 0 ? (
            <div className="mt-4">
              <h3 className="mb-2 text-sm font-medium">Discord pull — recent runs (newest first)</h3>
              <p className="mb-2 text-xs text-[#b3a694]">
                The run log is how a dead pull is caught: the same error every 15 minutes, zero messages fetched, is a
                server going dark. Older runs live in discord_pull_runs.
              </p>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] text-left text-sm">
                  <thead>
                    <tr className="text-xs text-[#b3a694]">
                      <th className="py-2 pr-3 font-medium">Run</th>
                      <th className="py-2 pr-3 font-medium">Messages</th>
                      <th className="py-2 pr-3 font-medium">Drafts</th>
                      <th className="py-2 pr-3 font-medium">Result</th>
                      <th className="py-2 font-medium">Error</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pull.history.map((run) => (
                      <tr
                        key={run.runAt}
                        className={`border-t border-white/10 align-top ${run.ok ? "" : "bg-red-500/10"}`}
                      >
                        <td className="py-2 pr-3 whitespace-nowrap">{rel(run.runAt)}</td>
                        <td className="py-2 pr-3">{run.messagesFetched ?? 0}</td>
                        <td className="py-2 pr-3">{run.draftsCreated ?? 0}</td>
                        <td className="py-2 pr-3">
                          <span
                            className={`inline-block rounded-full px-2 py-0.5 text-xs ${statusPill(run.ok ? "ok" : "failing")}`}
                          >
                            {run.ok ? "ok" : "failed"}
                          </span>
                        </td>
                        <td className="py-2 text-[#b3a694]">
                          {run.errors.length > 0 ? (
                            run.errors.map((error, i) => (
                              <span key={i} className="block break-words text-red-200">
                                {error}
                              </span>
                            ))
                          ) : (
                            "—"
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}
        </Section>

        <Section title={`Delivery watch (${deliveryWatch.openFlags} open flag${deliveryWatch.openFlags === 1 ? "" : "s"})`}>
          <p className="mb-3 text-sm text-[#b3a694]">
            Proactive late-order flags (ticket automation, PR #73) — the watch flags shipped orders that run past
            their delivery estimate instead of waiting for a complaint, and DMs you, the buyer, and the seller.{" "}
            {deliveryWatch.lastFlaggedAt ? `Last flag ${rel(deliveryWatch.lastFlaggedAt)}.` : "No flags recorded yet — nothing has run late, or migration 036 (ticket automation) is not applied yet."}
          </p>
          {deliveryWatch.atRisk.length === 0 ? (
            <p className="text-sm text-[#b3a694]">No orders at risk right now.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-left text-sm">
                <thead>
                  <tr className="text-xs text-[#b3a694]">
                    <th className="py-2 pr-3 font-medium">Order</th>
                    <th className="py-2 pr-3 font-medium">Buyer → Seller</th>
                    <th className="py-2 pr-3 font-medium">Price</th>
                    <th className="py-2 pr-3 font-medium">Late by</th>
                    <th className="py-2 pr-3 font-medium">Why</th>
                    <th className="py-2 pr-3 font-medium">Notified</th>
                    <th className="py-2 font-medium">Flagged</th>
                  </tr>
                </thead>
                <tbody>
                  {deliveryWatch.atRisk.map((order) => (
                    <tr key={order.orderId} className="border-t border-white/10 bg-red-500/5 align-top">
                      <td className="py-2 pr-3">
                        <Link href={`/account/orders/${order.orderId}`} className="text-[#ecd0ab] hover:underline">
                          {order.cardName}
                        </Link>
                        <span className="block text-xs text-[#b3a694]">
                          {order.carrier ?? "no carrier"} {order.trackingNumber ?? "no tracking"} · {order.status}
                        </span>
                      </td>
                      <td className="py-2 pr-3 whitespace-nowrap">
                        {order.buyerName ?? "—"} → {order.sellerName ?? "—"}
                      </td>
                      <td className="py-2 pr-3 whitespace-nowrap">{money(order.priceCents)}</td>
                      <td className="py-2 pr-3 whitespace-nowrap text-red-200">
                        {order.daysLate} day{order.daysLate === 1 ? "" : "s"}
                        <span className="block text-xs text-[#b3a694]">
                          {order.estimateSource === "carrier" ? `ETA ${order.estimatedDelivery ?? "?"}` : "no carrier ETA"}
                        </span>
                      </td>
                      <td className="py-2 pr-3 text-[#b3a694]">{order.reason}</td>
                      <td className="py-2 pr-3 text-xs text-[#b3a694]">
                        {order.notifiedAdmin ? "✓ you" : "· you"}
                        <span className="block">{order.notifiedBuyer ? "✓ buyer" : "· buyer"}</span>
                        <span className="block">{order.notifiedSeller ? "✓ seller" : "· seller"}</span>
                      </td>
                      <td className="py-2 whitespace-nowrap">{rel(order.flaggedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Section>

        <Section title={`Servers (${servers.length})`}>
          {servers.length === 0 ? (
            <p className="text-sm text-[#b3a694]">No servers enlisted yet.</p>
          ) : (
            [...byOwner.entries()].map(([ownerId, owned]) => (
              <div key={ownerId} className="mb-4 last:mb-0">
                <h3 className="mb-2 text-sm font-medium text-[#d4a574]">
                  {ownerId === "unowned"
                    ? "Owner not set yet"
                    : (owned[0]?.ownerName ?? ownerId)}
                </h3>
                <ul className="flex flex-col gap-3">
                  {owned.map((server) => (
                    <li key={server.guildId} className="rounded-xl border border-white/10 p-3">
                      <div className="flex items-center gap-3">
                        {server.iconUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={server.iconUrl} alt="" className="h-10 w-10 rounded-xl object-cover" />
                        ) : (
                          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/10 font-serif text-xl">
                            {(server.name || "?").slice(0, 1).toUpperCase()}
                          </span>
                        )}
                        <span>
                          <Link href={`/servers/${server.guildId}`} className="font-serif text-xl leading-tight hover:underline">
                            {server.name}
                          </Link>
                          <span className="block text-xs text-[#b3a694]">
                            {server.guildId} · {server.billing}
                            {server.pilotEndsAt ? ` · pilot ends ${date(server.pilotEndsAt)}` : ""}
                          </span>
                          <span
                            className={`mt-1 inline-block rounded-full border px-2 py-0.5 text-xs ${server.enabled && server.storefrontEnabled ? "border-white/15 text-[#ecd0ab]" : "border-red-400/40 text-red-200"}`}
                          >
                            {server.enabled && server.storefrontEnabled
                              ? "Live"
                              : "Offline — storefront dark, not read by the pull or gateway"}
                          </span>
                        </span>
                      </div>
                      <dl className="mt-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
                        <div>
                          <dt className="text-xs text-[#b3a694]">Channels</dt>
                          <dd>{server.channels}</dd>
                        </div>
                        <div>
                          <dt className="text-xs text-[#b3a694]">Listings</dt>
                          <dd>{server.listings}</dd>
                        </div>
                        <div>
                          <dt className="text-xs text-[#b3a694]">Orders / volume</dt>
                          <dd>
                            {server.orders} · {money(server.gmvCents)}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-xs text-[#b3a694]">Open tickets</dt>
                          <dd>{server.openTickets}</dd>
                        </div>
                      </dl>
                      <p className="mt-2 text-xs text-[#b3a694]">
                        Subscription: {server.billingStatus === "active" ? "$19/mo" : server.billingStatus}
                        {server.stripeSubscriptionId ? ` · Stripe sub ${server.stripeSubscriptionId}` : " · no Stripe subscription yet"}
                        {server.stripeCustomerId ? ` · customer ${server.stripeCustomerId}` : ""}
                      </p>
                    </li>
                  ))}
                </ul>
              </div>
            ))
          )}
        </Section>

        <Section title={`Users (${overview.users})`}>
          {users.length === 0 ? (
            <p className="text-sm text-[#b3a694]">No users signed up yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[560px] text-left text-sm">
                <thead>
                  <tr className="text-xs text-[#b3a694]">
                    <th className="py-2 pr-3 font-medium">User</th>
                    <th className="py-2 pr-3 font-medium">Servers</th>
                    <th className="py-2 pr-3 font-medium">First seen</th>
                    <th className="py-2 font-medium">Last seen</th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((user) => (
                    <tr key={user.id} className="border-t border-white/10">
                      <td className="py-2 pr-3">
                        <span className="flex items-center gap-2">
                          {user.avatarUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={user.avatarUrl} alt="" className="h-6 w-6 rounded-full object-cover" />
                          ) : (
                            <span className="flex h-6 w-6 items-center justify-center rounded-full bg-white/10 text-xs">
                              {(user.name || "?").slice(0, 1).toUpperCase()}
                            </span>
                          )}
                          <span>
                            {user.name || user.id}
                            {user.isOwner ? <span className="ml-2 rounded-full bg-white/10 px-2 py-0.5 text-xs">Owner</span> : null}
                          </span>
                        </span>
                        <span className="block text-xs text-[#b3a694]">{user.id}</span>
                      </td>
                      <td className="py-2 pr-3">{user.guildCount}</td>
                      <td className="py-2 pr-3">{date(user.firstSeenAt)}</td>
                      <td className="py-2">{rel(user.lastSeenAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Section>

        <Section title={`Everyone's purchases (${overview.orders})`}>
          {orders.length === 0 ? (
            <p className="text-sm text-[#b3a694]">No orders yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-left text-sm">
                <thead>
                  <tr className="text-xs text-[#b3a694]">
                    <th className="py-2 pr-3 font-medium">Card</th>
                    <th className="py-2 pr-3 font-medium">Buyer → seller</th>
                    <th className="py-2 pr-3 font-medium">Amount</th>
                    <th className="py-2 pr-3 font-medium">Charsi take</th>
                    <th className="py-2 pr-3 font-medium">Status</th>
                    <th className="py-2 font-medium">Date</th>
                  </tr>
                </thead>
                <tbody>
                  {orders.map((order) => (
                    <tr key={order.id} className="border-t border-white/10">
                      <td className="py-2 pr-3">
                        {order.cardId ?? "—"}
                        <span className="block text-xs text-[#b3a694]">
                          {[order.kind, order.company, order.grade].filter(Boolean).join(" · ") || "listing"}
                        </span>
                      </td>
                      <td className="py-2 pr-3">
                        {order.buyerName ?? "—"} → {order.sellerName ?? "—"}
                      </td>
                      <td className="py-2 pr-3 whitespace-nowrap">{money(order.finalCents)}</td>
                      <td className="py-2 pr-3 whitespace-nowrap">{money(order.feeCents)}</td>
                      <td className="py-2 pr-3">
                        <span className={`inline-block rounded-full px-2 py-0.5 text-xs ${statusPill(order.status === "paid" || order.status === "delivered" ? "ok" : order.status === "disputed" || order.status === "refunded" ? "critical" : "unknown")}`}>
                          {order.status}
                        </span>
                      </td>
                      <td className="py-2 whitespace-nowrap">{date(order.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Section>

        <Section title={`Tickets (${openTickets.length} open)`}>
          {tickets.length === 0 ? (
            <p className="text-sm text-[#b3a694]">No tickets yet.</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {tickets.map((ticket) => (
                <li key={ticket.id} className="flex flex-wrap items-baseline gap-2 rounded-xl border border-white/10 p-3 text-sm">
                  <Link href={`/support/tickets?id=${ticket.id}`} className="font-medium hover:underline">
                    {ticket.subject || "Untitled ticket"}
                  </Link>
                  <span className={`inline-block rounded-full px-2 py-0.5 text-xs ${statusPill(ticket.status === "open" ? "warning" : ticket.status === "closed" ? "ok" : "unknown")}`}>
                    {ticket.status}
                  </span>
                  <span className="text-xs text-[#b3a694]">
                    {ticket.reporterName} · via {ticket.source} · {rel(ticket.createdAt)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section title="Database">
          <p className="text-sm">
            Size: {bytes(dbSize.bytes)} (measured live from Postgres)
          </p>
          <dl className="mt-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-3">
            {dbSize.tables.map((table) => (
              <div key={table.name} className="rounded-xl border border-white/10 p-3">
                <dt className="text-xs text-[#b3a694]">{table.name}</dt>
                <dd className="mt-1">{table.rows.toLocaleString()} rows</dd>
              </div>
            ))}
          </dl>
        </Section>
      </main>
    </div>
  );
}
