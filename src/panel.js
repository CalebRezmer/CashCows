// CashCows panel — detail page card. Shadow DOM so Zillow CSS never bleeds in.
window.CashCows = window.CashCows || {};

CashCows.panel = (() => {
  const VERDICT_STYLE = {
    "CONVERGED":    { color: "#2E7D46", label: "Section 8 Covers Market Rent",     cow: CashCows.logoImg(26) },
    "MARKET-BOUND": { color: "#C08A1E", label: "Market Rent Below Section 8 Rent", cow: CashCows.logoImg(26) },
    "VOUCHER TRAP": { color: "#2B6CB0", label: "Market Rent Exceeds Section 8 Rent", cow: CashCows.logoImg(26) },
    "NO COMP":      { color: "#6B7280", label: "No Comp — Verify",                 cow: CashCows.logoImg(26) }
  };

  // Only one panel is ever live at a time (one detail page). Tracked here,
  // not as a render() default, so the tax-upgrade re-render in inject()
  // can preserve whatever the user picked instead of silently resetting
  // it back to "auto".
  let currentRentMode = "auto";

  const css = `
    :host { all: initial; }
    .card {
      font: 13px/1.45 -apple-system, "Segoe UI", Roboto, sans-serif;
      color: #1B2A1F; background: #fff; border: 1px solid #E3E8E1;
      border-radius: 12px; padding: 14px 16px; margin: 12px 0;
      box-shadow: 0 1px 4px rgba(27,42,31,.08); max-width: 420px;
    }
    .head { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; font-size: 15px; }
    .head .brand { font-weight: 700; color: #6B7280; }
    .row { display: flex; justify-content: space-between; padding: 2px 0; }
    .row.rent { border-top: 1px solid #EDF1EB; margin-top: 6px; padding-top: 6px; }
    .muted { color: #6B7280; }
    .section { font-size: 11px; font-weight: 800; text-transform: uppercase;
               letter-spacing: .05em; color: #1B2A1F; margin: 12px 0 4px; }
    .section:first-of-type { margin-top: 0; }
    .figures { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
    .figures .section { margin-top: 0; font-size: 15px; display: flex; align-items: center; gap: 4px; height: 24px; }
    .figures > div:last-child { text-align: right; }
    .figures > div:last-child .section { justify-content: flex-end; }
    .figureValue { font-size: 22px; font-weight: 800; }
    .src { margin-top: 8px; padding-top: 8px; border-top: 1px solid #EDF1EB; font-size: 11px; color: #6B7280; }
    .warn { margin-top: 6px; font-size: 12px; color: #6B7280; background: #F3F4F6;
            border-radius: 6px; padding: 6px 8px; }
    .warn .warnHead { font-weight: 700; margin-bottom: 2px; }
    .warnList { margin: 0; padding-left: 18px; }
    .warnList li { font-weight: 700; }
    .manual { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; margin-top: 8px; }
    .manual input { border: 1px solid #D6DDD2; border-radius: 6px; padding: 5px 7px; font: inherit; }
    .manual button { grid-column: span 2; background: #2E7D46; color: #fff; border: 0;
                     border-radius: 6px; padding: 7px; font: inherit; font-weight: 600; cursor: pointer; }
    .brand { font-weight: 800; letter-spacing: .02em; }
    .rentPick { margin: 0 6px 0 0; vertical-align: middle; }
    .rentPick:disabled { opacity: .4; }
  `;

  const fmt = (n) => (n < 0 ? "−$" : "+$") + Math.abs(Math.round(n)).toLocaleString();
  const usd = (n) => "$" + Math.round(n).toLocaleString();
  const pct = (n) => `${Math.round(n * 100)}%`;
  // toFixed doesn't clean up "negative zero" — a tiny negative cashflow
  // that rounds to 0.0% still displays as "-0.0%", confusingly paired next
  // to a plain "+$0/mo" (the dollar figure rounds to a clean integer 0
  // first, so it never hits this). Strip the sign in that one case.
  const pct1 = (n) => {
    const v = (n * 100).toFixed(1);
    return `${v === "-0.0" ? "0.0" : v}%`;
  };

  // rentMode: "auto" (default, min(ceiling, market)) | "ceiling" | "market"
  // — lets the user pick which rent figure actually drives the math,
  // rather than trusting the automatic pick. settling=true means "don't
  // commit to a definitive no-data message yet" — see the NO DATA branch
  // below and inject()'s retry window.
  function render(host, data, rentMode = "auto", settling = false) {
    const shadow = host.shadowRoot || host.attachShadow({ mode: "open" });
    if (!data.ok) {
      shadow.innerHTML = `<style>${css}</style>
        <div class="card">
          <div class="head">${CashCows.logoImg(26)}
            <span class="brand">CashCows</span>
            <span class="muted" style="margin-left:auto">Couldn't Read This Listing</span></div>
          <div class="muted">Enter The Basics And I'll Run The Numbers Anyway:</div>
          <div class="manual">
            <input id="p" placeholder="Price (e.g. 115000)" inputmode="numeric">
            <input id="z" placeholder="ZIP" inputmode="numeric" maxlength="5">
            <input id="b" placeholder="Beds" inputmode="numeric">
            <input id="r" placeholder="Rent Zestimate (Opt.)" inputmode="numeric">
            <button id="go">Run The Numbers</button>
          </div>
        </div>`;
      shadow.getElementById("go").onclick = () => {
        const g = (id) => Number(shadow.getElementById(id).value.replace(/\D/g, "")) || null;
        render(host, { ok: true, price: g("p"), zip: shadow.getElementById("z").value,
                       beds: g("b") ?? 3, rentZestimate: g("r"), taxesMonthly: null });
      };
      return;
    }

    const auto = CashCows.engine.analyzeRent({ zip: data.zip, br: data.beds ?? 3, marketRent: data.rentZestimate });

    // "No data" can mean two very different things: genuinely nothing for
    // this ZIP, or just a cold cache on a fresh page load — the
    // payment-standard lookup is synchronous and returns null immediately
    // while it's still fetching in the background (see
    // paymentStandardApi.js). Don't commit to the definitive message
    // until inject()'s retry window has actually given it a fair chance;
    // until then, say so's still settling instead of asserting an absence
    // that might just be a loading race.
    if (auto.verdict === "NO DATA" && settling) {
      shadow.innerHTML = `<style>${css}</style>
        <div class="card">
          <div class="head">${CashCows.logoImg(26)}
            <span class="brand">CashCows</span>
            <span class="muted" style="margin-left:auto">Calculating...</span></div>
        </div>`;
      return;
    }

    if (auto.verdict === "NO DATA") {
      shadow.innerHTML = `<style>${css}</style>
        <div class="card">
          <div class="head">${CashCows.logoImg(26)}
            <span class="brand">CashCows</span>
            <span class="muted" style="margin-left:auto">No Section 8 Data Yet</span></div>
          <div class="muted">ZIP ${data.zip || "unknown"} isn't covered by the HUD pipeline yet, and it's outside Milwaukee's local coverage — no payment standard data to show. Left intentionally blank rather than guessing.</div>
        </div>`;
      return;
    }

    // "auto" prefers a real rent mentioned in the listing's own description
    // (an actual lease, more trustworthy than either modeled figure) when
    // one was found; otherwise falls back to whichever of the two modeled
    // figures is actually lower (matching the engine's own default). Either
    // way the checkbox next to the resolved pick shows pre-checked without
    // the user having to touch anything.
    const effectiveMode = rentMode === "auto"
      ? (data.descriptionRent != null ? "description"
         : (auto.marketRent == null || auto.ceiling <= auto.marketRent ? "ceiling" : "market"))
      : rentMode;
    const rentOverride = effectiveMode === "description" ? data.descriptionRent
      : effectiveMode === "ceiling" ? auto.ceiling
      : auto.marketRent;

    const result = CashCows.engine.cashflow({
      price: data.price, zip: data.zip, state: data.state, br: data.beds ?? 3,
      marketRent: data.rentZestimate, actualTaxesMonthly: data.taxesMonthly, rentOverride
    });
    const v = VERDICT_STYLE[result.rent.verdict];
    const R = result.rent;

    let summaryBullet = v.label;
    let summaryBullet2 = null;
    if (R.verdict === "VOUCHER TRAP") {
      summaryBullet = `${v.label} by ${usd(Math.abs(R.marketRent - R.ceiling))}`;
    } else if (R.verdict === "MARKET-BOUND") {
      summaryBullet = `${v.label} by ${usd(Math.abs(R.ceiling - R.marketRent))}`;
    } else if (R.verdict === "CONVERGED") {
      const diff = R.ceiling - R.marketRent;
      summaryBullet = diff >= 0
        ? `Section 8 Rent Exceeds Market Rent by ${usd(diff)}`
        : `Market Rent Exceeds Section 8 Rent by ${usd(-diff)}`;
    } else if (R.verdict === "NO COMP") {
      summaryBullet = "Market Rent Not Found";
    }
    if (effectiveMode === "description") {
      summaryBullet2 = "Using Rent Mentioned In The Listing Description";
    } else if (R.verdict === "NO COMP") {
      summaryBullet2 = "Using Section 8 Rent";
    } else if (R.verdict === "VOUCHER TRAP" || R.verdict === "CONVERGED" || R.verdict === "MARKET-BOUND") {
      const lowerLabel = R.rent === R.ceiling ? "Section 8 Rent" : "Market Rent";
      summaryBullet2 = `Using ${lowerLabel} (Lower) as the Conservative Estimate`;
    }

    shadow.innerHTML = `<style>${css}</style>
      <div class="card">
        <div class="figures">
          <div>
            <div class="section">${v.cow} Cashflow</div>
            <div class="figureValue" style="color:${result.cashflow >= 0 ? "#2E7D46" : "#C4453C"}">${fmt(result.cashflow)}/mo</div>
          </div>
          <div>
            <div class="section">Cash-On-Cash Return</div>
            <div class="figureValue" style="color:${result.cashOnCash != null ? CashCows.engine.cashOnCashColor(result.cashOnCash) : "#1B2A1F"}">${result.cashOnCash != null ? pct1(result.cashOnCash) : "n/a"}</div>
          </div>
        </div>
        <div class="warn"><div class="warnHead" style="color:${v.color}">Summary:</div>
          <ul class="warnList">
            <li style="color:${v.color}">${summaryBullet}</li>
            ${summaryBullet2 ? `<li style="color:${v.color}">${summaryBullet2}</li>` : ""}
          </ul>
        </div>

        <div class="section">Rent Comp</div>
        <div class="row"><span>SAFMR <span class="muted">(Payment Standard)</span></span>
          <span>${usd(R.standard)}</span></div>
        ${data.descriptionRent != null ? `
        <div class="row"><span>
            <input type="radio" class="rentPick" name="rentPick" data-mode="description"${effectiveMode === "description" ? " checked" : ""}>
            Current Rent <span class="muted">(From Description)</span></span>
          <span>${usd(data.descriptionRent)}</span></div>` : ""}
        <div class="row"><span>
            <input type="radio" class="rentPick" name="rentPick" data-mode="ceiling"${effectiveMode === "ceiling" ? " checked" : ""}>
            Section 8 Rent <span class="muted">(Estimated)</span></span>
          <span>${usd(R.ceiling)}</span></div>
        <div class="row"><span>
            <input type="radio" class="rentPick" name="rentPick" data-mode="market"${auto.marketRent == null ? " disabled" : ""}${effectiveMode === "market" ? " checked" : ""}>
            Market Rent <span class="muted">(Zestimate)</span></span>
          <span>${R.marketRent ? usd(R.marketRent) : "n/a"}</span></div>
        <div class="row rent"><span>Rent Used <span class="muted">(${effectiveMode === "description" ? "Actual, From Description" : "Worst-Case by Default"})</span></span><span>${usd(R.rent)}</span></div>

        <div class="section">Expenses</div>
        <div class="row"><span>Mortgage <span class="muted">(25% Down, 7.25%)</span></span>
          <span>−${usd(result.lines.pi)}</span></div>
        <div class="row"><span>Taxes <span class="muted">(${result.estimated ? "Est." : "Historical"})</span></span>
          <span>−${usd(result.lines.taxes)}</span></div>
        <div class="row"><span>Insurance</span>
          <span>−${usd(result.lines.insurance)}</span></div>
        <div class="row"><span>Vacancy · Maintenance <span class="muted">(${pct(CashCows.DATA.expenses.vacancyPct + CashCows.DATA.expenses.maintenancePct)})</span></span>
          <span>−${usd(result.lines.vacancyMaint)}</span></div>
        <div class="row"><span>Property Management <span class="muted">(${pct(CashCows.DATA.expenses.managementPct)})</span></span>
          <span>−${usd(result.lines.management)}</span></div>
        <div class="src">${R.source} · Estimates only — not financial advice. Cash-on-cash excludes any repair/rehab budget, which varies by condition — verify comps, taxes, and condition before offering.</div>
      </div>`;

    shadow.querySelectorAll(".rentPick").forEach((cb) => {
      cb.onchange = () => {
        currentRentMode = cb.dataset.mode;
        render(host, data, currentRentMode);
      };
    });
  }

  function inject() {
    if (document.getElementById("cashcows-host")) return;
    currentRentMode = "auto"; // fresh listing — don't carry over the last one's selection
    const host = document.createElement("div");
    host.id = "cashcows-host";
    // Address is an <h1> and renders after price in the DOM (verified
    // against a saved detail page) — anchor there specifically so the card
    // lands below both instead of wedging itself between them. Fall back
    // to price, then to fixed position if neither is found.
    function placeHost() {
      const anchor = document.querySelector("h1") || document.querySelector('[data-testid="price"]');
      if (anchor && anchor.parentElement) {
        Object.assign(host.style, { position: "", top: "", right: "", zIndex: "" });
        anchor.parentElement.insertAdjacentElement("afterend", host);
        return true;
      }
      return false;
    }
    // getDetail() can resolve via its embedded-JSON fallback (see below)
    // well before React has actually painted the h1/price nodes — seen on
    // a cold Zillow load (first listing opened in a fresh tab), where the
    // fixed fallback below used to stick permanently. Keep retrying
    // placement alongside the data retry window rather than committing to
    // the fixed position for the life of the card.
    let placed = placeHost();
    if (!placed) {
      Object.assign(host.style, { position: "fixed", top: "90px", right: "16px", zIndex: 99999 });
      document.body.appendChild(host);
    }
    const data = CashCows.adapter.getDetail();
    render(host, data, currentRentMode, true);

    // Detail-page hydration can still be catching up at this fixed
    // post-navigation delay — originally only known to affect the tax
    // widget (below the fold, verified: real data exists once it fully
    // renders, just not always yet). Verified live it can ALSO affect the
    // core price/zip/beds extraction itself under some navigation paths
    // (e.g. refreshing while arriving from a Zillow "drawn boundary"
    // search): the DOM-first read comes back empty, falls through to the
    // embedded-JSON scan, and grabs a DIFFERENT listing's price than the
    // one actually on screen (real example: showed $132,500 for a listing
    // actually priced at $145,000). So this now re-reads and re-renders on
    // ANY DOM change for the first 10s, debounced, converging to whatever
    // the final settled state is — not just watching for tax specifically.
    // Also polled on a plain interval, not just MutationObserver: a cold
    // paymentStandardApi cache resolves via a background fetch with no
    // associated DOM change, so the observer alone would never see it.
    // settling stays true throughout so "NO DATA" renders as "Calculating..."
    // rather than the definitive message while still inside the window.
    if (data.ok || !placed) {
      let debounceTimer = null;
      const observer = new MutationObserver(() => {
        if (!placed) placed = placeHost();
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
          render(host, CashCows.adapter.getDetail(), currentRentMode, true);
        }, 400);
      });
      observer.observe(document.body, { childList: true, subtree: true });
      const pollTimer = setInterval(() => {
        if (!placed) placed = placeHost();
        render(host, CashCows.adapter.getDetail(), currentRentMode, true);
      }, 1000);
      setTimeout(() => {
        observer.disconnect();
        clearTimeout(debounceTimer);
        clearInterval(pollTimer);
        if (!placed) placeHost();
        // Commit to the final state now that we've given lookups a fair
        // chance — real data if it resolved, the definitive no-data
        // message otherwise.
        render(host, CashCows.adapter.getDetail(), currentRentMode, false);
      }, 10000);
    }
  }

  return { inject };
})();
