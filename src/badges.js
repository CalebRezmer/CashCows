// CashCows badges — search results cards. Estimate-tier math only (card data).
window.CashCows = window.CashCows || {};

CashCows.badges = (() => {
  function badgeColor(cf) {
    if (cf >= 200) return "#2E7D46";
    if (cf >= 0)   return "#7BA05B";
    if (cf >= -150) return "#C08A1E";
    return "#C4453C";
  }

  function apply() {
    for (const card of CashCows.adapter.getCards()) {
      if (card.el.querySelector(".cashcows-badge")) continue;
      const result = CashCows.engine.cashflow({
        price: card.price, zip: card.zip, br: card.beds ?? 3, marketRent: null
      });
      const cf = result.cashflow;
      const b = document.createElement("div");
      b.className = "cashcows-badge";
      b.textContent = `🐄 ${cf < 0 ? "−" : "+"}$${Math.abs(cf).toLocaleString()} est.`;
      Object.assign(b.style, {
        position: "absolute", top: "8px", left: "8px", zIndex: 10,
        background: badgeColor(cf), color: "#fff",
        font: "700 12px/1 -apple-system, 'Segoe UI', Roboto, sans-serif",
        padding: "5px 8px", borderRadius: "999px",
        boxShadow: "0 1px 3px rgba(0,0,0,.25)", pointerEvents: "none"
      });
      if (getComputedStyle(card.el).position === "static") card.el.style.position = "relative";
      card.el.appendChild(b);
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
