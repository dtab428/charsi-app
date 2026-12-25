import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { SignInButton, SiteHeader } from "@/components/account-menu";
import { Button } from "@/components/ui/button";
import { Send } from "lucide-react";
import { BugReportForm } from "@/components/bug-report-form";
import { TicketOrderForm } from "@/components/ticket-order-form";
import { TicketPhotoForm } from "@/components/ticket-photo-form";
import { TicketStatusIcon } from "@/components/ticket-status-icon";
import { carrierTrackingUrl, detectCarrier, trackingStatusLabel, type TrackingStatusValue } from "@/lib/carriers";
import { buildAnnouncementEmbed, sendChannelMessage } from "@/lib/discord";
import { getGuildConfig, listDiscordServers } from "@/lib/discord-scrape-store";
import { buildBugTicketMessage, bugTicketSubject, notifyDanOfBugReport, parseBugWhere } from "@/lib/bug-report";
import { getListing } from "@/lib/marketplace-store";
import { emitNotification } from "@/lib/notifications";
import { getOrderRow } from "@/lib/order-store";
import { snapshotForOrder } from "@/lib/order-ticket";
import { getOrderById } from "@/lib/orders";
import { currentUser } from "@/lib/session";
import { defaultSiteOrigin } from "@/lib/auction-notify";
import { sendTicketDM } from "@/lib/ticket-discord";
import {
  buildOrderSnapshot,
  formatTicketPrefill,
  isTicketCategory,
  orderTicketSubject,
  TICKET_CATEGORIES,
  ticketCategoryHint,
  ticketCategoryLabel,
  ticketCategoryNeedsPhotos,
  ticketFunnelPrompts,
} from "@/lib/ticket-categories";
import { defaultTicketStore, parseTicketMessage, ticketStatusLabel } from "@/lib/tickets";

export const metadata: Metadata = { title: "Support tickets · Charsi" };

type Search = Promise<{ id?: string; status?: string; notice?: string; order?: string; bug?: string }>;

const NOTICES: Record<string, string> = {
  replied: "Reply sent.",
  assigned: "Ticket assigned.",
  closed: "Ticket closed.",
  announced: "Announcement posted.",
  "announce-failed": "Discord didn’t accept that announcement.",
  "no-channel": "That server has no announcements channel configured.",
  created: "Ticket opened — support already has your order, card, price, and tracking.",
  "already-open": "You already have an open ticket for this order — add to that one instead of opening another.",
  "created-dm-failed": "Ticket opened. The Discord DM didn’t go through (the bot may not be able to DM you) — the ticket is on the site either way.",
  "bug-created": "Bug report filed — Dan’s been pinged and will look at it.",
  "bug-created-dm-failed": "Bug report filed. The ping to Dan didn’t go through — the ticket is in the queue on the site either way.",
  error: "That didn’t save right now.",
};

/**
 * Open a pre-filled ticket from an order (migration 036): the ticket
 * is generated already filled with the exact order — card, grade,
 * buyer, seller, price, dates, carrier, tracking + live tracking
 * status — and the funnel category routes it to the right questions.
 * The reporter just picks a category and writes what happened. With
 * "Keep me updated in Discord", the bot DMs a short confirmation
 * with a link to the ticket (best-effort — a failed DM never blocks
 * the ticket); later updates arrive as ticket DMs with the same
 * link, via the slice-22 notification feed.
 */
