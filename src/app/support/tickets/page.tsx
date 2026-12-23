import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AccountMenu, SiteHeader } from "@/components/account-menu";
import { Button } from "@/components/ui/button";
import { buildAnnouncementEmbed, sendChannelMessage } from "@/lib/discord";
import { getGuildConfig, listDiscordServers } from "@/lib/discord-scrape-store";
import { getListing } from "@/lib/marketplace-store";
import { getOrderRow } from "@/lib/order-store";
import { currentUser } from "@/lib/session";
import { defaultTicketStore, parseTicketMessage, ticketStatusLabel } from "@/lib/tickets";

export const metadata: Metadata = { title: "Support tickets · Charsi" };

type Search = Promise<{ id?: string; status?: string; notice?: string }>;

const NOTICES: Record<string, string> = {
  replied: "Reply sent.",
  assigned: "Ticket assigned.",
  closed: "Ticket closed.",
  announced: "Announcement posted.",
  "announce-failed": "Discord didn’t accept that announcement.",
  "no-channel": "That server has no announcements channel configured.",
  error: "That didn’t save right now.",
};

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
  await defaultTicketStore.reply(id, user.id, user.name, message);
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
  const { id, status, notice } = (await searchParams) ?? {};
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
            <AccountMenu />
          </div>
        ) : id ? (
          <TicketDetail ticketId={id} userId={user.id} />
        ) : (
          <TicketQueue userId={user.id} status={status ?? "all"} />
        )}
      </main>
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
        {admin ? (
          <div className="mb-3 flex flex-wrap gap-2 text-sm">
            {(["all", "open", "assigned", "closed"] as const).map((filter) => (
              <Link
                key={filter}
                href={`/support/tickets?status=${filter}`}
                className={`rounded-full border px-3 py-1 ${status === filter || (status === "all" && filter === "all") ? "border-[#d4a574] text-[#ecd0ab]" : "border-white/15 text-[#b3a694]"}`}
              >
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
              <li key={ticket.id} className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                <Link href={`/support/tickets?id=${ticket.id}`} className="text-[#f3ecdf] hover:underline">
                  [{ticketStatusLabel(ticket.status)}] {ticket.reporterName}: {ticket.message.length > 80 ? `${ticket.message.slice(0, 79)}…` : ticket.message}
                </Link>
                <span className="text-[#b3a694]">
                  {ticket.replyCount} {ticket.replyCount === 1 ? "reply" : "replies"}
                  {ticket.assigneeName ? ` · ${ticket.assigneeName}` : ""}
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
        <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">
            Ticket · {ticketStatusLabel(ticket.status)}
          </h3>
          <Link href="/support/tickets" className="text-sm text-[#ecd0ab] hover:underline">
            Back to tickets
          </Link>
        </div>
        <p className="text-sm text-[#f3ecdf]">
          <span className="text-[#b3a694]">{ticket.reporterName} · </span>
          {ticket.message}
        </p>
        {ticket.listingId ? (
          <p className="mt-2 text-sm text-[#b3a694]">
            Listing:{" "}
            <Link href={`/listings/${ticket.listingId}`} className="text-[#ecd0ab] hover:underline">
              View listing
            </Link>
          </p>
        ) : null}
        {ticket.assigneeName ? <p className="mt-2 text-sm text-[#b3a694]">Assigned to {ticket.assigneeName}</p> : null}
        {ticket.closedAt ? <p className="mt-2 text-sm text-[#b3a694]">Closed {new Date(ticket.closedAt).toLocaleDateString("en-US")}</p> : null}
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
            <Button type="submit">Send reply</Button>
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
