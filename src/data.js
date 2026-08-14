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
    termMonths: 360,
    closingCostPct: 0.03  // rule-of-thumb % of price — doesn't include any repair/rehab budget, which varies too much by condition to guess
  },

  expenses: {
    taxRateAnnual: 0.02,      // fallback when neither actual taxes nor the listing's state are known
    insRateAnnual: 0.006,     // landlord policy estimate, % of value
    vacancyPct: 0.05,         // of rent
    maintenancePct: 0.10,
    managementPct: 0.10
  },

  // Average effective property tax rate by state (annual tax ÷ home
  // value) — approximate, from public state-level reporting (Tax
  // Foundation/WalletHub-style averages, ~2024). Real per-property rates
  // vary a lot within a state (local millage, assessment ratios), so this
  // is only used as a fallback when a listing's actual tax bill isn't on
  // the page yet — it exists to be closer than one flat nationwide number,
  // not to be precise. See engine.cashflow().
  stateTaxRates: {
    AL: 0.0037, AK: 0.0117, AZ: 0.0060, AR: 0.0061, CA: 0.0071,
    CO: 0.0049, CT: 0.0179, DE: 0.0053, DC: 0.0056, FL: 0.0080,
    GA: 0.0083, HI: 0.0027, ID: 0.0063, IL: 0.0205, IN: 0.0075,
    IA: 0.0150, KS: 0.0133, KY: 0.0080, LA: 0.0052, ME: 0.0109,
    MD: 0.0098, MA: 0.0114, MI: 0.0132, MN: 0.0105, MS: 0.0065,
    MO: 0.0088, MT: 0.0074, NE: 0.0161, NV: 0.0053, NH: 0.0193,
    NJ: 0.0223, NM: 0.0067, NY: 0.0140, NC: 0.0077, ND: 0.0098,
    OH: 0.0153, OK: 0.0085, OR: 0.0090, PA: 0.0149, RI: 0.0130,
    SC: 0.0053, SD: 0.0117, TN: 0.0056, TX: 0.0160, UT: 0.0055,
    VT: 0.0183, VA: 0.0075, WA: 0.0087, WV: 0.0055, WI: 0.0161,
    WY: 0.0055
  },

  // County-level tax-rate overrides, checked before the state average —
  // for the handful of metro counties (Section 8 investing concentrates
  // in rust-belt/midwest metros) where the state figure is a poor stand-in
  // for the local rate. Matched by 3-digit ZIP prefix since we don't have
  // a real ZIP-county crosswalk loaded (see pipeline/README) — imprecise
  // at county borders (Cook County's 600-608 range includes ~19 ZIPs
  // belonging to DuPage/Kane/Lake/Will counties instead), but still closer
  // than the state average for the large majority of listings in-county.
  // Rates are median effective-rate figures (SmartAsset/Ownwell-style,
  // ~2025); real per-property rates vary by township/municipality.
  countyTaxOverrides: [
    { name: "Cook County, IL",      zip3: ["600","601","602","603","604","605","606","607","608"], rate: 0.0214 },
    { name: "Milwaukee County, WI", zip3: ["531","532"], rate: 0.0210 }
  ]
};

// Milwaukee County ZIP prefixes — same match used for the Milwaukee County
// tax override, so the local HACM table only ever substitutes for listings
// actually in its service area.
const HACM_ZIP3 = ["531", "532"];

// Returns null when there's genuinely no data for this ZIP — callers must
// treat that as "no data available", not fall back further themselves.
// Silently substituting a different city's numbers (this used to fall back
// to the Milwaukee table for ANY uncovered ZIP nationwide — caught on a
// Gary, IN listing showing Milwaukee's payment standard as if it were
// real) is worse than admitting the gap.
CashCows.paymentStandard = function (zip, br) {
  const b = Math.max(0, Math.min(br ?? 3, 6));

  // API (national HUD SAFMR + PHA overrides) takes priority when
  // available — see paymentStandardApi.js. Cache-first and synchronous:
  // returns null on a cold cache rather than blocking, so this always
  // falls through until the API warms up (or isn't configured at all,
  // e.g. before apiConfig.js is filled in).
  const apiResult = CashCows.paymentStandardApi?.get(zip, b);
  if (apiResult) return { amount: apiResult.amount, source: apiResult.source };

  if (!zip || !HACM_ZIP3.includes(zip.slice(0, 3))) return null;

  // Local Milwaukee (HACM) fallback — only covers 0-4BR.
  const d = CashCows.DATA.hacm;
  const localBeds = Math.min(b, 4);
  const ex = d.exceptions[zip];
  if (ex && ex[localBeds] != null) return { amount: ex[localBeds], source: `${d.label} · ZIP ${zip}` };
  return { amount: d.base[localBeds], source: `${d.label} · base` };
};
