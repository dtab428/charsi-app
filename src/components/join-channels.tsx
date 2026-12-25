"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { looksLikeTradingChannel } from "@/lib/discord-channels";
import { Tooltip } from "./tooltip";

export type JoinChannel = { id: string; name: string };

type Status = "ready" | "checking" | "not-added" | "error";

const LABEL = "mb-1 block text-xs font-medium tracking-wide text-[#b3a694] uppercase";
const CHECK_INTERVAL_MS = 5000;
const MAX_AUTO_CHECKS = 60; // 60 checks × 5s ≈ 5 minutes of polling.

/**
 * The "Channels Charsi reads" checklist on the join page's step 3.
 *
 * The authorize link opens Discord in a new tab and there is no
 * redirect back, so this component notices the bot's arrival itself
 * instead of telling the user to reload: while the bot is not
 * confirmed in, it re-checks GET /api/servers/[guildId]/bot-status
 * every 5 seconds (for the first 5 minutes) and whenever the tab
 * regains focus or becomes visible again — the moment the user
 * comes back from Discord's authorize screen. A "Check again"
 * button re-queries Discord on demand, for as long as the page is
 * open. Once the bot is in, the list renders in place — the form
 * around it is untouched, so categories the user already picked
 * are never wiped by a refresh.
 *
 * States are honest, never a spinner with no answer: "Checking
 * for the bot…" while a check is in flight, "The bot isn't in the
 * server yet" while it is not, "Couldn't reach Discord" when the
 * check itself fails, and a distinct line when the bot IS in but
 * the server has no text channels for it to read. The checkbox
 * defaults are the standing rule: a saved choice always wins;
 * otherwise a channel that looks like selling/trading starts
 * checked and pure chat starts unchecked.
 */
export function JoinChannels({
  guildId,
  initialChannels,
  optedInIds,
  decidedIds,
}: {
  guildId: string;
  initialChannels: JoinChannel[];
  optedInIds: string[];
  decidedIds: string[];
}) {
  const [channels, setChannels] = useState<JoinChannel[]>(initialChannels);
  const [status, setStatus] = useState<Status>(initialChannels.length > 0 ? "ready" : "checking");
  const optedIn = new Set(optedInIds);
  const decided = new Set(decidedIds);
  const checkingRef = useRef(false);
  const checksRef = useRef(0);

  const check = useCallback(async () => {
    if (checkingRef.current) return;
    checkingRef.current = true;
    checksRef.current += 1;
    try {
      const response = await fetch(`/api/servers/${guildId}/bot-status`, {
        headers: { accept: "application/json" },
      });
      const data = (await response.json()) as { ok?: boolean; botIn?: boolean; channels?: JoinChannel[] };
      if (!response.ok || !data.ok) {
        setStatus("error");
        return;
      }
      if (data.botIn) {
        setChannels((data.channels ?? []).map((channel) => ({ id: channel.id, name: channel.name })));
        setStatus("ready");
      } else {
        setStatus("not-added");
      }
    } catch {
      setStatus("error");
    } finally {
      checkingRef.current = false;
    }
  }, [guildId]);

  // While the bot is not confirmed in: poll on an interval, and
  // re-check whenever the tab regains focus or becomes visible —
  // that is the moment the user comes back from Discord. The
  // interval stops after ~5 minutes of checks; focus checks and
  // the manual button keep working after that, so a slow authorize
  // still resolves the moment the user returns. (No check runs
  // directly inside this effect — the interval and the focus /
  // visibility callbacks are what call check — so no cascading
  // render is triggered by the effect itself.)
  useEffect(() => {
    if (status === "ready") return;
    const onVisible = () => {
      if (!document.hidden) void check();
    };
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    const timer = window.setInterval(() => {
      if (checksRef.current >= MAX_AUTO_CHECKS) {
        window.clearInterval(timer);
        return;
      }
      void check();
    }, CHECK_INTERVAL_MS);
    return () => {
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
      window.clearInterval(timer);
    };
  }, [status, check]);

  return (
    <fieldset>
      <legend className={LABEL}>Channels Charsi reads — opt in the sell/trade channels</legend>
      {status === "ready" ? (
        channels.length === 0 ? (
          <p className="text-xs text-[#b3a694]">
            The bot is in the server, but it can&apos;t see any text channels to read. You can opt channels in later from the{" "}
            <a href={`/servers/${guildId}/settings`} className="text-[#ecd0ab] hover:underline">
              storefront settings
            </a>
            . A server that never opts a channel in is never read.
          </p>
        ) : (
          <>
            <p className="mb-2 text-xs text-[#b3a694]">
              Channels that look like selling or trading are checked by default — uncheck any channel you don&apos;t want read.
              Only checked channels are read. A channel with no opt-in is never read, however many posts it has.
            </p>
            <div className="flex flex-col gap-1.5">
              {channels.map((channel) => (
                <div key={channel.id} className="flex items-center gap-2 text-sm">
                  <label className="flex cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      name="channels"
                      value={channel.id}
                      defaultChecked={optedIn.has(channel.id) || (!decided.has(channel.id) && looksLikeTradingChannel(channel.name))}
                      className="accent-[#d4a574]"
                    />
                    #{channel.name}
                  </label>
                  <Tooltip label={`Channel ID ${channel.id}`}>Channel ID: {channel.id}</Tooltip>
                </div>
              ))}
            </div>
          </>
        )
      ) : (
        <>
          <p className="text-xs text-[#b3a694]" role="status">
            {status === "checking"
              ? "Checking for the bot…"
              : status === "error"
                ? "Couldn't reach Discord to check for the bot — try again below."
                : "The bot isn't in the server yet — authorize it above, then come back to this tab. This list appears on its own once the bot is in; no reload needed."}
          </p>
          {status === "not-added" ? (
            <p className="mt-1 text-xs text-[#b3a694]">
              You can also opt channels in later from the{" "}
              <a href={`/servers/${guildId}/settings`} className="text-[#ecd0ab] hover:underline">
                storefront settings
              </a>
              . A server that never opts a channel in is never read.
            </p>
          ) : null}
          <button
            type="button"
            onClick={() => void check()}
            disabled={status === "checking"}
            className="mt-2 rounded-lg border border-white/15 px-3 py-2 text-sm hover:bg-white/10 disabled:opacity-50"
          >
            {status === "checking" ? "Checking…" : "Check again"}
          </button>
        </>
      )}
    </fieldset>
  );
}