async function createOrderTicket(formData: FormData) {
  "use server";
  const user = await currentUser();
  const orderId = String(formData.get("orderId") ?? "");
  if (!user || !orderId) redirect("/support/tickets?notice=error");
  // One open ticket per order: a second create for the same order
  // lands on the ticket that's already open instead of opening
  // another one. (The button and the form are hidden once one is
  // open — this is the server-side backstop for a direct POST.)
  const existing = await defaultTicketStore.findOpenForOrder(orderId, user.id).catch(() => null);
  if (existing) redirect(`/support/tickets?id=${existing.id}&notice=already-open`);
  const rawCategory = formData.get("category");
  const category = isTicketCategory(rawCategory) ? rawCategory : null;
  const message = parseTicketMessage(formData.get("message"));
  if (!category || !message) redirect(`/support/tickets?order=${orderId}&notice=error`);
  const photoUrls = formData
    .getAll("photoUrls")
    .filter((url): url is string => typeof url === "string" && url.startsWith("https://"))
    .slice(0, 4);
  const built = await snapshotForOrder(orderId, user.id).catch(() => null);
  let orderSnapshot = built?.snapshot ?? null;
  if (!orderSnapshot) {
    // Demo (seed) orders have no DB row — pre-fill from the seed's
    // own fields, with an honest "unknown" tracking status.
    const seed = await getOrderById(orderId, user.id);
    if (!seed) redirect(`/support/tickets?order=${orderId}&notice=error`);
    orderSnapshot = buildOrderSnapshot(
      {
        id: seed.id,
        cardName: seed.cardName,
        printLabel: seed.printLabel,
        condition: seed.condition,
        priceCents: seed.priceCents,
        date: seed.date,
        status: seed.status,
        buyerName: seed.buyer,
        sellerName: seed.seller,
        carrier: seed.shipping.carrier,
        trackingNumber: seed.shipping.trackingNumber,
      },
      {
        status: "unknown",
        estimatedDelivery: null,
        lastEvent: null,
        source: "none",
        trackingUrl: carrierTrackingUrl(detectCarrier(seed.shipping.trackingNumber), seed.shipping.trackingNumber),
      },
    );
  }
  const ticket = await defaultTicketStore.create({
    reporterId: user.id,
    reporterName: user.name,
    subject: orderTicketSubject(orderSnapshot, category),
    message: formatTicketPrefill(orderSnapshot, category, message),
    listingId: null,
    orderId,
    source: "web",
    category,
    orderSnapshot,
    photoUrls,
  });
  let notice = "created";
  if (formData.get("discordDm") === "yes") {
    // No Request in a server action — the production origin (or
    // APP_URL) is what the DM's ticket link needs.
    const sent = await sendTicketDM(user.id, ticket, defaultSiteOrigin()).catch(() => ({ configured: false, ok: false }));
    if (!sent.ok) notice = "created-dm-failed";
  }
  redirect(`/support/tickets?id=${ticket.id}&notice=${notice}`);
}

/**
 * File a bug report from the site (?bug=1): what happened, where,
 * optional screenshot. A ticket with category "bug" — same store,
 * no order attached — and Dan gets pinged (DM + feed) so the report
 * reaches him instead of sitting in the queue. A failed ping never
 * blocks the ticket; the notice says so plainly.
 */
async function createBugTicket(formData: FormData) {
  "use server";
  const user = await currentUser();
  if (!user) redirect("/support/tickets?notice=error");
  const message = parseTicketMessage(formData.get("message"));
  const where = parseBugWhere(formData.get("where"));
  if (!message) redirect("/support/tickets?bug=1&notice=error");
  const photoUrls = formData
    .getAll("photoUrls")
    .filter((url): url is string => typeof url === "string" && url.startsWith("https://"))
    .slice(0, 4);
  const ticket = await defaultTicketStore.create({
    reporterId: user.id,
    reporterName: user.name,
    subject: bugTicketSubject(where),
    message: buildBugTicketMessage(message, where),
    listingId: null,
    orderId: null,
    source: "web",
    category: "bug",
    photoUrls,
  });
  const notified = await notifyDanOfBugReport(ticket, defaultSiteOrigin()).catch(() => ({ adminConfigured: false, dm: null, feedCreated: false }));
  redirect(`/support/tickets?id=${ticket.id}&notice=${notified.dm?.ok ? "bug-created" : "bug-created-dm-failed"}`);
}

