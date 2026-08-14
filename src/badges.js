// CashCows badges — search results cards. Estimate-tier math only (card data).
window.CashCows = window.CashCows || {};

CashCows.badges = (() => {
  const badgeColor = CashCows.engine.cashflowColor;

  // Find the actual price text node by its known value rather than guessing
  // a class name — we already trust card.price (parsed from Zillow's own
  // JSON), so search for the leaf element whose rendered text matches it
  // exactly. Skips hidden duplicates (e.g. aria-only labels) via a size
  // check. No match yet (not rendered/hydrated) — caller retries next cycle.
  function findPriceEl(cardEl, price) {
    const target = `$${price.toLocaleString()}`;
    const walker = document.createTreeWalker(cardEl, NodeFilter.SHOW_ELEMENT);
    let node;
    while ((node = walker.nextNode())) {
      if (node.children.length === 0 && node.textContent.trim() === target) {
        const r = node.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) return node;
      }
    }
    return null;
  }

  function apply() {
    for (const card of CashCows.adapter.getCards()) {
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
      b.innerHTML = `<span>🐄 ${cf < 0 ? "−" : "+"}$${Math.abs(cf).toLocaleString()}</span>` +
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
  }

  return { observe };
})();
