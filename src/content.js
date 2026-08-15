// CashCows entry point — routes by page type, survives Zillow's SPA navigation.
(() => {
  // isSearchPage() now falls back to DOM presence (map/cards) for URL
  // shapes the fixed pattern list doesn't cover, so it can come back false
  // for a moment on a fresh navigation before that DOM exists yet — retry
  // every tick until something actually starts, not just on URL change,
  // so a same-URL hydration delay doesn't strand the page unbadged forever.
  let started = false;

  function run() {
    if (CashCows.adapter.isDetailPage()) {
      started = true;
      // Give Zillow's hydration a moment before parsing.
      setTimeout(() => CashCows.panel.inject(), 800);
    } else if (CashCows.adapter.isSearchPage()) {
      started = true;
      CashCows.badges.observe();
      CashCows.mapBadges.observe();
    }
  }

  // Zillow navigates without full page loads — watch the URL.
  let lastPath = location.pathname;
  setInterval(() => {
    if (location.pathname !== lastPath) {
      lastPath = location.pathname;
      started = false;
      document.getElementById("cashcows-host")?.remove();
    }
    if (!started) run();
    // A drawn boundary degrades badge matching (map can plot far more pins
    // than the results list ever loads) — auto-clear it on search pages so
    // badges stay reliable without the user having to remember to do it.
    if (CashCows.adapter.isSearchPage()) CashCows.adapter.removeBoundaryIfPresent();
  }, 600);

  run();
  console.log("[CashCows] loaded. Run CashCows.debug() to inspect parsing.");
})();
