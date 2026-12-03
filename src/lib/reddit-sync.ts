/**
 * Sync-back for imported Reddit listings: when a card imported from
 * r/pkmntcgtrades sells on Charsi, the source post should be marked sold.
 *
 * PROTOTYPE, DRY-RUN ONLY. `syncBackReddit` never calls Reddit: live
 * sync-back needs the seller's own Reddit OAuth authorization (scopes
 * `flair` for the flair call and `submit` for the comment), and no real
 * accounts are connected in the prototype. What this module proves is the
 * round trip mechanics — the exact requests, in order, with the exact
 * fields — so wiring the token in later is a one-line change at
 * `executeSyncBack`, not a redesign.
 *
 * The two calls, both on the author's own post (fullname `t3_<id>`):
 *  1. POST https://oauth.reddit.com/api/selectflair — sets the post's link
 *     flair to the subreddit's "Sold" template. The template id is
 *     subreddit-specific; the author picks it in the flair selector when
 *     signed in, so the live flow fetches it first.
 *  2. POST https://oauth.reddit.com/api/comment — a comment on the post
 *     saying it sold on Charsi, so buyers reading the thread see it even
 *     if the flair template changes.
 */
export type SyncAction = {
  step: number;
  method: "POST";
  url: string;
  scope: string;
  form: Record<string, string>;
  why: string;
};

export type SyncPlan = {
  mode: "dry-run";
  post: { id: string; permalink: string };
  actions: SyncAction[];
  notes: string[];
};

export function planSyncBack(postId: string, permalink: string, listingId: string): SyncPlan {
  const fullname = `t3_${postId}`;
  return {
    mode: "dry-run",
    post: { id: postId, permalink },
    actions: [
      {
        step: 1,
        method: "POST",
        url: "https://oauth.reddit.com/api/selectflair",
        scope: "flair",
        form: { link: fullname, flair_template_id: "<sold template id for r/pkmntcgtrades>" },
        why: "Mark the source post Sold with the subreddit's Sold flair.",
      },
      {
        step: 2,
        method: "POST",
        url: "https://oauth.reddit.com/api/comment",
        scope: "submit",
        form: { thing_id: fullname, text: `Sold on Charsi (listing ${listingId}) — this copy is no longer available here.` },
        why: "Leave a comment on the thread so the sale is visible even if the flair template changes.",
      },
    ],
    notes: [
      "Dry run — nothing was posted to Reddit.",
      "Live sync-back needs the seller's Reddit OAuth with scopes flair and submit, and the subreddit's Sold flair template id.",
    ],
  };
}

/** The prototype executor: returns the plan and makes no network calls. */
export function syncBackReddit(postId: string, permalink: string, listingId: string): SyncPlan {
  return planSyncBack(postId, permalink, listingId);
}
