/**
 * Charsi Buy button embed (slice 16, spec §16.3).
 *
 * Two lines on any page — no key, no sign-in, no build step:
 *
 *   <script src="https://charsi-app.vercel.app/buy.js" async></script>
 *   <div data-charsi-buy data-listing="LISTING_ID"></div>
 *
 * (A <button data-charsi-buy data-listing="…"> works too — the script
 * replaces the element's contents and wires the click.)
 *
 * The script fetches the listing's public summary from
 * /api/public/listings/:id and renders a button for it. Clicking the
 * button opens the Charsi listing page, where the buyer signs in with
 * Discord and pays through Charsi's existing checkout — the embed
 * never handles money, cards, or secrets itself, and it carries no
 * API key (unlike Cosmo's publishable-key embed, there is nothing to
 * leak: the summary endpoint is public by design).
 *
 * UI direction (spec §31): the button follows the eBay / TCGplayer
 * pattern — price prominent, one clear call to action, seller named —
 * with Double Holo's buyer-protection emphasis reduced to one honest
 * trust line ("Secure checkout via Charsi"). States are honest: a
 * sold listing renders "Sold", not a dead Buy button.
 */
(function () {
  "use strict";

  var SCRIPT_URL = (function () {
    var scripts = document.getElementsByTagName("script");
    for (var i = scripts.length - 1; i >= 0; i--) {
      var src = scripts[i].getAttribute("src") || "";
      if (src.indexOf("buy.js") !== -1) return src;
    }
    return "";
  })();

  function origin() {
    if (!SCRIPT_URL) return "";
    var a = document.createElement("a");
    a.href = SCRIPT_URL;
    return a.protocol + "//" + a.host;
  }

  function formatPrice(cents, currency) {
    try {
      return new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: (currency || "USD").toUpperCase(),
      }).format(cents / 100);
    } catch (e) {
      return "$" + (cents / 100).toFixed(2);
    }
  }

  function styleButton(el, disabled) {
    el.style.display = "inline-block";
    el.style.width = "100%";
    el.style.boxSizing = "border-box";
    el.style.padding = "12px 16px";
    el.style.border = "none";
    el.style.borderRadius = "10px";
    el.style.background = disabled ? "#6b7280" : "#111827";
    el.style.color = "#ffffff";
    el.style.font = "600 15px/1.3 -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
    el.style.textAlign = "center";
    el.style.cursor = disabled ? "default" : "pointer";
    el.style.textDecoration = "none";
  }

  function renderCard(host, listing, base) {
    host.innerHTML = "";
    host.style.fontFamily = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
    host.style.maxWidth = "320px";

    var title = document.createElement("div");
    title.textContent = listing.title;
    title.style.font = "600 15px/1.35 -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
    title.style.color = "#111827";
    title.style.marginBottom = "2px";
    host.appendChild(title);

    var meta = document.createElement("div");
    var parts = [];
    if (listing.grade && listing.company) parts.push(listing.company + " " + listing.grade);
    else if (listing.wear) parts.push(listing.wear);
    parts.push("Sold by " + listing.sellerName);
    meta.textContent = parts.join(" · ");
    meta.style.font = "400 13px/1.4 -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
    meta.style.color = "#6b7280";
    meta.style.marginBottom = "8px";
    host.appendChild(meta);

    var price = document.createElement("div");
    price.textContent = formatPrice(listing.priceCents, listing.currency);
    price.style.font = "700 22px/1.2 -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
    price.style.color = "#111827";
    price.style.marginBottom = "10px";
    host.appendChild(price);

    var isBuyable = listing.status === "active" || listing.status === "reserved";
    var button = document.createElement("a");
    button.href = base + listing.buyUrl;
    button.target = "_blank";
    button.rel = "noopener";
    var label = host.getAttribute("data-label");
    button.textContent = isBuyable ? label || "Buy on Charsi" : listing.status === "sold" ? "Sold" : "View on Charsi";
    styleButton(button, !isBuyable);
    host.appendChild(button);

    var trust = document.createElement("div");
    trust.textContent = isBuyable ? "Secure checkout via Charsi" : "Sold on Charsi";
    trust.style.font = "400 12px/1.4 -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
    trust.style.color = "#6b7280";
    trust.style.textAlign = "center";
    trust.style.marginTop = "8px";
    host.appendChild(trust);
  }

  function renderFallback(host, listingId, base) {
    // The summary fetch failed (offline, listing gone, Charsi down):
    // still render a working button to the listing page — the id is
    // known, so the buyer is never stranded on a blank box.
    host.innerHTML = "";
    var button = document.createElement("a");
    button.href = base + "/listings/" + encodeURIComponent(listingId);
    button.target = "_blank";
    button.rel = "noopener";
    button.textContent = host.getAttribute("data-label") || "View on Charsi";
    styleButton(button, false);
    host.appendChild(button);
  }

  function mount(host) {
    var listingId = host.getAttribute("data-listing");
    if (!listingId) return;
    var base = origin();
    if (!base) {
      renderFallback(host, listingId, "https://charsi-app.vercel.app");
      return;
    }
    fetch(base + "/api/public/listings/" + encodeURIComponent(listingId), { credentials: "omit" })
      .then(function (res) {
        if (!res.ok) throw new Error("not found");
        return res.json();
      })
      .then(function (json) {
        if (!json || !json.listing) throw new Error("no listing");
        renderCard(host, json.listing, base);
      })
      .catch(function () {
        renderFallback(host, listingId, base);
      });
  }

  function init() {
    var hosts = document.querySelectorAll("[data-charsi-buy]");
    for (var i = 0; i < hosts.length; i++) mount(hosts[i]);
    // Cosmo-style: the script tag itself can carry the listing.
    var scripts = document.querySelectorAll('script[data-charsi-buy][data-listing]');
    for (var j = 0; j < scripts.length; j++) {
      var placeholder = document.createElement("div");
      placeholder.setAttribute("data-charsi-buy", "");
      placeholder.setAttribute("data-listing", scripts[j].getAttribute("data-listing") || "");
      var label = scripts[j].getAttribute("data-label");
      if (label) placeholder.setAttribute("data-label", label);
      scripts[j].parentNode.insertBefore(placeholder, scripts[j].nextSibling);
      mount(placeholder);
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
