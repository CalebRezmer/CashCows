// CashCows map pin badges — replaces price pins on the search map with a
// cashflow badge for whichever pins we can tie to a listing card.
// adapter.js only gives us a pin's rounded price and screen position (no
// zpid/zip on the pin itself), so correlation is by price. Round prices
// collide constantly in this market ($100K/$105K/$110K/$120K are all
// common), so matching requires "exactly one candidate" left most cards
// unmatched even when a clearly-closest pin existed. Instead: greedily pair
// closest-price matches first, claiming each card and pin at most once —
// still 1:1, but doesn't throw away a good match just because a worse
// candidate was also in range.
window.CashCows = window.CashCows || {};

CashCows.mapBadges = (() => {
  const PRICE_TOLERANCE = 1000;  // covers Zillow's ~$1K pill rounding
  const badgeColor = CashCows.engine.cashflowColor;

  // Ambiguity isn't "cards with the identical price" — it's "cards and pins
  // that could plausibly refer to each other within price tolerance."
  // $149,900 and $150,000 aren't an exact tie, but both round to a "150K"
  // pin, so a plain nearest-price match between them has the same blind-
  // guess problem as an exact tie does (confirmed live: this exact pair
  // got mismatched). Union-find groups everything actually reachable
  // through a within-tolerance edge, regardless of whether prices are
  // identical, so near-ties get the same disambiguation as exact ones.
  function buildClusters(pins, cards, tolerance) {
    const parent = new Map();
    const find = (x) => {
      let root = x;
      while (parent.get(root) !== root) root = parent.get(root);
      while (parent.get(x) !== root) { const next = parent.get(x); parent.set(x, root); x = next; }
      return root;
    };
    const union = (a, b) => {
      const ra = find(a), rb = find(b);
      if (ra !== rb) parent.set(ra, rb);
    };
    for (const card of cards) parent.set(card, card);
    for (const pin of pins) parent.set(pin, pin);
    for (const card of cards) {
      for (const pin of pins) {
        if (Math.abs(pin.priceApprox - card.price) <= tolerance) union(card, pin);
      }
    }

    const clusters = new Map(); // root -> { cards: [], pins: [] }
    const bucket = (x) => {
      const root = find(x);
      if (!clusters.has(root)) clusters.set(root, { cards: [], pins: [] });
      return clusters.get(root);
    };
    for (const card of cards) bucket(card).cards.push(card);
    for (const pin of pins) bucket(pin).pins.push(pin);
    return Array.from(clusters.values()).filter((c) => c.cards.length && c.pins.length);
  }

  // 0 = smallest, 1 = largest.
  function normalizedRanks(values) {
    const n = values.length;
    const order = values.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]);
    const ranks = new Array(n);
    order.forEach(([, i], r) => { ranks[i] = n > 1 ? r / (n - 1) : 0; });
    return ranks;
  }

  function combinations(items, k) {
    const results = [];
    const combo = [];
    (function pick(start) {
      if (combo.length === k) { results.push(combo.slice()); return; }
      for (let i = start; i <= items.length - (k - combo.length); i++) {
        combo.push(items[i]);
        pick(i + 1);
        combo.pop();
      }
    })(0);
    return results;
  }

  // n choose k, without generating anything — used to check the size of a
  // combinations() call BEFORE paying for it, not after. Confirmed live:
  // for a larger tied-price group, combinations() was generating the full
  // (huge) list, checking length against the cap, and only then discarding
  // it — real, measurable work wasted scaling directly with group size.
  function nChooseK(n, k) {
    if (k < 0 || k > n) return 0;
    k = Math.min(k, n - k);
    let result = 1;
    for (let i = 0; i < k; i++) result = (result * (n - i)) / (i + 1);
    return result;
  }

  // ---- Pixel calibration ----
  // Rank order alone ("west of", "north of") is a coarse signal — with only
  // 2-3 tied cards to rank, a wrong pin can tie a right one on pure order.
  // Better: fit an actual lat/lng -> screen-pixel transform from cards that
  // are already confidently matched (unique price, no ambiguity at all),
  // then predict where a tied card's pin SHOULD be and require it to
  // actually land near that prediction, not just be in the right relative
  // direction. A stray noise pin would have to coincidentally sit almost
  // exactly on top of the true pin's real position to fool this, which is
  // a much rarer coincidence than merely tying in rank.
  function solve3x3(A, b) {
    const det = (m) =>
      m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) -
      m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) +
      m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
    const D = det(A);
    if (Math.abs(D) < 1e-9) return null; // degenerate (e.g. calibration points all colinear)
    const withCol = (col, vec) => A.map((row, i) => row.map((v, j) => (j === col ? vec[i] : v)));
    return [det(withCol(0, b)) / D, det(withCol(1, b)) / D, det(withCol(2, b)) / D];
  }

  // points: [{lng, lat, cx, cy}]. Fits cx ≈ a·lng + b·lat + c (and same for
  // cy) via least squares, then reports how well the fit reproduces its own
  // calibration points — that residual is the basis for how much slack a
  // real prediction gets, rather than a guessed constant.
  function fitAffine(points) {
    let sLng = 0, sLat = 0, sLngLng = 0, sLatLat = 0, sLngLat = 0;
    let sCx = 0, sCy = 0, sLngCx = 0, sLatCx = 0, sLngCy = 0, sLatCy = 0;
    for (const p of points) {
      sLng += p.lng; sLat += p.lat;
      sLngLng += p.lng * p.lng; sLatLat += p.lat * p.lat; sLngLat += p.lng * p.lat;
      sCx += p.cx; sCy += p.cy;
      sLngCx += p.lng * p.cx; sLatCx += p.lat * p.cx;
      sLngCy += p.lng * p.cy; sLatCy += p.lat * p.cy;
    }
    const A = [
      [sLngLng, sLngLat, sLng],
      [sLngLat, sLatLat, sLat],
      [sLng, sLat, points.length]
    ];
    const coefX = solve3x3(A, [sLngCx, sLatCx, sCx]);
    const coefY = solve3x3(A, [sLngCy, sLatCy, sCy]);
    if (!coefX || !coefY) return null;

    const predict = (lng, lat) => ({
      cx: coefX[0] * lng + coefX[1] * lat + coefX[2],
      cy: coefY[0] * lng + coefY[1] * lat + coefY[2]
    });
    let maxResidual = 0;
    for (const p of points) {
      const pred = predict(p.lng, p.lat);
      maxResidual = Math.max(maxResidual, Math.hypot(pred.cx - p.cx, pred.cy - p.cy));
    }
    return { predict, maxResidual };
  }

  // Predict each tied card's pixel position and match to the nearest
  // candidate pin, greedily, by ascending distance. All-or-nothing per
  // group, same as positionMatch below — a group that's partly resolved
  // and partly not reads as broken just like a wrong number does.
  function calibratedMatch(tiedCards, candidatePins, transform) {
    if (!candidatePins.length) return [];
    // maxResidual only measures fit quality AT the calibration points —
    // tied cards elsewhere on the map have real extrapolation error beyond
    // that (Mercator isn't perfectly linear, calibration points may cluster
    // on one side of the view), so this needs real slack, not just enough
    // to cover the training fit. Too tight meant this matched essentially
    // nothing live. positionMatch below is still the safety net if this
    // doesn't land within range.
    const confidencePx = Math.min(150, Math.max(50, transform.maxResidual * 3));

    const pairs = [];
    for (const card of tiedCards) {
      const predicted = transform.predict(card.lng, card.lat);
      for (const pin of candidatePins) {
        const dist = Math.hypot(pin.cx - predicted.cx, pin.cy - predicted.cy);
        if (dist <= confidencePx) pairs.push({ card, pin, dist });
      }
    }
    pairs.sort((a, b) => a.dist - b.dist);

    const claimedC = new Set(), claimedP = new Set();
    const out = [];
    for (const { card, pin } of pairs) {
      if (claimedC.has(card) || claimedP.has(pin)) continue;
      claimedC.add(card); claimedP.add(pin);
      out.push({ card, pin });
    }
    return out.length === tiedCards.length ? out : [];
  }

  // Fallback when calibration isn't available or doesn't confidently
  // resolve a group. Web Mercator preserves order on each axis even
  // without the live map bounds/zoom needed for exact projection: further
  // east is always further right on screen, further north is always
  // higher up. So sort tied cards west-to-east and find which same-sized,
  // order-preserving subsequence of the (usually larger, noisier)
  // candidate pin pool best matches their north-south layout too.
  //
  // Confirmed live: a wrong pairing got through this way — a card at one
  // address showed a different, same-priced house's cashflow because a
  // noise pin (some other nearby listing at a similar price, not in our
  // card list) scored close enough to the true pin to win. Two guards:
  //  - Fewer candidate pins than tied cards: no principled way to choose
  //    which cards to drop, so don't attempt a partial match at all.
  //  - More candidate pins than tied cards: only trust the best-fit subset
  //    when it's clearly better than the runner-up — with just 2-3 tied
  //    cards to rank, the north-south fit is a coarse signal and a wrong
  //    subset can score about as well as the right one.
  function positionMatch(tiedCards, candidatePins) {
    if (candidatePins.length < tiedCards.length) return [];
    const k = tiedCards.length;

    const cardsByLng = tiedCards.slice().sort((a, b) => a.lng - b.lng);
    const cardLatRank = normalizedRanks(cardsByLng.map((c) => -c.lat)); // rank 0 = northernmost
    const pinsByCx = candidatePins.slice().sort((a, b) => a.cx - b.cx);

    // Same-priced pins piled up this deep on one screen should be very
    // rare; cap the search so a pathological case can't hang the tab. This
    // path only runs when calibration data isn't available at all (see
    // matchPins), but keep the cap tight regardless — it can still fire on
    // every recompute while panning.
    const MAX_COMBOS = 3000;
    if (nChooseK(pinsByCx.length, k) > MAX_COMBOS) return []; // check before generating, not after
    const combos = combinations(pinsByCx, k);

    let best = null, secondBest = null;
    for (const combo of combos) {
      const comboCyRank = normalizedRanks(combo.map((p) => p.cy)); // rank 0 = topmost = northernmost
      let cost = 0;
      for (let i = 0; i < k; i++) {
        const d = cardLatRank[i] - comboCyRank[i];
        cost += d * d;
      }
      if (!best || cost < best.cost) { secondBest = best; best = { combo, cost }; }
      else if (!secondBest || cost < secondBest.cost) { secondBest = { combo, cost }; }
    }
    // A ratio-based margin (e.g. "runner-up must be 2x worse") breaks down
    // right where it matters most: with only 2-3 tied cards, cost is a
    // coarse rank-mismatch score that's very often exactly 0 for more than
    // one candidate subset, and any ratio against 0 is meaningless — that
    // exact gap is what let a wrong pairing through live. An absolute
    // margin catches ties at 0 too.
    const MIN_COST_MARGIN = 0.15;
    if (secondBest && secondBest.cost - best.cost < MIN_COST_MARGIN) return []; // not a clear enough winner — abstain

    return cardsByLng.map((card, i) => ({ card, pin: best.combo[i] }));
  }

  function matchPins(pins, cards) {
    const claimedCards = new Set();
    const claimedPins = new Set();
    const matches = [];

    const clusters = buildClusters(pins, cards, PRICE_TOLERANCE);

    // Safe clusters — exactly one card, one pin, no other candidate on
    // either side — are unambiguous by construction, no position check
    // needed. These double as calibration data for the ambiguous pass below.
    for (const { cards: cCards, pins: cPins } of clusters) {
      if (cCards.length === 1 && cPins.length === 1) {
        claimedCards.add(cCards[0]);
        claimedPins.add(cPins[0]);
        matches.push({ card: cCards[0], pin: cPins[0] });
      }
    }

    // Fit a pixel transform from those confident matches. 4+ points so the
    // fit is overdetermined (least squares) rather than an exact pass-
    // through of exactly 3 points, which would report 0 residual and tell
    // us nothing about real accuracy.
    const calibration = matches
      .filter(({ card }) => card.lat != null && card.lng != null)
      .map(({ card, pin }) => ({ lat: card.lat, lng: card.lng, cx: pin.cx, cy: pin.cy }));
    const transform = calibration.length >= 4 ? fitAffine(calibration) : null;

    // Every other cluster has more than one card and/or more than one pin
    // tangled together by price — try the pixel-calibrated match first
    // (checks actual predicted position, not just relative order), then
    // fall back to the order-only method if calibration isn't available or
    // doesn't land a confident match.
    for (const { cards: groupCards, pins: groupPins } of clusters) {
      if (groupCards.length === 1 && groupPins.length === 1) continue; // already handled above
      const havePositions = groupCards.every((c) => c.lat != null && c.lng != null);
      if (!havePositions) continue; // can't disambiguate — abstain

      let resolved = transform ? calibratedMatch(groupCards, groupPins, transform) : [];
      if (!resolved.length) resolved = positionMatch(groupCards, groupPins);

      for (const { card, pin } of resolved) {
        claimedCards.add(card);
        claimedPins.add(pin);
        matches.push({ card, pin });
      }
    }

    return matches;
  }

  // If two matched pins are close enough to visually collide, badging both
  // would just stack two pills on top of each other. Zillow's own pins are
  // all inline z-index:0, so ties fall back to document order — later
  // elements paint on top — which is the same rule real browser stacking
  // already uses. Match that instead of showing both.
  const OVERLAP_PX = 24;
  function isAfterInDom(a, b) {
    return !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
  }
  function dedupeOverlaps(matches) {
    const kept = [];
    for (const m of matches) {
      const dupIdx = kept.findIndex((k) => Math.hypot(k.pin.cx - m.pin.cx, k.pin.cy - m.pin.cy) < OVERLAP_PX);
      if (dupIdx === -1) { kept.push(m); continue; }
      if (isAfterInDom(kept[dupIdx].pin.el, m.pin.el)) kept[dupIdx] = m;
    }
    return kept;
  }

  // ---- Hover a card, blow up its map badge ----
  // Mirrors Zillow's own card<->pin linking, but built on our own matching
  // data rather than trying to detect whatever mechanism Zillow uses
  // internally. cardElToPin is rebuilt every apply() cycle so the
  // mouseenter handler always looks up the CURRENT pairing (cards and pins
  // can get reassigned between hovers), but mouseleave shrinks back
  // whichever specific badge element THIS hover session grew — not a fresh
  // lookup — so a mid-hover reassignment can't leave one badge stuck big.
  const cardElToPin = new Map();

  function wireCardHighlight(matches) {
    cardElToPin.clear();
    for (const { card, pin } of matches) {
      cardElToPin.set(card.el, pin);
      if (card.el._cashcowsHoverWired) continue;
      card.el._cashcowsHoverWired = true;

      let activeBadge = null;
      card.el.addEventListener("mouseenter", () => {
        const currentPin = cardElToPin.get(card.el);
        const badge = currentPin && currentPin.el.querySelector(".cashcows-map-badge");
        if (!badge) return;
        activeBadge = badge;
        badge.style.transform = "translate(-50%, -50%) scale(1.35)";
        badge.style.zIndex = "6";
      });
      card.el.addEventListener("mouseleave", () => {
        if (activeBadge && activeBadge.isConnected) {
          activeBadge.style.transform = "translate(-50%, -50%)";
          activeBadge.style.zIndex = "5";
        }
        activeBadge = null;
      });
    }
  }

  // React (or whatever renders these markers) doesn't know about our manual
  // DOM changes, and re-renders a pin when it's clicked/selected — which
  // resets the pill's opacity/sizing back to Zillow's defaults, flashing
  // the price pin back into view. A prior fix watched the pill element
  // itself and barely helped, which points to React fully replacing that
  // node on click rather than just restyling it — a watcher on a specific
  // node goes silent forever once that node's been swapped out from under
  // it. This instead watches the stable marker container (pin.el, which
  // React doesn't tear down and recreate the way it does the pill inside
  // it) and always re-finds whatever pill currently exists at fix time,
  // rather than trusting a reference that might be stale.
  //
  // Target value/style/hit-size are cached on pin.el's dataset (not the
  // pill's) so they survive a pill swap too, and applyFix() is the single
  // source of truth both the global render() loop and this fast local
  // watcher call — so "reapply the fix" always means the same thing.
  function applyFix(pin) {
    const value = pin.el.dataset.ccValue;
    if (value == null) return; // this pin isn't currently supposed to be badged
    const style = pin.el.dataset.ccStyle;

    if (getComputedStyle(pin.el).position === "static") pin.el.style.position = "relative";

    let badge = pin.el.querySelector(".cashcows-map-badge");
    if (!badge) {
      badge = document.createElement("div");
      badge.className = "cashcows-map-badge";
      Object.assign(badge.style, {
        position: "absolute", left: "0", top: "0",
        transform: "translate(-50%, -50%)", zIndex: 5,
        pointerEvents: "none",
        transition: "transform 150ms ease", // for the click-to-highlight pop below — this is our own element, not fighting Zillow's rendering
        font: "700 12px/1 -apple-system, 'Segoe UI', Roboto, sans-serif"
      });
      pin.el.appendChild(badge);
    }
    // Skip the DOM write when nothing changed — innerHTML always triggers
    // a mutation, and this same function runs off a mutation observer, so
    // an unconditional write here would keep re-triggering itself forever.
    const key = `${value}|${style}`;
    if (badge.dataset.key !== key) {
      badge.dataset.key = key;
      badge.innerHTML = `<span style="display:inline-flex;align-items:center;background:${style};
        color:#fff;border-radius:999px;padding:4px 8px;white-space:nowrap;
        box-shadow:0 1px 3px rgba(0,0,0,.3);">${value}</span>`;
    }

    const pill = pin.el.querySelector(".property-pill"); // always fresh, never the stale getMapMarkers() reference
    if (!pill) return;
    // transition:none first — reacting faster to a reset (confirmed live:
    // it helped, but didn't fully fix it) still leaves a visible animated
    // fade if the pill has a CSS transition on opacity, since the
    // transition plays out over its own duration regardless of how fast
    // we reverse the value. Killing the transition makes the value change
    // instant no matter what set it or how quickly we catch it.
    if (pill.style.transition !== "none") pill.style.transition = "none";
    if (pill.style.opacity !== "0") pill.style.opacity = "0"; // stay clickable — visibility:hidden would block Zillow's own click handler

    // The invisible pill is the real click target (our badge has
    // pointer-events:none), but its own native size is tiny. Size the hit
    // area to the badge's actual rendered size (varies with cashflow text
    // length) once, cache it on pin.el, and just reapply the cached value
    // on subsequent fixes instead of re-measuring every time.
    let hitW = pin.el.dataset.ccHitW, hitH = pin.el.dataset.ccHitH;
    if (!hitW || !hitH) {
      const badgeRect = badge.getBoundingClientRect();
      hitW = `${Math.ceil(badgeRect.width) + 16}px`;
      hitH = `${Math.ceil(badgeRect.height) + 16}px`;
      pin.el.dataset.ccHitW = hitW;
      pin.el.dataset.ccHitH = hitH;
    }
    if (pill.style.minWidth !== hitW) pill.style.minWidth = hitW;
    if (pill.style.minHeight !== hitH) pill.style.minHeight = hitH;
  }

  function ensureMarkerWatcher(pin) {
    if (pin.el._cashcowsWatcher) return;
    const obs = new MutationObserver(() => applyFix(pin));
    obs.observe(pin.el, { childList: true, subtree: true, attributes: true, attributeFilter: ["style", "class"] });
    pin.el._cashcowsWatcher = obs;
  }

  function render(matches) {
    const seen = new Set();
    for (const { pin, card } of matches) {
      const result = CashCows.engine.cashflow({
        price: card.price, zip: card.zip, state: card.state, br: card.beds ?? 3, marketRent: null
      });
      // No Section 8 data for this ZIP at all — leave it unbadged (and not
      // in `seen`, so the cleanup pass below strips any stale badge) rather
      // than show a wrong number (was silently Milwaukee's here).
      if (result.noData) continue;
      seen.add(pin.el);
      const cf = result.cashflow;
      const value = `${cf < 0 ? "−" : "+"}$${Math.abs(cf).toLocaleString()}`;
      const style = badgeColor(cf);

      if (pin.el.dataset.ccValue !== value || pin.el.dataset.ccStyle !== style) {
        pin.el.dataset.ccValue = value;
        pin.el.dataset.ccStyle = style;
        delete pin.el.dataset.ccHitW; // force a remeasure — the new value may render at a different width
        delete pin.el.dataset.ccHitH;
      }
      applyFix(pin);
      ensureMarkerWatcher(pin);
    }

    // Un-badge any pin that no longer has a confident match (panned/zoomed away).
    document.querySelectorAll("[data-cc-value]").forEach((markerEl) => {
      if (seen.has(markerEl)) return;
      delete markerEl.dataset.ccValue; delete markerEl.dataset.ccStyle;
      delete markerEl.dataset.ccHitW; delete markerEl.dataset.ccHitH;
      const badge = markerEl.querySelector(".cashcows-map-badge");
      if (badge) badge.remove();
      const pill = markerEl.querySelector(".property-pill");
      if (pill) { pill.style.opacity = ""; pill.style.minWidth = ""; pill.style.minHeight = ""; pill.style.transition = ""; }
      if (markerEl._cashcowsWatcher) { markerEl._cashcowsWatcher.disconnect(); delete markerEl._cashcowsWatcher; }
    });
  }

  // ---- Status chip ----
  // Purely informational: badges below show for whatever's matched, right
  // away, no waiting and no toggle — a full-coverage gate sounded good in
  // theory but in practice meant nothing showed up until every card in view
  // had been scrolled into the DOM, which read as broken far more than
  // partial coverage ever did. The chip just tells you the count so a
  // sparse-looking map still reads as "working as intended."
  function ensureChip() {
    let chip = document.querySelector(".cashcows-map-chip");
    if (chip) return chip;
    const mapEl = CashCows.adapter.getMapViewportEl();
    if (!mapEl) return null;
    if (getComputedStyle(mapEl).position === "static") mapEl.style.position = "relative";

    // Wrapper stacks the count chip and the provisional-data note in a
    // column so the note's height (which can wrap) never has to be
    // hardcoded into a second absolute offset.
    const wrap = document.createElement("div");
    Object.assign(wrap.style, {
      position: "absolute", top: "8px", left: "8px", zIndex: 20,
      display: "flex", flexDirection: "column", alignItems: "flex-start", gap: "4px"
    });

    chip = document.createElement("div");
    chip.className = "cashcows-map-chip";
    Object.assign(chip.style, {
      background: "#fff", border: "1px solid #D6DDD2", borderRadius: "999px",
      padding: "5px 10px", font: "600 12px/1.3 -apple-system, 'Segoe UI', Roboto, sans-serif",
      color: "#1B2A1F", boxShadow: "0 1px 4px rgba(0,0,0,.15)", whiteSpace: "nowrap"
    });
    wrap.appendChild(chip);

    const note = document.createElement("div");
    note.textContent = "Map based on provisional data - click property for refined estimate";
    Object.assign(note.style, {
      background: "#fff", border: "1px solid #D6DDD2", borderRadius: "999px",
      padding: "5px 10px", font: "600 12px/1.3 -apple-system, 'Segoe UI', Roboto, sans-serif",
      color: "#6B7280", boxShadow: "0 1px 4px rgba(0,0,0,.15)", whiteSpace: "nowrap"
    });
    wrap.appendChild(note);

    mapEl.appendChild(wrap);
    return chip;
  }

  function updateChip(pinCount, matchedCount) {
    const chip = ensureChip();
    if (!chip) return;
    const key = `${pinCount}|${matchedCount}`;
    if (chip.dataset.key === key) return;
    chip.dataset.key = key;
    chip.textContent = matchedCount < pinCount
      ? `🐄 ${matchedCount} of ${pinCount} analyzed — scroll properties to analyze more cashflows`
      : `🐄 ${matchedCount} of ${pinCount} analyzed`;
  }

  // pin.el -> { pin, card, misses }. Carries a badge across a single cycle
  // where it didn't get freshly matched, before actually letting it go —
  // clicking a pin confirmed to cause exactly one transient bad cycle
  // (map/marker mid-transition means momentarily wrong measured positions,
  // which can push a tied-price group's calibrated match below confidence
  // for that cycle only), and reacting to that immediately is what caused
  // the flash back to a price pin. Two consecutive misses before dropping.
  const lastKnownMatch = new Map();

  function apply() {
    const pins = CashCows.adapter.getMapMarkers();
    if (!pins.length) return;
    const cards = CashCows.adapter.getCards();
    const freshMatches = dedupeOverlaps(matchPins(pins, cards));

    const freshEls = new Set(freshMatches.map((m) => m.pin.el));
    for (const m of freshMatches) lastKnownMatch.set(m.pin.el, { pin: m.pin, card: m.card, misses: 0 });

    const toRender = freshMatches.slice();
    for (const [el, entry] of lastKnownMatch) {
      if (freshEls.has(el)) continue;
      entry.misses++;
      if (entry.misses > 1) { lastKnownMatch.delete(el); continue; }
      toRender.push({ pin: entry.pin, card: entry.card });
    }

    render(toRender);
    wireCardHighlight(toRender);
    updateChip(pins.length, freshMatches.length);
  }

  let timer = null;
  function observe() {
    apply();
    const obs = new MutationObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(apply, 300);   // debounce: map repositions constantly while panning
    });
    obs.observe(document.body, {
      childList: true, subtree: true, attributes: true, attributeFilter: ["style", "class"]
    });
  }

  function debugMatches() {
    const pins = CashCows.adapter.getMapMarkers();
    const matches = matchPins(pins, CashCows.adapter.getCards());
    return {
      pins: pins.length,
      matched: matches.length,
      matches: matches.map(({ card }) => ({ price: card.price, zip: card.zip }))
    };
  }

  return { observe, debugMatches };
})();
