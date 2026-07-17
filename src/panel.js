// CashCows panel — detail page card. Shadow DOM so Zillow CSS never bleeds in.
window.CashCows = window.CashCows || {};

CashCows.panel = (() => {
  const VERDICT_STYLE = {
    "CONVERGED":    { color: "#2E7D46", label: "Pencils on Section 8", cow: "🐄" },
    "MARKET-BOUND": { color: "#C08A1E", label: "Market caps the rent", cow: "🐄" },
    "VOUCHER TRAP": { color: "#2B6CB0", label: "Market beats voucher", cow: "🐄" },
    "NO COMP":      { color: "#6B7280", label: "No comp — verify",     cow: "🐄" }
  };

  const css = `
    :host { all: initial; }
    .card {
      font: 13px/1.45 -apple-system, "Segoe UI", Roboto, sans-serif;
      color: #1B2A1F; background: #fff; border: 1px solid #E3E8E1;
      border-radius: 12px; padding: 14px 16px; margin: 12px 0;
      box-shadow: 0 1px 4px rgba(27,42,31,.08); max-width: 420px;
    }
    .head { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }
    .cow { font-size: 22px; }
    .verdict { font-weight: 700; font-size: 14px; }
    .cf { margin-left: auto; font-weight: 800; font-size: 18px; }
    .row { display: flex; justify-content: space-between; padding: 2px 0; }
    .row.rent { border-top: 1px solid #EDF1EB; margin-top: 6px; padding-top: 6px; }
    .muted { color: #6B7280; }
    .src { margin-top: 8px; font-size: 11px; color: #6B7280; }
    .warn { margin-top: 6px; font-size: 12px; color: #7A5A12; background: #FBF4E4;
            border-radius: 6px; padding: 6px 8px; }
    .manual { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; margin-top: 8px; }
    .manual input { border: 1px solid #D6DDD2; border-radius: 6px; padding: 5px 7px; font: inherit; }
    .manual button { grid-column: span 2; background: #2E7D46; color: #fff; border: 0;
                     border-radius: 6px; padding: 7px; font: inherit; font-weight: 600; cursor: pointer; }
    .brand { font-weight: 800; letter-spacing: .02em; }
  `;

  const fmt = (n) => (n < 0 ? "−$" : "+$") + Math.abs(Math.round(n)).toLocaleString();
  const usd = (n) => "$" + Math.round(n).toLocaleString();

  function render(host, data) {
    const shadow = host.shadowRoot || host.attachShadow({ mode: "open" });
    if (!data.ok) {
      shadow.innerHTML = `<style>${css}</style>
        <div class="card">
          <div class="head"><span class="cow">🐄</span>
            <span class="brand">CashCows</span>
            <span class="muted" style="margin-left:auto">couldn't read this listing</span></div>
          <div class="muted">Enter the basics and I'll run the numbers anyway:</div>
          <div class="manual">
            <input id="p" placeholder="Price (e.g. 115000)" inputmode="numeric">
            <input id="z" placeholder="ZIP" inputmode="numeric" maxlength="5">
            <input id="b" placeholder="Beds" inputmode="numeric">
            <input id="r" placeholder="Rent Zestimate (opt.)" inputmode="numeric">
            <button id="go">Run the numbers</button>
          </div>
        </div>`;
      shadow.getElementById("go").onclick = () => {
        const g = (id) => Number(shadow.getElementById(id).value.replace(/\D/g, "")) || null;
        render(host, { ok: true, price: g("p"), zip: shadow.getElementById("z").value,
                       beds: g("b") ?? 3, rentZestimate: g("r"), taxesMonthly: null });
      };
      return;
    }

    const result = CashCows.engine.cashflow({
      price: data.price, zip: data.zip, br: data.beds ?? 3,
      marketRent: data.rentZestimate, actualTaxesMonthly: data.taxesMonthly
    });
    const v = VERDICT_STYLE[result.rent.verdict];
    const R = result.rent;

    shadow.innerHTML = `<style>${css}</style>
      <div class="card">
        <div class="head">
          <span class="cow">${v.cow}</span>
          <span class="verdict" style="color:${v.color}">${v.label}</span>
          <span class="cf" style="color:${result.cashflow >= 0 ? "#2E7D46" : "#C4453C"}">
            ${fmt(result.cashflow)}/mo</span>
        </div>
        <div class="row"><span>Voucher ceiling <span class="muted">(standard − utilities)</span></span>
          <span>${usd(R.ceiling)}</span></div>
        <div class="row"><span>Market comp <span class="muted">(Zestimate)</span></span>
          <span>${R.marketRent ? usd(R.marketRent) : "n/a"}</span></div>
        <div class="row rent"><span><b>Rent used</b></span><span><b>${usd(R.rent)}</b></span></div>
        <div class="row"><span class="muted">Mortgage (25% down, 7.25%)</span>
          <span class="muted">−${usd(result.lines.pi)}</span></div>
        <div class="row"><span class="muted">Taxes + insurance${result.estimated ? " (est.)" : ""}</span>
          <span class="muted">−${usd(result.lines.taxes + result.lines.insurance)}</span></div>
        <div class="row"><span class="muted">Vacancy · maint · CapEx · mgmt · §8</span>
          <span class="muted">−${usd(result.lines.operating)}</span></div>
        <div class="warn">${R.note}</div>
        <div class="src">${R.source} · Estimates only — verify comps, taxes, and condition before offering.</div>
      </div>`;
  }

  function inject() {
    if (document.getElementById("cashcows-host")) return;
    const host = document.createElement("div");
    host.id = "cashcows-host";
    // Try to sit near the price header; fall back to fixed position.
    const anchor = document.querySelector('[data-testid="price"], h1');
    if (anchor && anchor.parentElement) {
      anchor.parentElement.insertAdjacentElement("afterend", host);
    } else {
      Object.assign(host.style, { position: "fixed", top: "90px", right: "16px", zIndex: 99999 });
      document.body.appendChild(host);
    }
    render(host, CashCows.adapter.getDetail());
  }

  return { inject };
})();
