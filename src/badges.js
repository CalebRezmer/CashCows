// CashCows badges — search results cards. Estimate-tier math only (card data).
window.CashCows = window.CashCows || {};

CashCows.badges = (() => {
  const badgeColor = CashCows.engine.cashflowColor;

  // Find the actual price text node by its known value rather than guessing
  // a class name — we already trust card.price (parsed from Zillow's own
  // JSON), so search for the leaf element whose rendered text matches it
  // exactly. Skips hidden duplicates (e.g. aria-only labels) via a size
  // check. No match yet (not rendered/hydrated) — caller retries next cycle.
  // Off-market/auction/estimated listings render as "Est. $325,000" or even
  // abbreviated "Est. $139.2K" instead of "$325,000" — strip a leading
  // "Est." for the common case, and fall back to a tolerant numeric
  // comparison (parsing whatever's actually on screen, K/M suffix and all)
  // for the abbreviated case, since an abbreviated value can't ever
  // string-match a precise dollar figure. Small slack on the numeric
  // compare absorbs abbreviation rounding without risking a false match on
  // an unrelated nearby figure (sqft, days-on-Zillow, etc).
  function findPriceEl(cardEl, price) {
    const target = `$${price.toLocaleString()}`;
    const tolerance = Math.max(50, price * 0.001);
    const walker = document.createTreeWalker(cardEl, NodeFilter.SHOW_ELEMENT);
    let node;
    while ((node = walker.nextNode())) {
      if (node.children.length === 0) {
        const text = node.textContent.trim();
        const bare = text.replace(/^est\.?\s*/i, "");
        const isMatch = bare === target ||
          (/^est\.?\s/i.test(text) && Math.abs((CashCows.adapter.parsePriceText(bare) ?? -Infinity) - price) <= tolerance);
        if (isMatch) {
          const r = node.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) return node;
        }
      }
    }
    return null;
  }

  // Clicking a map pin pops up its own small preview card floating over the
  // map itself — matches the same card selectors adapter.js uses for the
  // real results list (Zillow reuses card markup there), but it's a
  // transient element that mounts/unmounts fast and isn't where the user
  // expects a badge. The real list cards live in the sidebar, never nested
  // inside the map viewport, so skip anything the map viewport contains.
  function isMapPopupCard(cardEl) {
    const mapEl = CashCows.adapter.getMapViewportEl();
    return !!(mapEl && mapEl.contains(cardEl));
  }

  function apply() {
    for (const card of CashCows.adapter.getCards()) {
      if (isMapPopupCard(card.el)) continue;
      if (card.el.querySelector(".cashcows-badge")) continue;
      const priceEl = findPriceEl(card.el, card.price);
      if (!priceEl) continue;

      const result = CashCows.engine.cashflow({
        price: card.price, zip: card.zip, state: card.state, br: card.beds ?? 3, marketRent: null
      });
      // No Section 8 data for this ZIP at all — no badge is more honest
      // than a wrong one (was silently showing Milwaukee's numbers here).
      if (result.noData) continue;
      const cf = result.cashflow;
      const b = document.createElement("span");
      b.className = "cashcows-badge";
      // Two explicit elements + flex `gap`, not a whitespace text node —
      // flex containers can collapse whitespace-only text between flex
      // items to zero width, which is why "$205" and "est." ran together.
      b.innerHTML = `<span style="display:inline-flex;align-items:center;gap:4px;">${CashCows.logoImg(18)}${cf < 0 ? "−" : "+"}$${Math.abs(cf).toLocaleString()}</span>` +
        `<span style="opacity:.7;border-bottom:1px dotted rgba(255,255,255,.8);" ` +
        `title="Quick estimate using a state-average tax rate — open the listing for a refined number using its actual tax bill.">est.</span>`;
      Object.assign(b.style, {
        display: "inline-flex", alignItems: "center", gap: "5px", marginLeft: "8px", verticalAlign: "middle",
        background: badgeColor(cf), color: "#fff",
        font: "700 14px/1 -apple-system, 'Segoe UI', Roboto, sans-serif",
        padding: "6px 11px", borderRadius: "999px",
        boxShadow: "0 1px 2px rgba(0,0,0,.2)"
      });
      priceEl.insertAdjacentElement("afterend", b);
    }
  }

  let timer = null;
  function observe() {
    apply();
    const obs = new MutationObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(apply, 400);   // debounce: Zillow re-renders constantly
    });
    obs.observe(document.body, { childList: true, subtree: true });
    // Mutation-only retry left cards permanently unbadged if findPriceEl
    // missed on the one cycle it ran (e.g. a card's price briefly at zero
    // size mid-transition/image-load) and nothing else happened to mutate
    // the page afterward — confirmed live: only resolved when opening
    // DevTools resized the viewport and forced Zillow to reflow. apply()
    // is already a cheap no-op for anything already badged, so a plain
    // poll alongside the observer costs nothing and guarantees a retry.
    setInterval(apply, 1500);
  }

  return { observe };
})();
