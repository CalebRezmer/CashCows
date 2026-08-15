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

  // n permute k, without generating anything — used to check the size of a
  // kPermutations() call BEFORE paying for it, not after. Confirmed live
  // (back when this was a combinations-based n-choose-k check): for a
  // larger tied-price group, generating the full list first and only then
  // checking it against the cap wasted real, measurable work that scaled
  // directly with group size.
  function nPermK(n, k) {
    if (k < 0 || k > n) return 0;
    let result = 1;
    for (let i = 0; i < k; i++) result *= n - i;
    return result;
  }

  // Every ordered way to pick k items from items, as k-length arrays —
  // WHICH pins are involved and WHAT ORDER they're assigned to cards both
  // matter here, so this generates arrangements, not just subsets.
  function kPermutations(items, k) {
    const results = [];
    const used = new Array(items.length).fill(false);
    const current = [];
    (function pick() {
      if (current.length === k) { results.push(current.slice()); return; }
      for (let i = 0; i < items.length; i++) {
        if (used[i]) continue;
        used[i] = true;
        current.push(items[i]);
        pick();
        current.pop();
        used[i] = false;
      }
    })();
    return results;
  }

  // 0 = smallest, 1 = largest. Rank, not raw normalized position — cards
  // (lng/lat degrees) and pins (screen pixels) are different units from
  // differently-sized groups (there are usually more candidate pins than
  // tied cards), so independently normalizing each to its own 0-1 range
  // and comparing those values directly doesn't mean what it looks like it
  // means: a card at "0.5" is the middle of a small cluster, a pin at
  // "0.5" is the middle of a much wider pool — not the same place. Rank
  // order is the one thing Web Mercator guarantees is preserved without
  // knowing the real projection/zoom, so that's the scale-safe signal to
  // compare on both sides.
  function normalizedRanks(values) {
    const n = values.length;
    const order = values.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]);
    const ranks = new Array(n);
    order.forEach(([, i], r) => { ranks[i] = n > 1 ? r / (n - 1) : 0; });
    return ranks;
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

    // Precompute every card's within-confidence candidates first — the
    // ambiguity check below needs to know whether a risky runner-up pin is
    // ALSO a candidate for some other real card (a genuine two-way contest,
    // which position data resolves fine — confirmed live) versus an orphan
    // nothing else wants (the signature of a not-yet-loaded listing sharing
    // this card's rounded price, with no real card behind that pin at all).
    // A whole-cluster pin-vs-card count isn't precise enough for this: a
    // dense area can chain unrelated pins into the same cluster via
    // buildClusters' transitivity, inflating the pin count even when the
    // specific pair at hand is a clean, resolvable two-card match.
    const perCard = tiedCards.map((card) => {
      const predicted = transform.predict(card.lng, card.lat);
      const dists = candidatePins
        .map((pin) => ({ pin, dist: Math.hypot(pin.cx - predicted.cx, pin.cy - predicted.cy) }))
        .filter((p) => p.dist <= confidencePx)
        .sort((a, b) => a.dist - b.dist);
      return { card, dists };
    });

    const pairs = [];
    for (const { card, dists } of perCard) {
      // A second candidate almost as close as the best isn't a confident
      // pick if it's an orphan — confirmed live: a not-yet-loaded listing
      // at the same rounded price can sit near enough to the predicted
      // position to beat this card's own true pin on nothing more than
      // ordinary calibration error. Abstain only when nothing else is
      // contesting that runner-up pin; if another real card wants it too,
      // trust position to sort out the genuine two-way contest.
      if (dists.length >= 2 && dists[1].dist - dists[0].dist < 20) {
        const runnerUp = dists[1].pin;
        const contested = perCard.some(({ card: other, dists: otherDists }) =>
          other !== card && otherDists.some((d) => d.pin === runnerUp));
        if (!contested) continue;
      }
      for (const { pin, dist } of dists) pairs.push({ card, pin, dist });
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
  // resolve a group. Web Mercator preserves relative ORDER on each axis
  // even without the live map bounds/zoom needed for exact projection:
  // further east is always further right on screen, further north is
  // always higher up — but the actual DISTANCE between two points isn't
  // recoverable without that projection, so rank (not raw normalized
  // position) is the only geometry-derived signal that's safe to compare
  // between cards (lng/lat degrees) and pins (screen pixels), two
  // different units from two differently-sized, differently-spanned
  // groups. Score every possible card-to-pin assignment on BOTH axes (not
  // the old version, which blindly trusted a west-to-east sort and only
  // cost-checked north-south) — a wrong pairing got through live that way,
  // a card at one address showing a different, same-priced house's
  // cashflow because a noise pin (some other nearby listing at a similar
  // price, not in our card list) scored close enough to the true pin to
  // win on the one axis actually being checked. Two guards remain:
  //  - Fewer candidate pins than tied cards: no principled way to choose
  //    which cards to drop, so don't attempt a partial match at all.
  //  - Only trust the best-fit assignment when it's clearly better than
  //    the runner-up — with just 2-3 tied cards, a wrong assignment can
  //    still score close to the right one.
  function positionMatch(tiedCards, candidatePins) {
    if (candidatePins.length < tiedCards.length) return [];
    const k = tiedCards.length;

    // Same-priced pins piled up this deep on one screen should be very
    // rare; cap the search so a pathological case can't hang the tab. This
    // path only runs when calibration data isn't available at all (see
    // matchPins), but keep the cap tight regardless — it can still fire on
    // every recompute while panning.
    const MAX_ARRANGEMENTS = 3000;
    if (nPermK(candidatePins.length, k) > MAX_ARRANGEMENTS) return []; // check before generating, not after

    // Rank among just the tied cards themselves, once — comparable to a
    // same-sized (k) pin arrangement's own ranks below, unlike comparing
    // against the full, larger, differently-spanned candidate pool would be.
    const cardLngRank = normalizedRanks(tiedCards.map((c) => c.lng));
    const cardLatRank = normalizedRanks(tiedCards.map((c) => -c.lat)); // 0 = northernmost

    let best = null, secondBest = null;
    for (const arrangement of kPermutations(candidatePins, k)) {
      // Ranked fresh within this specific k-sized arrangement, not the
      // whole candidate pool — keeps both sides' rank scale (0..k-1) the
      // same size so they're actually comparable.
      const pinCxRank = normalizedRanks(arrangement.map((p) => p.cx));
      const pinCyRank = normalizedRanks(arrangement.map((p) => p.cy));
      let cost = 0;
      for (let i = 0; i < k; i++) {
        const dx = cardLngRank[i] - pinCxRank[i];
        const dy = cardLatRank[i] - pinCyRank[i];
        cost += dx * dx + dy * dy;
      }
      if (!best || cost < best.cost) { secondBest = best; best = { arrangement, cost }; }
      else if (!secondBest || cost < secondBest.cost) { secondBest = { arrangement, cost }; }
    }
    // A ratio-based margin (e.g. "runner-up must be 2x worse") breaks down
    // right where it matters most: with only 2-3 tied cards, cost can
    // legitimately be exactly 0 for more than one candidate arrangement,
    // and any ratio against 0 is meaningless. An absolute margin catches
    // ties at 0 too.
    const MIN_COST_MARGIN = 0.15;
    if (secondBest && secondBest.cost - best.cost < MIN_COST_MARGIN) return []; // not a clear enough winner — abstain

    return tiedCards.map((card, i) => ({ card, pin: best.arrangement[i] }));
  }

  // Last resort when a cluster has no usable position data, or is too large
  // for positionMatch's combinatorial search to attempt at all (its
  // MAX_ARRANGEMENTS guard returns [] outright rather than hang the tab) —
  // both cases previously meant the whole cluster, every card in it, got zero
  // matches. Confirmed live: a boundary search with 213 pins packed into a
  // dense, cheap price range (many properties a literal $1000 apart) chains
  // nearly everything into one giant cluster via union-find transitivity —
  // a pin only has to be near SOME card, not yours, to pull your whole
  // neighborhood in — even though every card's true pin was actually just
  // $0-$100 off in price. No position check, so only pair a card with a pin
  // still within the real per-pair tolerance (not just "somewhere in the
  // same chained cluster"), then claim nearest-price-diff first.
  // A card with no real position edge can end up with two candidate pins
  // that are essentially tied on price — confirmed live: a not-yet-loaded
  // listing sitting at the same rounded price as a loaded card is
  // indistinguishable from the loaded card's own true pin by price alone,
  // so plain nearest-diff sorting can hand the loaded card's badge to the
  // wrong (unrelated) pin purely because it happened to sort first. But two
  // genuinely loaded cards can ALSO tie this close on price (confirmed
  // live) — flagging every close tie as unresolvable would silently drop
  // those too. Only abstain when the risky runner-up pin is an orphan
  // nothing else wants; if another real card is also eyeing that same pin,
  // it's a real contest, not a phantom, so let greedy claiming sort it out.
  const AMBIGUITY_MARGIN = 50;
  function greedyPriceMatch(tiedCards, candidatePins) {
    const perCard = tiedCards.map((card) => {
      const diffs = candidatePins
        .map((pin) => ({ pin, diff: Math.abs(pin.priceApprox - card.price) }))
        .filter((p) => p.diff <= PRICE_TOLERANCE)
        .sort((a, b) => a.diff - b.diff);
      return { card, diffs };
    });

    const pairs = [];
    for (const { card, diffs } of perCard) {
      if (diffs.length >= 2 && diffs[1].diff - diffs[0].diff < AMBIGUITY_MARGIN) {
        const runnerUp = diffs[1].pin;
        const contested = perCard.some(({ card: other, diffs: otherDiffs }) =>
          other !== card && otherDiffs.some((d) => d.pin === runnerUp));
        if (!contested) continue;
      }
      for (const { pin, diff } of diffs) pairs.push({ card, pin, diff });
    }
    pairs.sort((a, b) => a.diff - b.diff);
    const claimedC = new Set(), claimedP = new Set();
    const out = [];
    for (const { card, pin } of pairs) {
      if (claimedC.has(card) || claimedP.has(pin)) continue;
      claimedC.add(card); claimedP.add(pin);
      out.push({ card, pin });
    }
    return out;
  }

  // A cluster's pins/cards can mix genuinely resolvable pairs with a price
  // tier that has a real phantom in it: more pins at that exact rounded
  // price than loaded cards claiming it, meaning at least one of those
  // pins definitely belongs to a not-yet-loaded listing. Position matching
  // works well when everything's actually loaded (confirmed live), but its
  // "how close is the runner-up" ambiguity check only catches close calls
  // — a phantom pin can score confidently (and wrongly) closer than the
  // real one whenever ordinary prediction error happens to favor it, and
  // that slips right past a close-call-only guard. Rather than trust
  // position to sort out a price tier we already know contains an
  // untrustworthy extra candidate, drop every pin AND card at that exact
  // price out of this resolution pass entirely — no badge is more honest
  // than a possibly-wrong one here.
  function stripPhantomTiers(groupCards, groupPins) {
    const byPrice = new Map(); // priceApprox -> pins[]
    for (const pin of groupPins) {
      if (!byPrice.has(pin.priceApprox)) byPrice.set(pin.priceApprox, []);
      byPrice.get(pin.priceApprox).push(pin);
    }
    const taintedPins = new Set();
    const taintedCards = new Set();
    for (const [priceApprox, pinsAtPrice] of byPrice) {
      const cardsAtPrice = groupCards.filter((c) => Math.abs(c.price - priceApprox) <= PRICE_TOLERANCE);
      if (pinsAtPrice.length > cardsAtPrice.length) {
        pinsAtPrice.forEach((p) => taintedPins.add(p));
        cardsAtPrice.forEach((c) => taintedCards.add(c));
      }
    }
    return {
      cards: groupCards.filter((c) => !taintedCards.has(c)),
      pins: groupPins.filter((p) => !taintedPins.has(p))
    };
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
    for (const { cards: rawGroupCards, pins: rawGroupPins } of clusters) {
      if (rawGroupCards.length === 1 && rawGroupPins.length === 1) continue; // already handled above
      const { cards: groupCards, pins: groupPins } = stripPhantomTiers(rawGroupCards, rawGroupPins);
      if (!groupCards.length || !groupPins.length) continue; // everything left here was phantom-tainted

      const havePositions = groupCards.every((c) => c.lat != null && c.lng != null);

      let resolved = [];
      if (havePositions) {
        resolved = transform ? calibratedMatch(groupCards, groupPins, transform) : [];
        if (!resolved.length) resolved = positionMatch(groupCards, groupPins);
      }
      // Position-based matching couldn't run (no lat/lng) or came back empty
      // (no calibration yet, or the cluster's too large to search
      // exhaustively) — fall back to price-only greedy rather than abstain.
      if (!resolved.length) resolved = greedyPriceMatch(groupCards, groupPins);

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
  // A per-element stable numeric identity, for building combinable string
  // keys below. NOT zip|price|beds — two genuinely different listings can
  // share all three (confirmed live: two $135,000 listings), which would
  // collide into the same sticky-map slot and make them fight over one
  // assignment — worse than the flicker this is meant to fix. card.el is a
  // real, distinct object per rendered card, so it can't collide.
  const elIds = new WeakMap();
  let nextElId = 1;
  function idOf(el) {
    if (!elIds.has(el)) elIds.set(el, nextElId++);
    return elIds.get(el);
  }

  // DOM order isn't stable frame to frame — React recreates/reorders pin
  // elements on its own re-renders (same reason ensureMarkerWatcher below
  // has to re-find the pill each time instead of trusting a cached
  // reference), so re-deciding "who wins" via isAfterInDom every apply()
  // cycle made two overlapping badges visibly swap back and forth even
  // though neither listing actually moved. Decide once per pair of
  // overlapping listings (keyed by stable card identity, not DOM position)
  // and keep reusing that decision.
  const stickyOverlapWinner = new Map();
  function dedupeOverlaps(matches) {
    const kept = [];
    for (const m of matches) {
      const dupIdx = kept.findIndex((k) => Math.hypot(k.pin.cx - m.pin.cx, k.pin.cy - m.pin.cy) < OVERLAP_PX);
      if (dupIdx === -1) { kept.push(m); continue; }
      const existing = kept[dupIdx];
      const pairKey = [idOf(existing.card.el), idOf(m.card.el)].sort((a, b) => a - b).join("~");
      let winnerEl = stickyOverlapWinner.get(pairKey);
      if (winnerEl == null) {
        winnerEl = isAfterInDom(existing.pin.el, m.pin.el) ? m.card.el : existing.card.el;
        stickyOverlapWinner.set(pairKey, winnerEl);
      }
      if (winnerEl === m.card.el) kept[dupIdx] = m;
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
      // Pins confirmed via click/hover but with no matching sidebar card
      // (confirmedPinData only stores price/zip/state/beds, not a card
      // element) have nothing to wire hover behavior onto — skip them.
      if (!card.el) continue;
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
      hitW = `${Math.ceil(badgeRect.width) + 8}px`;
      hitH = `${Math.ceil(badgeRect.height) + 8}px`;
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

  // Shared by the normal render loop and click-to-confirm below, so
  // "compute cashflow and paint it on this pin" always means one thing.
  // Returns false (and leaves the pin unbadged) rather than show a wrong
  // number when this ZIP has no Section 8 data at all.
  function applyCashflowToPin(pin, card) {
    const result = CashCows.engine.cashflow({
      price: card.price, zip: card.zip, state: card.state, br: card.beds ?? 3, marketRent: null
    });
    if (result.noData) return false;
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
    return true;
  }

  // ---- Click-to-confirm ----
  // Clicking a pin (or a card, which Zillow highlights/pops up on the map)
  // makes Zillow show its own popup preview card for that EXACT listing —
  // confirmed live throughout testing. That's ground truth straight from
  // Zillow's own click handling, not our price/position guess, so once
  // captured it overrides whatever this pin would otherwise show for the
  // rest of the session — even a wrong existing match, and even a pin
  // matching never resolved at all (phantom-tainted, or hidden by the
  // zoom-density gate). Wired on every pin in view unconditionally (see
  // apply() below) so it works regardless of match confidence or gating.
  const confirmedPinData = new Map(); // pin.el -> { price, zip, state, beds }
  function wireClickCorrection(pin) {
    if (pin.el._cashcowsClickWired) return;
    pin.el._cashcowsClickWired = true;
    pin.el.addEventListener("click", () => {
      // Zillow's popup card takes a moment to mount after the click.
      setTimeout(() => {
        const mapEl = CashCows.adapter.getMapViewportEl();
        if (!mapEl) return;
        const popup = CashCows.adapter.getCards().find((c) => mapEl.contains(c.el));
        if (!popup || !popup.price || !popup.zip) return;
        const card = { price: popup.price, zip: popup.zip, state: popup.state, beds: popup.beds };
        confirmedPinData.set(pin.el, card);
        applyCashflowToPin(pin, card);
      }, 400);
    }, { passive: true });
  }

  // Clicking or hovering a card doesn't tell us which pin directly the way
  // clicking a pin does — but the card's own price/zip is already known
  // with zero guessing. Confirmed live via direct DOM inspection: Zillow
  // marks the pill it's currently highlighting with an "is-hovered" class,
  // right on hover — that's a direct, reliable read of Zillow's own
  // linkage, not an inference. Falls back to the popup-card search (for
  // click, in case a popup ever appears without carrying that class) only
  // if the hover class isn't found.
  function tryConfirmFromCard(card, pins) {
    const confirmedCard = { price: card.price, zip: card.zip, state: card.state, beds: card.beds };
    const commit = (pin) => {
      confirmedPinData.set(pin.el, confirmedCard);
      applyCashflowToPin(pin, confirmedCard);
    };

    const hoveredPill = document.querySelector(".property-pill.is-hovered");
    const pinByHover = hoveredPill && pins.find((p) => p.pill === hoveredPill);
    if (pinByHover) { commit(pinByHover); return; }

    const mapEl = CashCows.adapter.getMapViewportEl();
    if (!mapEl) return;
    const popup = CashCows.adapter.getCards().find((c) => mapEl.contains(c.el));
    // Guard against a stray popup from a DIFFERENT card's hover/click
    // landing in this timing window — only trust one that matches THIS
    // card's own already-known price.
    if (!popup || Math.abs(popup.price - card.price) > 50) return;
    const pin = pins.find((p) => p.el.contains(popup.el));
    if (pin) commit(pin);
  }

  // Hovering a card (not just clicking one) is enough to make Zillow apply
  // its own "is-hovered" highlight on the map — confirmed live, the pin
  // visibly "blows up" on hover already via wireCardHighlight below.
  // Wired separately from that function because this needs to run for
  // EVERY card, not just ones our own matching already resolved (the
  // whole point is confirming cards matching couldn't confidently place).
  // Short delay since a CSS class toggle applies near-instantly — nowhere
  // near as slow as waiting for a full popup card to mount.
  function wireCardClickCorrection(card, pins) {
    if (card.el._cashcowsClickWired) return;
    card.el._cashcowsClickWired = true;
    const confirm = () => setTimeout(() => tryConfirmFromCard(card, pins), 150);
    card.el.addEventListener("click", confirm, { passive: true });
    card.el.addEventListener("mouseenter", confirm, { passive: true });
  }

  function render(matches) {
    const seen = new Set();
    for (const { pin, card: rawCard } of matches) {
      // Confirmed click data always wins over whatever matching guessed.
      const card = confirmedPinData.get(pin.el) || rawCard;
      if (!applyCashflowToPin(pin, card)) continue;
      seen.add(pin.el);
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
    chip.innerHTML = matchedCount < pinCount
      ? `${CashCows.logoImg(26)} ${matchedCount} of ${pinCount} analyzed — zoom-in, scroll, or click on properties to analyze cashflows`
      : `${CashCows.logoImg(26)} ${matchedCount} of ${pinCount} analyzed`;
  }

  // matchPins() recomputes everything from scratch every cycle. With
  // several pins genuinely tied within price tolerance of the same card
  // (common in a dense, cheap market, and guaranteed for two listings that
  // share the exact same price), it can resolve a card to a DIFFERENT one
  // of those equally-valid candidate pins from one cycle to the next even
  // though nothing on screen actually changed — clicking a pin is a known
  // trigger for exactly one transient bad measurement cycle (see
  // lastKnownMatch below), which is enough to flip the guess. Once a card's
  // been paired with a specific pin, keep reusing that exact pairing as
  // long as it's still on screen and still a legitimate candidate, instead
  // of letting the matchers re-decide every time.
  const stickyCardToPin = new Map(); // card.el -> pin.el
  function stabilizeMatches(rawMatches, pins) {
    const pinByEl = new Map(pins.map((p) => [p.el, p]));
    const claimed = new Set();
    const out = [];
    const leftover = [];

    for (const m of rawMatches) {
      const stickyEl = stickyCardToPin.get(m.card.el);
      const stickyPin = stickyEl && pinByEl.get(stickyEl);
      if (stickyPin && !claimed.has(stickyPin) && Math.abs(stickyPin.priceApprox - m.card.price) <= PRICE_TOLERANCE) {
        out.push({ card: m.card, pin: stickyPin });
        claimed.add(stickyPin);
      } else {
        leftover.push(m);
      }
    }
    for (const m of leftover) {
      if (claimed.has(m.pin)) continue;
      out.push(m);
      claimed.add(m.pin);
      stickyCardToPin.set(m.card.el, m.pin.el);
    }
    return out;
  }

  // pin.el -> { pin, card, misses }. Carries a badge across a single cycle
  // where it didn't get freshly matched, before actually letting it go —
  // clicking a pin confirmed to cause exactly one transient bad cycle
  // (map/marker mid-transition means momentarily wrong measured positions,
  // which can push a tied-price group's calibrated match below confidence
  // for that cycle only), and reacting to that immediately is what caused
  // the flash back to a price pin. Two consecutive misses before dropping.
  const lastKnownMatch = new Map();

  // Above this many pins in view, badges get too sparse to be useful
  // anyway — confirmed live: 85 pins in view matched only 12, an
  // inconsistent-looking scatter rather than a real "scan the
  // neighborhood" experience, since phantom-tainted price tiers get
  // thrown out in bulk at this density (more pins means more chances two
  // different listings round to the same price, which is exactly what
  // stripPhantomTiers has to refuse to guess on). Rather than show that
  // confusing partial result, skip badging entirely above the threshold
  // and tell the user to zoom in instead. We can't read Zillow's actual
  // zoom level, so pin count in view is the practical stand-in — it's
  // what zoom level actually controls anyway.
  const DENSE_VIEW_PIN_THRESHOLD = 100;

  // Folds in any pin confirmed by a click that isn't already part of
  // `list` — covers a phantom-tainted or zoom-gated pin the user clicked
  // to check manually. render()/wireCardHighlight() already prefer
  // confirmedPinData over a matched card for anything that IS in `list`,
  // so this only needs to add what's missing, not override what's there.
  function withConfirmedPins(list, pins) {
    const covered = new Set(list.map((m) => m.pin.el));
    const extra = pins
      .filter((p) => confirmedPinData.has(p.el) && !covered.has(p.el))
      .map((p) => ({ pin: p, card: confirmedPinData.get(p.el) }));
    return [...list, ...extra];
  }

  function apply() {
    const pins = CashCows.adapter.getMapMarkers();
    if (!pins.length) return;
    const cards = CashCows.adapter.getCards();

    // Wired unconditionally, regardless of match confidence or the zoom
    // gate below — clicking any pin or card should be able to confirm it.
    for (const pin of pins) wireClickCorrection(pin);
    for (const card of cards) wireCardClickCorrection(card, pins);

    if (pins.length > DENSE_VIEW_PIN_THRESHOLD) {
      const toRender = withConfirmedPins([], pins);
      render(toRender); // clears any leftover badges except confirmed ones
      wireCardHighlight(toRender);
      updateChip(pins.length, toRender.length);
      return;
    }

    const freshMatches = stabilizeMatches(matchPins(pins, cards), pins);

    const freshEls = new Set(freshMatches.map((m) => m.pin.el));
    for (const m of freshMatches) lastKnownMatch.set(m.pin.el, { pin: m.pin, card: m.card, misses: 0 });

    const merged = freshMatches.slice();
    for (const [el, entry] of lastKnownMatch) {
      if (freshEls.has(el)) continue;
      entry.misses++;
      if (entry.misses > 1) { lastKnownMatch.delete(el); continue; }
      merged.push({ pin: entry.pin, card: entry.card });
    }

    // Dedup after merging the miss-grace carryover back in, not just on the
    // fresh matches — a card that flipped from pin A (now stale, carried
    // over for its 1-miss grace) to pin B (fresh this cycle) previously
    // meant BOTH got rendered simultaneously this cycle, since the earlier
    // dedup pass never saw them together.
    const toRender = withConfirmedPins(dedupeOverlaps(merged), pins);

    render(toRender);
    wireCardHighlight(toRender);
    // toRender, not freshMatches — freshMatches is only what the matching
    // algorithm itself resolved, but toRender also includes pins the user
    // confirmed by clicking/hovering. Counting just freshMatches undercounts
    // once any manual confirmations exist, since those pins are visibly
    // badged on screen but weren't reflected in the chip.
    updateChip(pins.length, toRender.length);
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
