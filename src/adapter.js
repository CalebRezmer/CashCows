// CashCows Zillow adapter — THE ONLY FILE THAT TOUCHES ZILLOW'S STRUCTURE.
// Zillow redesigns constantly; when CashCows breaks, patch here and only here.
// Strategy: deep-scan every embedded JSON blob for objects that look like a
// listing, instead of trusting fixed key paths. Fall back to visible DOM.
// Debug in the page console:  CashCows.debug()
window.CashCows = window.CashCows || {};

CashCows.adapter = (() => {
  const num = (v) => {
    if (v == null) return null;
    const n = Number(String(v).replace(/[^0-9.]/g, ""));
    return Number.isFinite(n) && n > 0 ? n : null;
  };

  // Recursively search parsed JSON for a listing-shaped object.
  function deepFind(obj, seen = new Set(), depth = 0) {
    if (!obj || typeof obj !== "object" || seen.has(obj) || depth > 12) return null;
    seen.add(obj);
    const hasPrice = num(obj.price ?? obj.listPrice ?? (obj.price && obj.price.value));
    const hasBeds = obj.bedrooms != null || obj.beds != null;
    if (hasPrice && hasBeds) return obj;
    for (const k of Object.keys(obj)) {
      const hit = deepFind(obj[k], seen, depth + 1);
      if (hit) return hit;
    }
    return null;
  }

  function scanEmbeddedJSON() {
    const scripts = document.querySelectorAll(
      'script[type="application/json"], script#__NEXT_DATA__, script[type="application/ld+json"]'
    );
    for (const s of scripts) {
      try {
        const parsed = JSON.parse(s.textContent);
        // Zillow has historically double-encoded some caches as JSON strings.
        const candidates = [parsed];
        if (typeof parsed === "object") {
          for (const v of Object.values(parsed)) {
            if (typeof v === "string" && v.startsWith("{")) {
              try { candidates.push(JSON.parse(v)); } catch {}
            }
          }
        }
        for (const c of candidates) {
          const hit = deepFind(c);
          if (hit) return hit;
        }
      } catch {}
    }
    return null;
  }

  function zipFromText(text) {
    const m = (text || "").match(/\b([A-Z]{2})\s+(\d{5})\b/);
    return m ? m[2] : null;
  }

  // ---- Detail page ----
  function getDetail() {
    const j = scanEmbeddedJSON() || {};
    const addr = j.address || {};
    const data = {
      price: num(j.price?.value ?? j.price ?? j.listPrice),
      beds: num(j.bedrooms ?? j.beds),
      zip: addr.zipcode || addr.postalCode || zipFromText(document.title) ||
           zipFromText(document.body.innerText.slice(0, 4000)),
      rentZestimate: num(j.rentZestimate ?? j.rentZestimateValue),
      taxesMonthly: null
    };
    // Annual tax history if present (best-effort).
    const tax = num(j.taxAnnualAmount ?? j.taxAssessedValue == null ? null : null);
    if (tax) data.taxesMonthly = tax / 12;

    // DOM fallbacks for anything the scan missed.
    if (!data.price) {
      const el = document.querySelector('[data-testid="price"], [data-test="property-price"], span[class*="Price"]');
      data.price = num(el?.textContent);
    }
    if (!data.beds) {
      const m = document.body.innerText.match(/(\d+)\s*bed/i);
      data.beds = m ? Number(m[1]) : null;
    }
    data.ok = !!(data.price && data.zip);
    return data;
  }

  // ---- Search results cards ----
  // Selectors here are historical Zillow patterns — VERIFY IN DEVTOOLS and
  // update; this is the expected first breakage point.
  const CARD_SELECTORS = [
    'article[data-test="property-card"]',
    'li[class*="ListItem"] article',
    'div[id^="zpid_"]'
  ];

  function getCards() {
    let cards = [];
    for (const sel of CARD_SELECTORS) {
      cards = document.querySelectorAll(sel);
      if (cards.length) break;
    }
    return Array.from(cards).map((el) => {
      const text = el.innerText || "";
      const priceEl = el.querySelector('[data-test="property-card-price"], span[class*="Price"]');
      const bedsMatch = text.match(/(\d+)\s*bd/i);
      return {
        el,
        price: num(priceEl?.textContent) ?? num((text.match(/\$[\d,]+/) || [])[0]),
        beds: bedsMatch ? Number(bedsMatch[1]) : null,
        zip: zipFromText(text)
      };
    }).filter((c) => c.price && c.zip);
  }

  function isDetailPage() { return /\/homedetails\//.test(location.pathname); }
  function isSearchPage() {
    return /\/(homes|for_sale|milwaukee|.*_rb)/i.test(location.pathname) && !isDetailPage();
  }

  CashCows.debug = () => {
    console.log("[CashCows] detail:", getDetail());
    console.log("[CashCows] cards:", getCards().length, getCards().slice(0, 3));
  };

  return { getDetail, getCards, isDetailPage, isSearchPage };
})();