/** Reply to a ticket — reporter following up, or an admin. Manual only; no auto-replies in this slice. */
async function replyToTicket(formData: FormData) {
  "use server";
  const user = await currentUser();
  const id = String(formData.get("id") ?? "");
  if (!user || !id) redirect("/support/tickets?notice=error");
  const ticket = await defaultTicketStore.get(id);
  const admin = await defaultTicketStore.isAdmin(user.id);
  const message = parseTicketMessage(formData.get("message"));
  if (!ticket || !message) redirect(`/support/tickets?id=${id}&notice=error`);
  const allowed = admin || ticket.reporterId === user.id;
  if (!allowed || ticket.status === "closed") redirect(`/support/tickets?id=${id}&notice=error`);
  const reply = await defaultTicketStore.reply(id, user.id, user.name, message);
  if (!reply) redirect(`/support/tickets?id=${id}&notice=error`);
  // Slice 22: a reply from someone else pings the reporter — the
  // reporter replying to their own ticket notifies nobody. Best-effort.
  // (Same wiring as POST /api/tickets/[id]; server actions have no
  // Request, so the origin comes from defaultSiteOrigin().) The dedup
  // key is the reply, not the ticket — every reply is its own update
  // and its own DM, not just the first one.
  if (user.id !== ticket.reporterId) {
    await emitNotification(
      {
        userId: ticket.reporterId,
        type: "ticket_reply",
        title: `Reply on your ticket: ${ticket.subject}`,
        body: `${user.name} replied: “${message.slice(0, 200)}${message.length > 200 ? "…" : ""}”`,
        link: `/support/tickets?id=${id}`,
        refType: "ticket",
        refId: reply.id,
      },
      defaultSiteOrigin(),
    ).catch(() => undefined);
  }
  redirect(`/support/tickets?id=${id}&notice=replied`);
}

/** Assign a ticket to yourself (or unassign) — admin only. */
async function assignTicket(formData: FormData) {
  "use server";
  const user = await currentUser();
  const id = String(formData.get("id") ?? "");
  if (!user || !id) redirect("/support/tickets?notice=error");
  if (!(await defaultTicketStore.isAdmin(user.id))) redirect(`/support/tickets?id=${id}&notice=error`);
  const assigneeId = String(formData.get("assignee") ?? "");
  const updated = await defaultTicketStore.assign(id, assigneeId === "me" ? user.id : null, assigneeId === "me" ? user.name : null);
  if (!updated) redirect(`/support/tickets?id=${id}&notice=error`);
  // A status change is an update for the reporter, same as a reply:
  // the bot DMs it with a link to the ticket. Best-effort; never the
  // reporter DMing themself (Dan is both admin and reporter on test
  // tickets). The dedup key is this change, not the ticket — a ticket
  // assigned twice notifies twice.
  if (user.id !== updated.reporterId) {
    await emitNotification(
      {
        userId: updated.reporterId,
        type: "ticket_assigned",
        title: `Update on your ticket: ${updated.subject}`,
        body: assigneeId === "me" ? `${user.name} is looking into it.` : "Your ticket is back in the open queue.",
        link: `/support/tickets?id=${id}`,
        refType: "ticket",
        refId: `${id}::assigned::${updated.updatedAt}`,
      },
      defaultSiteOrigin(),
    ).catch(() => undefined);
  }
  redirect(`/support/tickets?id=${id}&notice=assigned`);
}

/** Close a ticket — admin only. The bot never closes one. */
async function closeTicket(formData: FormData) {
  "use server";
  const user = await currentUser();
  const id = String(formData.get("id") ?? "");
  if (!user || !id) redirect("/support/tickets?notice=error");
  if (!(await defaultTicketStore.isAdmin(user.id))) redirect(`/support/tickets?id=${id}&notice=error`);
  const updated = await defaultTicketStore.close(id);
  if (!updated) redirect(`/support/tickets?id=${id}&notice=error`);
  // Same as assign: a close is an update for the reporter, with a
  // link to the ticket. Best-effort, never a DM to themself.
  if (user.id !== updated.reporterId) {
    await emitNotification(
      {
        userId: updated.reporterId,
        type: "ticket_closed",
        title: `Update on your ticket: ${updated.subject}`,
        body: "Your ticket was closed.",
        link: `/support/tickets?id=${id}`,
        refType: "ticket",
        refId: `${id}::closed::${updated.updatedAt}`,
      },
      defaultSiteOrigin(),
    ).catch(() => undefined);
  }
  redirect(`/support/tickets?id=${id}&notice=closed`);
}

