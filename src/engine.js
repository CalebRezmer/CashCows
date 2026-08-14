// CashCows engine — pure functions, no DOM. Keep it that way.
window.CashCows = window.CashCows || {};

CashCows.engine = (() => {
  const D = () => CashCows.DATA;

  function monthlyPI(price) {
    const f = D().finance;
    const loan = price * (1 - f.downPct);
    const r = f.rate / 12;
    const n = f.termMonths;
    return loan * r * Math.pow(1 + r, n) / (Math.pow(1 + r, n) - 1);
  }

  // rent = min(paymentStandard - utilityAllowance, market comp). ps is null
  // when there's no Section 8 data for this ZIP at all (not yet pulled,
  // outside HACM's area) — callers must check verdict === "NO DATA" rather
  // than assume ceiling/rent are numbers.
  function analyzeRent({ zip, br, marketRent }) {
    const ps = CashCows.paymentStandard(zip, br);
    if (!ps) {
      return { standard: null, source: null, utilityAllowance: null,
               ceiling: null, rent: null, marketRent, verdict: "NO DATA" };
    }
    const ua = D().utilityAllowance(br ?? 3);
    const ceiling = ps.amount - ua;
    const rent = Math.min(ceiling, marketRent ?? Infinity);

    let verdict;
    if (marketRent == null) verdict = "NO COMP";
    else if (ceiling - marketRent < -50) verdict = "VOUCHER TRAP";
    else if (ceiling - marketRent <= 150) verdict = "CONVERGED";
    else verdict = "MARKET-BOUND";

    return { standard: ps.amount, source: ps.source, utilityAllowance: ua,
             ceiling: Math.round(ceiling), rent: Math.round(rent), marketRent, verdict };
  }

  // Piecewise-linear RGB interpolation between stops, red at/below the
  // first stop, green at/above the last, so the color reads as a
  // continuous gradient rather than hard buckets. Shared by cashflowColor
  // (threshold $0) and cashOnCashColor (threshold 12%).
  function gradientColor(value, stops) {
    if (value <= stops[0].at) return rgbToHex(stops[0].rgb);
    if (value >= stops[stops.length - 1].at) return rgbToHex(stops[stops.length - 1].rgb);

    let lo = stops[0], hi = stops[stops.length - 1];
    for (let i = 0; i < stops.length - 1; i++) {
      if (value >= stops[i].at && value <= stops[i + 1].at) {
        lo = stops[i]; hi = stops[i + 1];
        break;
      }
    }
    const t = (value - lo.at) / (hi.at - lo.at);
    const rgb = lo.rgb.map((c, i) => Math.round(c + (hi.rgb[i] - c) * t));
    return rgbToHex(rgb);
  }

  function rgbToHex([r, g, b]) {
    return "#" + [r, g, b].map(c => c.toString(16).padStart(2, "0")).join("");
  }

  // Red at $0 and below, capping out green at $200+.
  const CF_STOPS = [
    { at: 0,   rgb: [196, 69, 60] },   // red   #C4453C
    { at: 100, rgb: [217, 168, 46] },  // yellow #D9A82E
    { at: 200, rgb: [46, 125, 70] }    // green #2E7D46
  ];
  const cashflowColor = (cf) => gradientColor(cf, CF_STOPS);

  // Green at/above the 12% threshold, fading to yellow as it drops toward
  // 0% and below.
  const COC_STOPS = [
    { at: 0,    rgb: [217, 168, 46] },  // yellow #D9A82E
    { at: 0.12, rgb: [46, 125, 70] }    // green  #2E7D46
  ];
  const cashOnCashColor = (coc) => gradientColor(coc, COC_STOPS);

  // County override (ZIP-prefix matched) beats state average beats the
  // flat default — each tier only kicks in when the one above it can't
  // resolve (unknown state, no county match, etc).
  function taxRateFor(zip, state) {
    const county = zip && D().countyTaxOverrides.find(c => c.zip3.includes(zip.slice(0, 3)));
    if (county) return county.rate;
    return (state && D().stateTaxRates[state]) ?? D().expenses.taxRateAnnual;
  }

  // Full monthly cash flow. actualTaxesMonthly is optional (detail page
  // only). zip/state feed the tax-rate fallback used when actual taxes
  // aren't known — see taxRateFor(). rentOverride lets the caller run the
  // numbers against a rent other than the auto-picked min(ceiling, market)
  // — e.g. the user believes they can get above the voucher limit with a
  // qualifying tenant. The verdict still describes the real ceiling-vs-market
  // relationship regardless of the override; only the dollar math (and the
  // "Rent used" figure) changes.
  function cashflow({ price, zip, br, marketRent, actualTaxesMonthly, state, rentOverride }) {
    const E = D().expenses;
    const r = analyzeRent({ zip, br, marketRent });
    if (r.verdict === "NO DATA") return { rent: r, noData: true };
    const rentUsed = rentOverride ?? r.rent;
    const pi = monthlyPI(price);
    const taxes = actualTaxesMonthly ?? (price * taxRateFor(zip, state)) / 12;
    const insurance = (price * E.insRateAnnual) / 12;
    const vacancyMaint = (E.vacancyPct + E.maintenancePct) * rentUsed;
    const management = E.managementPct * rentUsed;
    const totalCosts = pi + taxes + insurance + vacancyMaint + management;
    const cf = rentUsed - totalCosts;
    const downPayment = price * D().finance.downPct;
    // Closing costs are a standard rule-of-thumb addition to cash invested;
    // any repair/rehab budget is deliberately NOT included here — unlike
    // closing costs, it varies too much by actual property condition to
    // estimate without seeing the place.
    const cashInvested = downPayment + price * D().finance.closingCostPct;
    return {
      rent: { ...r, rent: rentUsed },
      lines: {
        pi: Math.round(pi),
        taxes: Math.round(taxes),
        insurance: Math.round(insurance),
        vacancyMaint: Math.round(vacancyMaint),
        management: Math.round(management)
      },
      cashflow: Math.round(cf / 5) * 5,   // round to $5 — honest precision
      cashOnCash: cashInvested > 0 ? (cf * 12) / cashInvested : null,
      estimated: actualTaxesMonthly == null
    };
  }

  return { monthlyPI, analyzeRent, cashflow, cashflowColor, cashOnCashColor };
})();
