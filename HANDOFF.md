# CashCows — Handoff Brief for Claude Code

Read this plus README.md before touching anything.

## What this is
Chrome extension (MV3) that analyzes Zillow listings for Section 8 rental
investors. Shows cash-flow verdicts on listing detail pages (panel) and search
result cards (cow badges). Milwaukee is the launch market; the developer
(Caleb) is also using it to find his own first rental.

## Architecture (do not violate)
- `src/engine.js` — pure math, ZERO DOM. Never import page logic here.
- `src/adapter.js` — the ONLY file that touches Zillow's structure. All
  selector/parsing fixes happen here and only here.
- `src/data.js` — HACM payment standards (PARTIAL — full PDF needs encoding),
  utility allowance placeholder ($120 + $40×BR), finance/expense defaults.
- `src/panel.js` — Shadow DOM detail card. `src/badges.js` — search card
  badges. `src/content.js` — router + SPA nav watcher.

## Core rent model (the product's whole point — protect it)
rent = min(paymentStandard(zip, br) − utilityAllowance(br), rentZestimate)
Verdicts: VOUCHER TRAP (market > ceiling) / CONVERGED (≈) / MARKET-BOUND
(standard >> market; rent reasonableness binds) / NO COMP (no zestimate).
Badges use ceiling only (card data is thin) and are labeled "est."
Never let the panel show ceiling-only rent when a zestimate exists.

## Regression tests (must always pass — run via node like the smoke test)
1. zip 53209, 3BR, zestimate 1765 → VOUCHER TRAP, rent 1572
2. zip 53216, 3BR, zestimate 1100 → MARKET-BOUND, rent 1100
3. zip 53216, 3BR, zestimate 1510 → CONVERGED, rent 1510

## Current state (verified on live Zillow, July 2026)
WORKING: extension loads; detail-page deep-scan finds price/beds/zip
(e.g. {price:105000, beds:3, zip:'53206'}); panel renders; engine correct.
BROKEN/UNVERIFIED:
- rentZestimate: null on detail pages. Suspect deepFind returns first
  price+beds object and never reaches the zestimate blob. Planned fix: a
  deepFindKey(obj, "rentZestimate") hunt across ALL embedded JSON scripts;
  same for "taxAnnualAmount" (→ /12 for monthly).
- Search cards: getCards() returns 0. Old data-test selectors are dead. An
  anchor-based rewrite (find a[href*="/homedetails/"], closest() container,
  ZIP from URL slug /-(\d{5})\/\d+_zpid/) was drafted but is unverified —
  possibly never applied. ALSO: the deep-scan finds listing JSON even on
  search pages, so a JSON-first badge route (parse results array, match cards
  by zpid in hrefs) is likely MORE robust than DOM text parsing. Prefer it.

## Recon workflow (the key trick)
Caleb saves the live Zillow page (Ctrl+S, "Webpage, Complete") into ./recon/.
You then read the actual HTML + embedded JSON from disk and write parsers
against ground truth. Ask him for a saved detail page AND a saved search page
before guessing at any selector.

## Immediate task list
1. git init + commit current state before any changes.
2. From saved pages: fix rentZestimate + taxes extraction (detail), then
   card/badge discovery (search). Re-verify with Caleb's live debug()
   (console context must be set to the CashCows extension, not "top").
3. Keep regression tests green after every change.
4. Later: full HACM exception table + real utility allowance schedule from
   PDFs Caleb provides; SAFMR fallback for non-Milwaukee ZIPs.

## Constraints
Read-only toward Zillow: parse only what the user's page already loaded.
No background fetches of listing pages, no automation, no backend. All data
bundled. Panel must always keep the manual-entry fallback and the
"estimates only — verify" disclaimer.