/** Post an announcement embed — admin only, to a configured channel only. */
async function postAnnouncement(formData: FormData) {
  "use server";
  const user = await currentUser();
  if (!user) redirect("/support/tickets?notice=error");
  if (!(await defaultTicketStore.isAdmin(user.id))) redirect("/support/tickets?notice=error");
  const guildId = String(formData.get("guildId") ?? "");
  const title = String(formData.get("title") ?? "").trim();
  const body = String(formData.get("body") ?? "").trim();
  const imageUrl = String(formData.get("imageUrl") ?? "").trim() || null;
  if (!guildId || !title || !body) redirect("/support/tickets?notice=error");
  const config = await getGuildConfig(guildId);
  if (!config?.announcementsChannelId) redirect("/support/tickets?notice=no-channel");
  const result = await sendChannelMessage(config.announcementsChannelId, [buildAnnouncementEmbed({ title, body, imageUrl })]);
  redirect(`/support/tickets?notice=${result.ok ? "announced" : "announce-failed"}`);
}

export default async function SupportTicketsPage({ searchParams }: { searchParams?: Search }) {
  const { id, status, notice, order, bug } = (await searchParams) ?? {};
  const user = await currentUser();
  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
        <div>
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">Support tickets</h1>
          <p className="mt-2 text-sm text-[#b3a694]">
            Open one from Discord with /ticket, or from the “Open a ticket” button when the bot can’t answer. Dan works through them here — replies are written by a person, never drafted by the bot.
          </p>
        </div>
        {notice ? <p className="text-sm text-[#ecd0ab]">{NOTICES[notice] ?? null}</p> : null}
        {!user ? (
          <div className="flex flex-col items-start gap-3 rounded-2xl border border-dashed border-white/15 p-6">
            <p className="text-[#f3ecdf]">Sign in with Discord to see your tickets.</p>
            <SignInButton />
          </div>
        ) : bug ? (
          <BugReportSection />
        ) : order ? (
          <OrderTicketSection orderId={order} userId={user.id} />
        ) : id ? (
          <TicketDetail ticketId={id} userId={user.id} />
        ) : (
          <TicketQueue userId={user.id} status={status ?? "all"} />
        )}
      </main>
    </div>
  );
}

/** The bug-report landing (?bug=1): what happened, where, optional screenshot — files as a ticket with category "bug" and pings Dan. */
function BugReportSection() {
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-[#b3a694]">
        <Link href="/support/tickets" className="text-[#ecd0ab] hover:underline">
          ← Back to tickets
        </Link>
      </p>
      <BugReportForm createAction={createBugTicket} />
    </div>
  );
}

