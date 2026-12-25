import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ConfirmAction, ConfirmActionButtons } from "./confirm-action";

// The shared destructive-action confirm (Dec 25, 2026 — Dan): nothing
// destructive fires on the first tap. The modal states exactly what will
// happen and needs an explicit confirm; dismissing it — an outside tap,
// Esc, the X, or the keep button — does nothing. The safe choice is the
// default focus and sits on top on mobile, never the destructive one.
//
// Base UI's Dialog renders nothing server-side — the popup only mounts
// client-side — so, like the sonner toast test, what can be asserted
// here is the exported button row (the safety-critical part: order,
// styling, focus, busy state) plus a source scan that the shell passes
// the title/body through to the dialog. The modal itself is verified
// live at 390px after deploy.
function buttonsHtml(busy = false): string {
  return renderToStaticMarkup(
    <ConfirmActionButtons
      confirmLabel="Move to drafts"
      cancelLabel="Keep listing"
      onConfirm={() => undefined}
      onDismiss={() => undefined}
      busy={busy}
    />,
  );
}

function shellHtml(open = true): string {
  return renderToStaticMarkup(
    <ConfirmAction
      open={open}
      onOpenChange={() => undefined}
      title="Cancel Umbreon · Holofoil?"
      body="This listing will be cancelled and moved back to your drafts."
      confirmLabel="Move to drafts"
      cancelLabel="Keep listing"
      onConfirm={() => undefined}
    />,
  );
}

describe("ConfirmActionButtons", () => {
  it("renders both buttons", () => {
    const out = buttonsHtml();
    assert.ok(out.includes("Move to drafts"), "confirm label renders");
    assert.ok(out.includes("Keep listing"), "cancel label renders");
  });

  it("the safe choice comes first in the markup — on top on mobile", () => {
    const out = buttonsHtml();
    const keep = out.indexOf("Keep listing");
    const confirm = out.indexOf("Move to drafts");
    assert.ok(keep > -1 && confirm > -1, "both buttons render");
    assert.ok(keep < confirm, "Keep listing precedes Move to drafts");
  });

  it("the confirm button carries the destructive styling", () => {
    const out = buttonsHtml();
    const match = out.match(/<button[^>]*>Move to drafts<\/button>/);
    assert.ok(match, "confirm button renders");
    assert.ok(match[0].includes("bg-destructive/10"), "destructive background");
    assert.ok(match[0].includes("text-destructive"), "destructive text");
  });

  it("the safe button takes focus, not the destructive one", () => {
    const out = buttonsHtml();
    const keep = out.match(/<button[^>]*>Keep listing<\/button>/);
    const confirm = out.match(/<button[^>]*>Move to drafts<\/button>/);
    assert.ok(keep, "keep button renders");
    assert.ok(keep[0].includes("autofocus"), "keep button is autofocused");
    assert.ok(confirm, "confirm button renders");
    assert.ok(!confirm[0].includes("autofocus"), "confirm button is not autofocused");
  });

  it("while busy the confirm reads Working… and both buttons disable", () => {
    const out = buttonsHtml(true);
    assert.ok(out.includes("Working…"), "busy label renders");
    assert.ok(!out.includes("Move to drafts"), "confirm label hidden while busy");
    const disabled = out.match(/<button[^>]*\sdisabled=""/g) ?? [];
    assert.equal(disabled.length, 2, "both buttons disabled while busy");
  });
});

describe("ConfirmAction shell", () => {
  it("renders nothing server-side — the Base UI dialog mounts client-side only", () => {
    assert.equal(shellHtml(true), "", "open modal renders nothing server-side");
    assert.equal(shellHtml(false), "", "closed modal renders nothing server-side");
  });

  it("passes the title, body, and open state through to the dialog", () => {
    const src = readFileSync(new URL("./confirm-action.tsx", import.meta.url), "utf8");
    assert.ok(src.includes("<Dialog open={open} onOpenChange={onOpenChange}>"), "dialog wired to open state");
    assert.ok(src.includes("<DialogTitle>{title}</DialogTitle>"), "title rendered in the dialog");
    assert.ok(src.includes("<DialogDescription>{body}</DialogDescription>"), "body rendered in the dialog");
    assert.ok(src.includes("<ConfirmActionButtons"), "button row rendered in the dialog");
  });
});
