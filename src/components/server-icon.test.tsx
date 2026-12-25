import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ServerIcon } from "./server-icon";

// Storefront avatar: icon image when one resolves, else a letter tile —
// never a bare name.
test("renders the icon image when one resolves", () => {
  const rendered = renderToStaticMarkup(<ServerIcon name="dan's server 2" iconUrl="https://cdn.discordapp.com/icons/1/abc.png?size=128" className="h-10 w-10 rounded-xl text-xl" />);
  assert.match(rendered, /<img[^>]*src="https:\/\/cdn\.discordapp\.com\/icons\/1\/abc\.png\?size=128"/);
  assert.match(rendered, /dan&#x27;s server 2 server icon/);
});

test("renders a letter tile when no icon resolves", () => {
  const rendered = renderToStaticMarkup(<ServerIcon name="dan's server 2" iconUrl={null} className="h-10 w-10 rounded-xl text-xl" />);
  assert.doesNotMatch(rendered, /<img/);
  assert.match(rendered, />D</);
});