/** The "Get help with this order" landing: the order, pre-filled, with the category funnel. */
async function OrderTicketSection({ orderId, userId }: { orderId: string; userId: string }) {
  const built = await snapshotForOrder(orderId, userId).catch(() => null);
  const seed = built ? null : await getOrderById(orderId, userId);
  if (!built && !seed) {
    return (
      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <p className="text-sm text-[#f3ecdf]">No order like that — or it isn’t yours.</p>
        <Link href="/support/tickets" className="text-sm text-[#ecd0ab] hover:underline">
          Back to tickets
        </Link>
      </section>
    );
  }
  // One open ticket per order: when one is already open, the form
  // never renders — the reporter adds to the open ticket instead.
  // A closed ticket does not block a new one.
  const openTicket = await defaultTicketStore.findOpenForOrder(orderId, userId).catch(() => null);
  if (openTicket) {
    return (
      <div className="flex flex-col gap-4">
        <p className="text-sm text-[#b3a694]">
          <Link href={`/account/orders/${orderId}`} className="text-[#ecd0ab] hover:underline">
            ← Back to the order
          </Link>
        </p>
        <section className="flex flex-col items-start gap-3 rounded-2xl border border-[#d4a574]/50 bg-[#1c1814]/80 p-4">
          <h3 className="flex items-center gap-2 text-sm font-medium text-[#f3ecdf]">
            <TicketStatusIcon status={openTicket.status} />
            Support ticket open
          </h3>
          <p className="text-sm text-[#b3a694]">
            {openTicket.subject ? `${openTicket.subject} — ` : ""}
            {openTicket.message.length > 120 ? `${openTicket.message.slice(0, 119)}…` : openTicket.message}
          </p>
          <p className="text-sm text-[#b3a694]">Everything about this order gets resolved in that one ticket — add your update there instead of opening another.</p>
          <Link
            href={`/support/tickets?id=${openTicket.id}`}
            className="rounded-full bg-[#d4a574] px-4 py-2 text-sm font-medium text-[#14110e] hover:bg-[#ecd0ab]"
          >
            View your open ticket →
          </Link>
        </section>
      </div>
    );
  }
  const snapshot = built?.snapshot;
  const tracking = snapshot
    ? { label: trackingStatusLabel(snapshot.trackingStatus as TrackingStatusValue), url: snapshot.trackingUrl }
    : { label: "Unknown", url: null };
  const summary = snapshot
    ? {
        cardName: snapshot.cardName,
        printLabel: snapshot.printLabel,
        condition: snapshot.condition,
        priceCents: snapshot.priceCents,
        date: snapshot.orderDate,
        status: snapshot.status,
        carrier: snapshot.carrier,
        trackingNumber: snapshot.trackingNumber,
        trackingStatusLabel: tracking.label,
        trackingUrl: tracking.url,
        deliveryStatus: snapshot.deliveryStatus,
      }
    : seed
      ? {
          cardName: seed.cardName,
          printLabel: seed.printLabel,
          condition: seed.condition,
          priceCents: seed.priceCents,
          date: seed.date,
          status: seed.status,
          carrier: seed.shipping.carrier,
          trackingNumber: seed.shipping.trackingNumber,
          trackingStatusLabel: "Unknown",
          trackingUrl: null,
          deliveryStatus: seed.status === "shipped" ? "Shipped — not delivered yet" : `Order is ${seed.status}`,
        }
      : null;
  if (!summary) {
    return (
      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <p className="text-sm text-[#f3ecdf]">That order couldn’t be read right now.</p>
        <Link href="/support/tickets" className="text-sm text-[#ecd0ab] hover:underline">
          Back to tickets
        </Link>
      </section>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-[#b3a694]">
        <Link href={`/account/orders/${orderId}`} className="text-[#ecd0ab] hover:underline">
          ← Back to the order
        </Link>
      </p>
      <TicketOrderForm
        orderId={orderId}
        summary={summary}
        categories={TICKET_CATEGORIES.map((category) => ({
          id: category,
          label: ticketCategoryLabel(category),
          hint: ticketCategoryHint(category),
          prompts: ticketFunnelPrompts(category),
          needsPhotos: ticketCategoryNeedsPhotos(category),
        }))}
        createAction={createOrderTicket}
      />
    </div>
  );
}

async function TicketQueue({ userId, status }: { userId: string; status: string }) {
  const admin = await defaultTicketStore.isAdmin(userId);
  const tickets = admin
    ? await defaultTicketStore.listForQueue(status === "open" || status === "assigned" || status === "closed" ? status : "all")
    : await defaultTicketStore.listForUser(userId);
  const servers = admin ? await listDiscordServers().catch(() => []) : [];
  return (
    <div className="flex flex-col gap-6">
      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">{admin ? "Queue" : "My tickets"}</h3>
        <p className="mb-3 text-sm text-[#b3a694]">
          Found a bug?{" "}
          <Link href="/support/tickets?bug=1" className="text-[#ecd0ab] hover:underline">
            Report it
          </Link>{" "}
          — it lands here as a ticket and Dan gets pinged. You can also report it from Discord with /report, or by DMing the bot.
        </p>
        {admin ? (
          <div className="mb-3 flex flex-wrap gap-2 text-sm">
            {(["all", "open", "assigned", "closed"] as const).map((filter) => (
              <Link
                key={filter}
                href={`/support/tickets?status=${filter}`}
                className={`flex items-center gap-1.5 rounded-full border px-3 py-1 ${status === filter || (status === "all" && filter === "all") ? "border-[#d4a574] text-[#ecd0ab]" : "border-white/15 text-[#b3a694]"}`}
              >
                {filter === "all" ? null : <TicketStatusIcon status={filter} className="h-3.5 w-3.5 shrink-0" />}
                {filter === "all" ? "All" : ticketStatusLabel(filter)}
              </Link>
            ))}
          </div>
        ) : null}
        {tickets.length === 0 ? (
          <p className="text-sm text-[#b3a694]">{admin ? "No tickets in the queue." : "No tickets yet. Open one from Discord with /ticket."}</p>
        ) : (
          <ul className="flex flex-col gap-3">
            {tickets.map((ticket) => (
              <li key={ticket.id} className="flex items-start gap-2 text-sm">
                <span className="mt-0.5">
                  <TicketStatusIcon status={ticket.status} />
                </span>
                <span className="min-w-0 flex-1">
                  <Link href={`/support/tickets?id=${ticket.id}`} className="block truncate text-[#f3ecdf] hover:underline">
                    {ticket.reporterName}: {ticket.message.length > 80 ? `${ticket.message.slice(0, 79)}…` : ticket.message}
                  </Link>
                  <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#b3a694]">
                    {ticket.category ? (
                      <span className="rounded-full border border-white/15 px-2 py-0.5 text-[#ecd0ab]">{ticketCategoryLabel(ticket.category)}</span>
                    ) : null}
                    <span>
                      {ticket.replyCount} {ticket.replyCount === 1 ? "reply" : "replies"}
                    </span>
                    {ticket.assigneeName ? <span>· {ticket.assigneeName}</span> : null}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      {admin && servers.length > 0 ? (
        <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
          <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Post an announcement</h3>
          <form action={postAnnouncement} className="flex flex-col items-start gap-3">
            <p className="text-sm text-[#b3a694]">Title, body, and an optional image — posted as one embed to that server’s announcements channel.</p>
            <label className="flex w-full max-w-sm flex-col gap-1 text-sm text-[#f3ecdf]">
              Server
              <select name="guildId" className="h-10 rounded-xl border border-white/15 bg-[#14110e] px-3 text-sm text-[#f3ecdf]" required>
                {servers.map((server) => (
                  <option key={server.guildId} value={server.guildId}>
                    {server.name || server.guildId}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex w-full max-w-sm flex-col gap-1 text-sm text-[#f3ecdf]">
              Title
              <input name="title" maxLength={256} required className="h-10 rounded-xl border border-white/15 bg-[#14110e] px-3 text-sm text-[#f3ecdf]" />
            </label>
            <label className="flex w-full max-w-sm flex-col gap-1 text-sm text-[#f3ecdf]">
              Body
              <textarea name="body" maxLength={4096} required rows={4} className="rounded-xl border border-white/15 bg-[#14110e] px-3 py-2 text-sm text-[#f3ecdf]" />
            </label>
            <label className="flex w-full max-w-sm flex-col gap-1 text-sm text-[#f3ecdf]">
              Image URL (optional)
              <input name="imageUrl" type="url" placeholder="https://…" className="h-10 rounded-xl border border-white/15 bg-[#14110e] px-3 text-sm text-[#f3ecdf]" />
            </label>
            <Button type="submit">Post announcement</Button>
          </form>
        </section>
      ) : null}
    </div>
  );
}

async function TicketDetail({ ticketId, userId }: { ticketId: string; userId: string }) {
  const ticket = await defaultTicketStore.get(ticketId);
  if (!ticket) {
    return (
      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <p className="text-sm text-[#f3ecdf]">No ticket like that.</p>
        <Link href="/support/tickets" className="text-sm text-[#ecd0ab] hover:underline">
          Back to tickets
        </Link>
      </section>
    );
  }
  const admin = await defaultTicketStore.isAdmin(userId);
  let allowed = admin || ticket.reporterId === userId;
  if (!allowed && ticket.listingId) {
    const listing = await getListing(ticket.listingId).catch(() => null);
    allowed = listing?.sellerId === userId;
  }
  if (!allowed && ticket.orderId) {
    const order = await getOrderRow(ticket.orderId).catch(() => null);
    allowed = order?.buyerId === userId || order?.sellerId === userId;
  }
  if (!allowed) {
    return (
      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <p className="text-sm text-[#f3ecdf]">That ticket isn’t yours.</p>
        <Link href="/support/tickets" className="text-sm text-[#ecd0ab] hover:underline">
          Back to tickets
        </Link>
      </section>
    );
  }
  const replies = await defaultTicketStore.listReplies(ticketId);
  const canReply = admin || ticket.reporterId === userId;
  return (
    <div className="flex flex-col gap-6">
      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">
            <TicketStatusIcon status={ticket.status} />
            Ticket
            <span className="sr-only">{ticketStatusLabel(ticket.status)}</span>
          </h3>
          <Link href="/support/tickets" className="text-sm text-[#ecd0ab] hover:underline">
            Back to tickets
          </Link>
        </div>
        <p className="text-sm text-[#f3ecdf]">
          <span className="text-[#b3a694]">{ticket.reporterName} · </span>
          {ticket.message}
        </p>
        {ticket.category ? (
          <p className="mt-2 text-sm">
            <span className="rounded-full border border-[#d4a574] px-2 py-0.5 text-[#ecd0ab]">{ticketCategoryLabel(ticket.category)}</span>
          </p>
        ) : null}
        {ticket.orderSnapshot ? (
          <div className="mt-3 rounded-xl border border-white/10 bg-[#14110e] p-3 text-sm">
            <p className="text-[#f3ecdf]">
              {ticket.orderSnapshot.cardName}
              {ticket.orderSnapshot.printLabel ? ` · ${ticket.orderSnapshot.printLabel}` : ""}
              {ticket.orderSnapshot.condition ? ` · ${ticket.orderSnapshot.condition}` : ""} — ${(ticket.orderSnapshot.priceCents / 100).toFixed(2)}
            </p>
            <p className="mt-1 text-[#b3a694]">
              Ordered {ticket.orderSnapshot.orderDate} · {ticket.orderSnapshot.deliveryStatus}
            </p>
            <p className="mt-1 text-[#b3a694]">
              Buyer: {ticket.orderSnapshot.buyerName} · Seller: {ticket.orderSnapshot.sellerName}
            </p>
            {ticket.orderSnapshot.trackingNumber ? (
              <p className="mt-1 text-[#b3a694]">
                {ticket.orderSnapshot.carrier ?? "Carrier not recorded"} · tracking {ticket.orderSnapshot.trackingNumber} ·{" "}
                {trackingStatusLabel(
                  ticket.orderSnapshot.trackingStatus as TrackingStatusValue,
                )}
                {ticket.orderSnapshot.trackingStatusSource === "none" ? " (no carrier lookup configured)" : ""}
                {ticket.orderSnapshot.estimatedDelivery ? ` · estimated ${ticket.orderSnapshot.estimatedDelivery}` : ""}
                {ticket.orderSnapshot.trackingUrl ? (
                  <>
                    {" · "}
                    <a href={ticket.orderSnapshot.trackingUrl} target="_blank" rel="noreferrer" className="text-[#ecd0ab] hover:underline">
                      Track it
                    </a>
                  </>
                ) : null}
              </p>
            ) : (
              <p className="mt-1 text-[#b3a694]">No carrier or tracking recorded for this order.</p>
            )}
            <p className="mt-1 text-[#b3a694]">
              <Link href={`/account/orders/${ticket.orderSnapshot.orderId}`} className="text-[#ecd0ab] hover:underline">
                View order
              </Link>
            </p>
          </div>
        ) : null}
        {ticket.photoUrls.length > 0 ? (
          <div className="mt-3">
            <p className="text-sm text-[#b3a694]">Photos:</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {ticket.photoUrls.map((url) => (
                <a key={url} href={url} target="_blank" rel="noreferrer">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={url} alt="Item as received" className="h-24 w-24 rounded-xl border border-white/15 object-cover" />
                </a>
              ))}
            </div>
          </div>
        ) : null}
        {ticket.status !== "closed" && (admin || ticket.reporterId === userId) ? <TicketPhotoForm ticketId={ticket.id} /> : null}
        {ticket.listingId ? (
          <p className="mt-2 text-sm text-[#b3a694]">
            Listing:{" "}
            <Link href={`/listings/${ticket.listingId}`} className="text-[#ecd0ab] hover:underline">
              View listing
            </Link>
          </p>
        ) : null}
        {ticket.assigneeName ? (
          <p className="mt-2 flex items-center gap-1.5 text-sm text-[#b3a694]">
            <TicketStatusIcon status="assigned" className="h-3.5 w-3.5 shrink-0" />
            {ticket.assigneeName}
          </p>
        ) : null}
        {ticket.closedAt ? (
          <p className="mt-2 flex items-center gap-1.5 text-sm text-[#b3a694]">
            <TicketStatusIcon status="closed" className="h-3.5 w-3.5 shrink-0" />
            {new Date(ticket.closedAt).toLocaleDateString("en-US")}
          </p>
        ) : null}
      </section>
      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Replies</h3>
        {replies.length === 0 ? (
          <p className="text-sm text-[#b3a694]">No replies yet.</p>
        ) : (
          <ul className="flex flex-col gap-3">
            {replies.map((reply) => (
              <li key={reply.id} className="text-sm">
                <span className="text-[#b3a694]">{reply.authorName} · </span>
                <span className="text-[#f3ecdf]">{reply.message}</span>
              </li>
            ))}
          </ul>
        )}
        {ticket.status !== "closed" && canReply ? (
          <form action={replyToTicket} className="mt-4 flex flex-col items-start gap-3">
            <input type="hidden" name="id" value={ticket.id} />
            <label className="flex w-full max-w-lg flex-col gap-1 text-sm text-[#f3ecdf]">
              Reply
              <textarea name="message" maxLength={1000} required rows={3} className="rounded-xl border border-white/15 bg-[#14110e] px-3 py-2 text-sm text-[#f3ecdf]" />
            </label>
            <Button type="submit"><Send className="size-4 shrink-0" aria-hidden />Send reply</Button>
          </form>
        ) : null}
      </section>
      {admin && ticket.status !== "closed" ? (
        <section className="flex flex-wrap gap-3">
          <form action={assignTicket}>
            <input type="hidden" name="id" value={ticket.id} />
            <input type="hidden" name="assignee" value={ticket.assigneeId ? "" : "me"} />
            <Button type="submit">{ticket.assigneeId ? "Unassign" : "Assign to me"}</Button>
          </form>
          <form action={closeTicket}>
            <input type="hidden" name="id" value={ticket.id} />
            <Button type="submit">Close ticket</Button>
          </form>
        </section>
      ) : null}
    </div>
  );
}
