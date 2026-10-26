// CashCows payment-standard API client — cache-first, never blocks
// rendering. engine/panel/badges all call CashCows.paymentStandard()
// synchronously many times per render pass (once per visible card/pin),
// so this can't introduce an async wait into that path. Instead: return a
// cached result immediately if we have one, else return null and kick off
// a background fetch so it's ready NEXT time. Callers fall back to the
// local Milwaukee table (data.js) whenever this returns null — the
// extension works exactly as it did before this file existed until the
// API is configured (see apiConfig.js) and the cache warms up.
window.CashCows = window.CashCows || {};

CashCows.paymentStandardApi = (() => {
  const TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days, per spec
  const STALE_YEAR_RETRY_MS = 24 * 60 * 60 * 1000; // re-check a last-year entry at most daily

  // HUD fiscal years start Oct 1 and are named for the year they end in
  // (Oct 1, 2026 starts FY2027) — same rule as pipeline/pull-hud-data.ts.
  function currentFiscalYear(now = new Date()) {
    return now.getUTCMonth() >= 9 ? now.getUTCFullYear() + 1 : now.getUTCFullYear();
  }
  const STORAGE_KEY = "cashcows_payment_standards";

  const cache = new Map();     // "zip:beds" -> { amount, source, fiscalYear, fetchedAt }
  const inFlight = new Set();  // "zip:beds" currently being fetched — avoid duplicate requests
  let storageLoaded = false;

  const key = (zip, beds) => `${zip}:${beds}`;

  function configured() {
    const c = CashCows.API_CONFIG;
    return !!(c && c.supabaseUrl && c.supabaseAnonKey);
  }

  // Best-effort, fire-and-forget. Until this resolves, get() just has
  // nothing cached yet and callers fall back to local data, same as if
  // this file didn't exist.
  function loadFromStorage() {
    if (storageLoaded || !chrome?.storage?.local) return;
    storageLoaded = true;
    chrome.storage.local.get(STORAGE_KEY, (result) => {
      const stored = result?.[STORAGE_KEY] || {};
      const now = Date.now();
      for (const [k, v] of Object.entries(stored)) {
        if (v && now - v.fetchedAt < TTL_MS) cache.set(k, v);
      }
    });
  }

  function persist(k, entry) {
    if (!chrome?.storage?.local) return;
    chrome.storage.local.get(STORAGE_KEY, (result) => {
      const stored = result?.[STORAGE_KEY] || {};
      stored[k] = entry;
      chrome.storage.local.set({ [STORAGE_KEY]: stored });
    });
  }

  async function fetchFromApi(zip, beds) {
    const c = CashCows.API_CONFIG;
    const res = await fetch(`${c.supabaseUrl}/rest/v1/rpc/get_payment_standard`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: c.supabaseAnonKey,
        Authorization: `Bearer ${c.supabaseAnonKey}`
      },
      body: JSON.stringify({ p_zip: zip, p_beds: beds })
    });
    if (!res.ok) throw new Error(`payment-standard API ${res.status}`);
    const rows = await res.json();
    return Array.isArray(rows) && rows.length ? rows[0] : null;
  }

  // pull-hud-data.ts writes distinct source values depending on how
  // precise the underlying number actually is — a flat county-wide
  // baseline vs. real per-ZIP Small Area FMR data (which itself splits
  // into legally mandatory vs. advisory/optional for that metro, per
  // HUD's own smallarea_status flag). Surface that distinction rather
  // than collapsing everything non-PHA into one generic "estimate" label.
  function describeSource(row) {
    if (row.pha_name) return `${row.pha_name} (PHA-verified)`;
    const fy = row.fiscal_year ? ` · FY${row.fiscal_year}` : "";
    switch (row.source) {
      case "hud_safmr_mandatory": return `HUD Small Area FMR (mandated, per-ZIP)${fy}`;
      case "hud_safmr_advisory":  return `HUD Small Area FMR (advisory, per-ZIP)${fy}`;
      case "hud_fmr_county":      return `HUD Fair Market Rent (county-wide estimate)${fy}`;
      default:                    return `HUD Fair Market Rent (estimate)${fy}`;
    }
  }

  // Synchronous. Returns { amount, source, fiscalYear } if cached, else
  // null — never awaits the network.
  function get(zip, beds) {
    loadFromStorage();
    if (!configured()) return null;

    const k = key(zip, beds);
    const cached = cache.get(k);
    const now = Date.now();
    if (cached && now - cached.fetchedAt < TTL_MS) {
      // A cached entry from before HUD's Oct 1 rollover would otherwise
      // keep showing last year's number for up to the full 30-day TTL.
      // Keep serving it (never block rendering), but re-check in the
      // background — throttled, since the server may not have the new
      // year loaded yet either.
      const lastYear = cached.fiscalYear != null && cached.fiscalYear < currentFiscalYear();
      if (!lastYear || now - cached.fetchedAt < STALE_YEAR_RETRY_MS) return cached;
    }

    if (!inFlight.has(k)) {
      inFlight.add(k);
      fetchFromApi(zip, beds)
        .then((row) => {
          if (!row) return;
          const entry = {
            amount: row.payment_standard,
            source: describeSource(row),
            fiscalYear: row.fiscal_year,
            fetchedAt: Date.now()
          };
          cache.set(k, entry);
          persist(k, entry);
        })
        .catch((err) => console.warn("[CashCows] payment-standard API fetch failed:", err))
        .finally(() => inFlight.delete(k));
    }
    return cached && now - cached.fetchedAt < TTL_MS ? cached : null;
  }

  return { get };
})();
