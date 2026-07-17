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

  // rent = min(paymentStandard - utilityAllowance, market comp)
  function analyzeRent({ zip, br, marketRent }) {
    const ps = CashCows.paymentStandard(zip, br);
    const ua = D().utilityAllowance(br ?? 3);
    const ceiling = ps.amount - ua;
    const rent = Math.min(ceiling, marketRent ?? Infinity);

    let verdict, note;
    if (marketRent == null) {
      verdict = "NO COMP";
      note = "No market estimate found — using voucher ceiling. Verify comps before trusting this.";
    } else if (ceiling - marketRent < -50) {
      verdict = "VOUCHER TRAP";
      note = `Market rent (~$${Math.round(marketRent)}) exceeds the voucher ceiling ($${Math.round(ceiling)}). Section 8 underperforms a market tenant here.`;
    } else if (ceiling - marketRent <= 150) {
      verdict = "CONVERGED";
      note = "Voucher ceiling ≈ market rent. Full coverage, thin headroom.";
    } else {
      verdict = "MARKET-BOUND";
      note = `Standard allows $${Math.round(ceiling)}, but market comps (~$${Math.round(marketRent)}) are the binding constraint. Verify comps before offering.`;
    }
    return { standard: ps.amount, source: ps.source, utilityAllowance: ua,
             ceiling: Math.round(ceiling), rent: Math.round(rent), marketRent, verdict, note };
  }

  // Full monthly cash flow. actualTaxesMonthly is optional (detail page only).
  function cashflow({ price, zip, br, marketRent, actualTaxesMonthly }) {
    const E = D().expenses;
    const r = analyzeRent({ zip, br, marketRent });
    const pi = monthlyPI(price);
    const taxes = actualTaxesMonthly ?? (price * E.taxRateAnnual) / 12;
    const insurance = (price * E.insRateAnnual) / 12;
    const pctCosts = (E.vacancyPct + E.maintenancePct + E.capexPct +
                      E.managementPct + E.section8Pct) * r.rent;
    const totalCosts = pi + taxes + insurance + pctCosts;
    const cf = r.rent - totalCosts;
    const downPayment = price * D().finance.downPct;
    return {
      rent: r,
      lines: {
        pi: Math.round(pi),
        taxes: Math.round(taxes),
        insurance: Math.round(insurance),
        operating: Math.round(pctCosts)
      },
      cashflow: Math.round(cf / 5) * 5,   // round to $5 — honest precision
      cashOnCash: downPayment > 0 ? (cf * 12) / downPayment : null,
      estimated: actualTaxesMonthly == null
    };
  }

  return { monthlyPI, analyzeRent, cashflow };
})();
