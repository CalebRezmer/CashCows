// CashCows data module
// HACM 2026 payment standards, effective 2026-01-01 (City of Milwaukee).
// PARTIAL exception table — encode the full PDF before shipping publicly.
// ZIPs not listed fall back to the base standard.
window.CashCows = window.CashCows || {};

CashCows.DATA = {
  hacm: {
    effective: "2026-01-01",
    label: "HACM 2026 payment standard",
    base: { 0: 1129, 1: 1230, 2: 1471, 3: 1812, 4: 1962 },
    exceptions: {
      "53202": { 2: 2211, 3: 2728 },
      "53203": { 2: 2211, 3: 2728 },
      "53217": { 2: 2013, 3: 2475 },
      "53211": { 2: 1804, 3: 2222 },
      "53207": { 2: 1496, 3: 1837 },
      "53154": { 2: 1947, 3: 2398 }
    }
  },

  // Placeholder until HACM's utility allowance schedule is encoded.
  utilityAllowance: (br) => 120 + 40 * Math.min(br, 5),

  finance: {
    rate: 0.0725,        // investor 30yr, mid-2026 — update quarterly
    downPct: 0.25,
    termMonths: 360
  },

  expenses: {
    taxRateAnnual: 0.02,      // WI fallback when actual taxes unavailable
    insRateAnnual: 0.006,     // landlord policy estimate, % of value
    vacancyPct: 0.05,         // of rent
    maintenancePct: 0.10,
    capexPct: 0.10,
    managementPct: 0.08,
    section8Pct: 0.02         // inspection/repair allowance
  }
};

CashCows.paymentStandard = function (zip, br) {
  const d = CashCows.DATA.hacm;
  const b = Math.max(0, Math.min(br ?? 3, 4));
  const ex = d.exceptions[zip];
  if (ex && ex[b] != null) return { amount: ex[b], source: `${d.label} · ZIP ${zip}` };
  return { amount: d.base[b], source: `${d.label} · base` };
};
