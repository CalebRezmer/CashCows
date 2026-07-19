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
  // Zillow's detail page is reached by client-side SPA navigation from
  // search results, without a full reload. __NEXT_DATA__ is only populated
  // at first server render, so on a navigated-to listing it stays frozen on
  // the *previous* page's JSON (verified against a saved page: the script
  // held searchPageState with 41 unrelated comps, not the subject listing).
  // deepFind then silently returns some other listing's price/beds/rent —
  // wrong, not null, so it never trips the "missing data" fallback. The
  // rendered DOM always matches what's on screen, so read that first and
  // only use the JSON scan to fill in whatever the DOM doesn't have.
  function getBedsFromFacts() {
    for (const c of document.querySelectorAll('[data-testid="bed-bath-sqft-fact-container"]')) {
      const m = c.textContent.match(/(\d+)\s*beds?/i);
      if (m) return Number(m[1]);
    }
    return null;
  }

  function getTaxesMonthly() {
    const cell = document.querySelector('[data-testid="tax-money-cell"]');
    const m = cell && cell.textContent.match(/\$[\d,]+/);
    return m ? num(m[0]) / 12 : null;
  }

  function getDetail() {
    const priceEl = document.querySelector('[data-testid="price"], [data-test="property-price"], span[class*="Price"]');
    const rentEl = document.querySelector('[data-testid="rent-zestimate"]');
    const bodyBedsMatch = document.body.innerText.match(/(\d+)\s*bed/i);

    const data = {
      price: num(priceEl?.textContent),
      beds: getBedsFromFacts() ?? (bodyBedsMatch ? Number(bodyBedsMatch[1]) : null),
      zip: zipFromText(document.title) || zipFromText(document.body.innerText.slice(0, 4000)),
      rentZestimate: num(rentEl?.textContent),
      taxesMonthly: getTaxesMonthly()
    };

    if (!data.price || data.beds == null || !data.zip || data.rentZestimate == null) {
      const j = scanEmbeddedJSON();
      if (j) {
        const addr = j.address || {};
        data.price = data.price || num(j.price?.value ?? j.price ?? j.listPrice);
        data.beds = data.beds ?? num(j.bedrooms ?? j.beds);
        data.zip = data.zip || addr.zipcode || addr.postalCode || null;
        data.rentZestimate = data.rentZestimate ?? num(j.rentZestimate ?? j.rentZestimateValue);
      }
    }

    data.ok = !!(data.price && data.zip);
    return data;
  }

  // ---- Search results cards ----
  // Cards carry a data-hdp-srp-context attribute: URL-encoded JSON with the
  // full homeInfo (price, bedrooms, zipcode, rentZestimate, ...) for that
  // listing, verified against a saved search page. Far more robust than
  // parsing rendered card text. Fall back to DOM text if it's ever missing.
  const CARD_SELECTORS = [
    'article[data-testid="property-card"]',
    'li[class*="ListItem"] article',
    'div[id^="zpid_"]'
  ];

  function cardFromContext(el) {
    const raw = el.getAttribute("data-hdp-srp-context");
    if (!raw) return null;
    try {
      const hi = JSON.parse(decodeURIComponent(raw)).homeInfo || {};
      const price = num(hi.price);
      const zip = hi.zipcode || null;
      if (!price || !zip) return null;
      return {
        el, price, zip,
        beds: hi.bedrooms != null ? Number(hi.bedrooms) : null,
        rentZestimate: num(hi.rentZestimate)
      };
    } catch {
      return null;
    }
  }

  function cardFromText(el) {
    const text = el.innerText || "";
    const priceEl = el.querySelector('[data-testid="property-card-price"], [data-test="property-card-price"], span[class*="Price"]');
    const bedsMatch = text.match(/(\d+)\s*bd/i);
    const price = num(priceEl?.textContent) ?? num((text.match(/\$[\d,]+/) || [])[0]);
    const zip = zipFromText(text);
    if (!price || !zip) return null;
    return { el, price, zip, beds: bedsMatch ? Number(bedsMatch[1]) : null, rentZestimate: null };
  }

  function getCards() {
    let cards = [];
    for (const sel of CARD_SELECTORS) {
      cards = document.querySelectorAll(sel);
      if (cards.length) break;
    }
    return Array.from(cards).map((el) => cardFromContext(el) || cardFromText(el)).filter(Boolean);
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
