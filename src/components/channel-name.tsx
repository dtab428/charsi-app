"use client";

import { channelKindLabel } from "@/lib/channel-kind";
import { Tooltip } from "./tooltip";

/**
 * A Discord channel, shown by NAME only (Dec 25, Dan — "#testtt",
 * never a raw id). The channel id — and what the channel is read
 * for — lives in a tooltip on the name: tap to open on mobile, hover
 * on desktop, never visible text cluttering the card.
 *
 * `name` falls back to the id when Discord could not be reached, so
 * the row never hides what Charsi reads; the tooltip then carries
 * the same id, which is all there is to show.
 */
export function ChannelName({ name, channelId, kind }: { name: string; channelId: string; kind?: string | null }) {
  const kindLine = channelKindLabel(kind);
  return (
    <Tooltip label={`Discord channel ${name}`} trigger={<span>#{name}</span>}>
      Channel ID: {channelId}
      {kindLine ? (
        <>
          <br />
          {kindLine}
        </>
      ) : null}
    </Tooltip>
  );
}
