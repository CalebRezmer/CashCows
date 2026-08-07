// CashCows entry point — routes by page type, survives Zillow's SPA navigation.
(() => {
  function run() {
    if (CashCows.adapter.isDetailPage()) {
      // Give Zillow's hydration a moment before parsing.
      setTimeout(() => CashCows.panel.inject(), 800);
    } else if (CashCows.adapter.isSearchPage()) {
      CashCows.badges.observe();
      CashCows.mapBadges.observe();
    }
  }

  // Zillow navigates without full page loads — watch the URL.
  let lastPath = location.pathname;
  setInterval(() => {
    if (location.pathname !== lastPath) {
      lastPath = location.pathname;
      document.getElementById("cashcows-host")?.remove();
      run();
    }
  }, 600);

  run();
  console.log("[CashCows] loaded. Run CashCows.debug() to inspect parsing.");
})();
