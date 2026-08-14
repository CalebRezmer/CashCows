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

  function locationFromText(text) {
    const m = (text || "").match(/\b([A-Z]{2})\s+(\d{5})\b/);
    return m ? { state: m[1], zip: m[2] } : { state: null, zip: null };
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

  // Sellers marketing a listing with an existing Section 8 tenant often
  // state the real current rent right in the description — real lease
  // data, more trustworthy than either the SAFMR estimate or the
  // Zestimate. Two anchors required, not one:
  //  1. "Section 8" (or voucher/HAP) mentioned anywhere — a fast gate;
  //     if absent, don't even look for a dollar figure. Without this,
  //     "$X/month" is far too common for HOA fees, insurance, or an
  //     estimated mortgage payment to trust as the actual rent.
  //  2. A real tenancy verb (rent/lease/pay/collect/renew/currently)
  //     within ~40 characters of a dollar figure that's itself within
  //     ~15 characters of a monthly-unit word (/mo, per month, monthly,
  //     etc.) — pairing two anchors close together cuts a lot of the
  //     false-positive risk either one alone can't.
  // A plausible-value range ($200-$10,000) filters obvious non-rent
  // numbers (a purchase price, a year) without needing to guess a digit
  // count — verified live against two real, differently-worded listings:
  // "Current Section 8 lease runs through 3/1/27 at $800/month" and
  // "Currently renewed with section 8 for 2100/mo" (no "$" at all).
  // If more than one distinct figure matches, abstain — same
  // don't-guess-when-ambiguous principle as the map-badge matching.
  function getDescriptionRent() {
    const el = document.querySelector('[data-testid="description"]');
    if (!el) return null;
    const text = el.textContent;
    if (!/section\s*8|housing\s*choice\s*voucher|\bhap\b/i.test(text)) return null;

    const pattern = /(?:rent(?:ed|ing)?|leas(?:e|ed|ing)|pay(?:s|ing)?|collect(?:ing|s)?|renewed|currently)[^.]{0,40}?\$?\s*([\d,]{3,6})\s*(?:\/|per\s+|a\s+|each\s+)?\s*mo(?:nth)?(?:ly)?\b/gi;
    const values = [...text.matchAll(pattern)]
      .map((m) => num(m[1]))
      .filter((v) => v != null && v >= 200 && v <= 10000);

    const unique = [...new Set(values)];
    return unique.length === 1 ? unique[0] : null;
  }

  function getDetail() {
    const priceEl = document.querySelector('[data-testid="price"], [data-test="property-price"], span[class*="Price"]');
    const rentEl = document.querySelector('[data-testid="rent-zestimate"]');
    const bodyBedsMatch = document.body.innerText.match(/(\d+)\s*bed/i);
    const titleLoc = locationFromText(document.title);
    const loc = titleLoc.zip ? titleLoc : locationFromText(document.body.innerText.slice(0, 4000));

    const data = {
      price: num(priceEl?.textContent),
      beds: getBedsFromFacts() ?? (bodyBedsMatch ? Number(bodyBedsMatch[1]) : null),
      zip: loc.zip,
      state: loc.state,
      rentZestimate: num(rentEl?.textContent),
      taxesMonthly: getTaxesMonthly(),
      descriptionRent: getDescriptionRent()
    };

    if (!data.price || data.beds == null || !data.zip || data.rentZestimate == null) {
      const j = scanEmbeddedJSON();
      if (j) {
        const addr = j.address || {};
        data.price = data.price || num(j.price?.value ?? j.price ?? j.listPrice);
        data.beds = data.beds ?? num(j.bedrooms ?? j.beds);
        data.zip = data.zip || addr.zipcode || addr.postalCode || null;
        data.state = data.state || addr.state || null;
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
        el, price, zip, state: hi.state || null,
        beds: hi.bedrooms != null ? Number(hi.bedrooms) : null,
        rentZestimate: num(hi.rentZestimate),
        lat: typeof hi.latitude === "number" ? hi.latitude : null,
        lng: typeof hi.longitude === "number" ? hi.longitude : null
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
    const loc = locationFromText(text);
    if (!price || !loc.zip) return null;
    return { el, price, zip: loc.zip, state: loc.state, beds: bedsMatch ? Number(bedsMatch[1]) : null, rentZestimate: null, lat: null, lng: null };
  }

  function getCards() {
    let cards = [];
    for (const sel of CARD_SELECTORS) {
      cards = document.querySelectorAll(sel);
      if (cards.length) break;
    }
    return Array.from(cards).map((el) => cardFromContext(el) || cardFromText(el)).filter(Boolean);
  }

  // ---- Search page map pins ----
  // Zillow keeps a wide buffer of pins mounted at once (not just the ones
  // backing the current results page — verified live: 100 markers existed
  // for a page showing 10 cards), so panning doesn't need a refetch. Pins
  // only carry a rounded price ("120K", "105.9K"), no zpid/zip, so there's
  // no reliable per-pin ID to key off of. Scope to what's actually visible
  // in the map viewport and let the caller correlate by price against
  // getCards() (mapBadges.js does this, skipping anything ambiguous).
  function getMapViewportEl() {
    let el = document.querySelector(".BulkPropertyMapMarker");
    while (el) {
      const r = el.getBoundingClientRect();
      if (r.width > 200 && r.height > 200) return el;
      el = el.parentElement;
    }
    return null;
  }

  function getMapViewportRect() {
    const el = getMapViewportEl();
    return el ? el.getBoundingClientRect() : null;
  }

  function getMapMarkers() {
    const viewport = getMapViewportRect();
    const markers = document.querySelectorAll('.BulkPropertyMapMarker [data-test="property-marker"]');
    return Array.from(markers).map((el) => {
      const pill = el.querySelector(".property-pill");
      if (!pill) return null;
      const rect = pill.getBoundingClientRect();
      if (!rect.width || !rect.height) return null;
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      if (viewport && (cx < viewport.left || cx > viewport.right || cy < viewport.top || cy > viewport.bottom)) {
        return null;
      }
      const m = pill.textContent.match(/([\d.]+)\s*K/i);
      if (!m) return null;
      return { el, pill, priceApprox: parseFloat(m[1]) * 1000, cx, cy };
    }).filter(Boolean);
  }

  function isDetailPage() { return /\/homedetails\//.test(location.pathname); }
  function isSearchPage() {
    return /\/(homes|for_sale|milwaukee|.*_rb)/i.test(location.pathname) && !isDetailPage();
  }

  CashCows.debug = () => {
    console.log("[CashCows] detail:", getDetail());
    console.log("[CashCows] cards:", getCards().length, getCards().slice(0, 3));
    console.log("[CashCows] map markers:", getMapMarkers().length);
    if (CashCows.mapBadges) console.log("[CashCows] map matches:", CashCows.mapBadges.debugMatches());
  };

  return { getDetail, getCards, getMapMarkers, getMapViewportEl, isDetailPage, isSearchPage };
})();
