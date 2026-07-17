# CashCows v0.1 — Section 8 Deal Finder for Zillow (MVP skeleton)

## Load it (2 minutes)
1. Unzip this folder somewhere permanent.
2. Chrome → `chrome://extensions` → toggle **Developer mode** (top right).
3. **Load unpacked** → select the `cashcows` folder.
4. Open any Zillow listing in Milwaukee. A CashCows card should appear near the
   price (or a fixed card top-right if the anchor wasn't found).
5. Open a Zillow search results page → cow badges should appear on cards.

## What works out of the box
- Engine: payment standard − utilities, min() against rent Zestimate, verdict
  taxonomy (CONVERGED / MARKET-BOUND / VOUCHER TRAP / NO COMP), full expense
  stack, cash flow rounded to $5.
- Manual-entry fallback: if parsing fails, the panel asks for price/ZIP/beds
  and runs anyway — so you can verify the UI on day one regardless.
- HACM 2026 base standards + partial exception ZIPs (Milwaukee).

## What will need your DevTools recon (expected)
`src/adapter.js` is the ONLY file that touches Zillow's structure, and its
selectors/JSON scan are best-effort guesses against a site I can't see live.
When something doesn't parse:

1. On the listing page, open DevTools console → run `CashCows.debug()`.
   It prints what the adapter found (or didn't).
2. If detail parsing failed: DevTools → Elements → search (`Ctrl+F`) for
   `rentZestimate` inside `<script>` tags. Copy the surrounding JSON structure
   and paste it into your AI session — ask it to update `scanEmbeddedJSON()` /
   `getDetail()` in `adapter.js` against the real sample.
3. If badges don't appear: right-click a property card → Inspect → copy the
   card's outer HTML → same drill for `CARD_SELECTORS` and `getCards()`.
4. Reload the extension (`chrome://extensions` → refresh icon) and retest.

That loop is the whole hard part of this project. Everything else is math.

## Before anyone else uses it
- Encode the FULL HACM exception table (`src/data.js`) from the PDF.
- Replace the utility allowance placeholder with HACM's actual schedule.
- Add SAFMR fallback for non-Milwaukee ZIPs (currently HACM base everywhere —
  wrong outside Milwaukee; fine for your own use).
- Sanity-check verdicts against the three known properties:
  53209/3BR/$1765 → VOUCHER TRAP · 53216/3BR/$1100 → MARKET-BOUND ·
  53216/3BR/$1510 → CONVERGED.
