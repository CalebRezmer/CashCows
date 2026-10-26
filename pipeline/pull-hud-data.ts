/**
 * Pulls HUD Fair Market Rent data nationally and upserts it into
 * `payment_standards`, in two passes: a flat county-wide baseline (JSON
 * API), then real per-ZIP Advisory/mandated Small Area FMRs for ~600+
 * metro areas (HTML scraper — see the "Advisory Small Area FMR HTML
 * scraper" section below for why this exists as a second, separate data
 * source instead of just using the JSON API for everything). One-off/cron
 * script — not part of the Chrome extension bundle (see src/ +
 * manifest.json for that).
 *
 * ============================================================================
 * VERIFICATION STATUS (2026-08-07)
 * ============================================================================
 * Phase 1 (county JSON API): listStates(), listCounties(), and
 * parseFmrPayload() checked against real responses (Milwaukee County WI
 * fips 5507999999 standard, Cook County IL fips 1703199999 SAFMR) — field
 * names, the SAFMR-vs-standard detection, the fiscal year living in a
 * different spot depending on shape, and the bogus "MSA level" row mixed
 * into SAFMR ZIP arrays are all handled per what those two actually returned.
 *
 * Phase 2 (metro HTML scraper): fetchAdvisorySafmrHtml() and
 * parseSafmrHtmlTable() checked against real responses for Milwaukee-
 * Waukesha, WI MSA (non-mandated/advisory) and Chicago-Joliet-Naperville,
 * IL (mandated) — same row shape both times, real per-ZIP numbers in both
 * cases. isMandatorySafmr() checked against both too (smallarea_status
 * "1" for Chicago's county fips, absent for Milwaukee's).
 *
 * PHASE 1 IS OFF BY DEFAULT (--enable-phase1 to opt in). Verified live: it
 * unconditionally upserts a flat county-wide FMR row over whatever's
 * already at that (zip, beds, year) key — including real SAFMR data Phase 2
 * already wrote in a prior run. A full national run silently downgraded
 * already-good Chicago-area data mid-run before this was caught (Phase 1
 * processes states in ~FIPS order, reaching Illinois before the problem was
 * noticed). Needs a fix — check for and preserve an existing better-sourced
 * row instead of blindly overwriting it — before this should run by default
 * again, let alone on the automatic annual cron. Phase 2 (metro SAFMR
 * scraper) has run cleanly to completion multiple times and has no such
 * issue; it's the one safe to run unattended.
 *
 * fetchZipCountyCrosswalk()'s parsing of the USPS crosswalk API's query=All
 * response is separately unverified against the documented shape (the docs'
 * own field table and example JSON disagree with each other) — it did
 * return a plausible county count (3,233) live, but hasn't been checked
 * row-by-row.
 * ============================================================================
 */

import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url)); // fileURLToPath handles Windows paths correctly (import.meta.url is a file:// URL, not a plain path)

// ---- Config ----

const HUD_API_BASE = "https://www.huduser.gov/hudapi/public/fmr";
const REQUEST_DELAY_MS = 300; // be polite to HUD's rate limit
// 5BR/6BR aren't returned by the HUD API (it tops out at 4BR). This is the
// extrapolation multiplier applied per additional bedroom beyond 4BR.
// SPEC FLAG: verify this against a couple of known PHA tables (e.g. HACM's)
// to calibrate the real multiplier before trusting the extrapolated values —
// +15%/bedroom is a common convention, not a confirmed HACM figure.
const EXTRA_BEDROOM_MULTIPLIER = 1.15;

const args = parseArgs(process.argv.slice(2));
const DEBUG_SAMPLE = process.env.DEBUG_SAMPLE === "1";
const ONLY_STATE = args.state; // e.g. --state=WI, for testing against one state first
const ONLY_METRO = args.metro; // e.g. --metro=Milwaukee, substring match against metro names, for testing one metro's SAFMR scrape first
const SAFMR_METRO_CODES_PATH = args["metro-codes"] || join(SCRIPT_DIR, "safmr-metro-codes.json");

// HUD fiscal years start Oct 1 and are named for the year they END in —
// FMRs effective Oct 1, 2026 are FY2027. getFullYear() alone would keep
// re-pulling last year's data on the annual Oct 2 cron. Override via
// --year= to pull a specific fiscal year.
function currentFiscalYear(now = new Date()): number {
  return now.getUTCMonth() >= 9 ? now.getUTCFullYear() + 1 : now.getUTCFullYear();
}
const CURRENT_FISCAL_YEAR = args.year ? Number(args.year) : currentFiscalYear();
if (!Number.isInteger(CURRENT_FISCAL_YEAR) || CURRENT_FISCAL_YEAR < 2000) {
  console.error(`Invalid --year: ${args.year}`);
  process.exit(1);
}

function parseArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const a of argv) {
    const m = a.match(/^--([^=]+)=(.*)$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(`Missing required env var: ${name}`);
    process.exit(1);
  }
  return v;
}

const HUD_API_TOKEN = requireEnv("HUD_API_TOKEN");
const SUPABASE_URL = requireEnv("SUPABASE_URL");
const SUPABASE_SERVICE_ROLE_KEY = requireEnv("SUPABASE_SERVICE_ROLE_KEY");
// Phase 1 (flat county baseline) is opt-IN, not opt-out: it unconditionally
// upserts a flat FMR row over whatever's already at that (zip, beds, year)
// key, including real SAFMR data Phase 2 already wrote in a prior run —
// verified live, it silently downgraded already-good metro data mid-run
// (Illinois/Chicago) before this was caught. Until Phase 1 is fixed to
// check for and preserve better existing data instead of blindly
// overwriting it, it should never run by default — pass --enable-phase1
// to opt in deliberately, e.g.
// `npx tsx pull-hud-data.ts --enable-phase1 --state=WI`.
const ENABLE_PHASE1 = process.argv.includes("--enable-phase1");

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

// ---- ZIP <-> county crosswalk ----
//
// HUD only returns one FMR per COUNTY for non-SAFMR areas — every ZIP in
// that county shares the same number, so we need a ZIP-to-county map to
// expand "this county costs $X" into "these 40 ZIPs cost $X". Pulled live
// from HUD's own USPS ZIP-county crosswalk API (same account/token as the
// FMR API — a separate base URL, not a downloaded file) rather than a
// static file that would need re-downloading quarterly:
//   https://www.huduser.gov/portal/dataset/uspszip-api.html
//
// SPEC FLAG: the documented response shape is inconsistent between the doc
// page's field table and its own example JSON (nested under "data" one way
// for a single-ZIP query, described flatter for type/query=All) — parsing
// below is written defensively (tries a few likely field names) but has
// NOT been verified against a real query=All response. Test with a single
// state first (type=2&query=WI) and sanity-check the shape before trusting
// a full Phase 1 run.
//
// Also non-obvious: the crosswalk API returns standard 5-digit Census
// county GEOIDs (e.g. "55079" for Milwaukee County, WI), but HUD's FMR API
// (listCounties()) uses its own 10-digit county entity-id format instead
// ("5507999999" — verified live, see header comment). The pattern is
// <5-digit county GEOID> + "99999", so keys are converted to that format
// here specifically so countyToZips.get(county.fips_code) — using
// fips_code straight from listCounties() — matches without needing to
// touch Phase 1's loop at all.

const USPS_CROSSWALK_API_BASE = "https://www.huduser.gov/hudapi/public/usps";

async function fetchZipCountyCrosswalk(): Promise<Map<string, string[]>> {
  const res = await fetch(`${USPS_CROSSWALK_API_BASE}?type=2&query=All`, {
    headers: { Authorization: `Bearer ${HUD_API_TOKEN}` }
  });
  if (!res.ok) {
    throw new Error(`USPS crosswalk API -> ${res.status} ${res.statusText}`);
  }
  const data = await res.json();
  // Defensive unwrap — try the documented shapes in order.
  const results: any[] = data?.data?.results ?? data?.data?.[0]?.results ?? data?.results ?? [];
  if (!results.length) {
    throw new Error(`USPS crosswalk API returned no results — response shape may not match what fetchZipCountyCrosswalk() expects: ${JSON.stringify(data).slice(0, 500)}`);
  }

  const countyToZips = new Map<string, string[]>();
  for (const row of results) {
    const zip: string | undefined = row.zip ?? row.ZIP;
    const countyGeoid: string | undefined = row.county ?? row.geoid ?? row.COUNTY;
    if (!zip || !countyGeoid) continue;
    const hudEntityId = `${countyGeoid}99999`;
    if (!countyToZips.has(hudEntityId)) countyToZips.set(hudEntityId, []);
    const zips = countyToZips.get(hudEntityId)!;
    if (!zips.includes(zip)) zips.push(zip);
  }
  return countyToZips;
}

// ---- HUD API ----

const MAX_RETRY_ATTEMPTS = 4;
const RETRY_BASE_DELAY_MS = 2000; // doubles per attempt: 2s, 4s, 8s, 16s

// Retries on 429 (verified live against Wisconsin's county loop — 300ms
// between requests wasn't enough for sustained load on /data/{fips};
// 11 of 72 counties failed with 429 before this existed). Respects
// Retry-After when HUD sends one, otherwise falls back to exponential
// backoff. Every caller (listStates, listCounties, isMandatorySafmr) goes
// through this, so the fix applies everywhere at once.
async function hudFetch(path: string, attempt = 1): Promise<any> {
  const res = await fetch(`${HUD_API_BASE}${path}`, {
    headers: { Authorization: `Bearer ${HUD_API_TOKEN}` }
  });
  if (res.status === 429 && attempt <= MAX_RETRY_ATTEMPTS) {
    // Verified live: under sustained load HUD sends "Retry-After: 0" rather
    // than omitting the header — the string "0" is truthy in JS, so a naive
    // `retryAfterHeader ? ... : ...` check trusted it and retried instantly
    // with zero backoff, which just fed straight back into another 429
    // (near-wall-to-wall 429s across a whole state, not the occasional
    // one this was designed for). Only trust a Retry-After that's actually
    // a positive number; anything else falls back to real backoff.
    const retryAfterHeader = Number(res.headers.get("Retry-After"));
    const waitMs = retryAfterHeader > 0 ? retryAfterHeader * 1000 : RETRY_BASE_DELAY_MS * 2 ** (attempt - 1);
    console.warn(`HUD API ${path} -> 429, retrying in ${waitMs}ms (attempt ${attempt}/${MAX_RETRY_ATTEMPTS})`);
    await sleep(waitMs);
    return hudFetch(path, attempt + 1);
  }
  if (!res.ok) {
    throw new Error(`HUD API ${path} -> ${res.status} ${res.statusText}`);
  }
  return res.json();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function listStates(): Promise<Array<{ state_code: string; state_name: string }>> {
  const data = await hudFetch("/listStates");
  // SPEC FLAG: verify field names (state_code/state_name) against the real response.
  return Array.isArray(data) ? data : data.data ?? [];
}

async function listCounties(stateCode: string): Promise<Array<{ fips_code: string; county_name: string }>> {
  const data = await hudFetch(`/listCounties/${stateCode}`);
  // SPEC FLAG: verify field names (fips_code/county_name) against the real response.
  return Array.isArray(data) ? data : data.data ?? [];
}

interface ParsedFmr {
  fiscalYear: number;
  isSmallArea: boolean;
  // Either one row per ZIP (SAFMR) or a single county-wide row (standard FMR).
  rows: Array<{ zip: string | null; rents: Record<number, number> }>;
}

// Parses whatever `data/{entityid}` returns into a normalized shape.
// VERIFIED against live responses (2026-08-07, Milwaukee County WI fips
// 5507999999 for standard, Cook County IL fips 1703199999 for SAFMR):
//
//  - Standard (non-SAFMR): { data: { ..., basicdata: { Efficiency, One-Bedroom,
//    ..., Four-Bedroom, year } } } — basicdata is a single OBJECT, and the
//    fiscal year is nested INSIDE it, not at the top level.
//  - SAFMR: { data: { ..., smallarea_status: "1", year, basicdata: [ {
//    zip_code: "MSA level", ... }, { zip_code: "60002", ... }, ... ] } } —
//    basicdata is an ARRAY of per-ZIP entries, fiscal year IS at the top
//    level here (opposite of the standard case), and the array's first
//    entry is a bogus "MSA level" summary row, not a real ZIP — filtered
//    out below via a 5-digit-ZIP check.
function parseFmrPayload(raw: any): ParsedFmr {
  const body = raw?.data ?? raw;
  const basicdata = body?.basicdata;
  const isSmallArea = body?.smallarea_status === "1" || (Array.isArray(basicdata) && basicdata.length > 0);

  const bedroomKeys: Array<[number, string[]]> = [
    [0, ["Efficiency"]],
    [1, ["One-Bedroom"]],
    [2, ["Two-Bedroom"]],
    [3, ["Three-Bedroom"]],
    [4, ["Four-Bedroom"]]
  ];

  function extractRents(entry: any): Record<number, number> {
    const rents: Record<number, number> = {};
    for (const [beds, keys] of bedroomKeys) {
      for (const k of keys) {
        if (entry[k] != null) {
          const n = Number(String(entry[k]).replace(/[^0-9.]/g, ""));
          if (Number.isFinite(n) && n > 0) rents[beds] = Math.round(n);
          break;
        }
      }
    }
    return rents;
  }

  if (isSmallArea && Array.isArray(basicdata)) {
    const fiscalYear = Number(body?.year ?? CURRENT_FISCAL_YEAR);
    const zipRows = basicdata.filter((entry: any) => /^\d{5}$/.test(String(entry?.zip_code ?? "").trim()));
    return {
      fiscalYear,
      isSmallArea: true,
      rows: zipRows.map((entry: any) => ({
        zip: String(entry.zip_code).trim(),
        rents: extractRents(entry)
      }))
    };
  }

  // Standard county/metro FMR: one set of numbers for the whole entity,
  // fiscal year nested inside basicdata rather than at the top level.
  const entry = Array.isArray(basicdata) ? basicdata[0] : basicdata ?? body;
  const fiscalYear = Number(entry?.year ?? body?.year ?? CURRENT_FISCAL_YEAR);
  return {
    fiscalYear,
    isSmallArea: false,
    rows: [{ zip: null, rents: extractRents(entry) }]
  };
}

function extrapolateBedrooms(rents: Record<number, number>): Record<number, number> {
  const out = { ...rents };
  const base4 = out[4];
  if (base4 != null) {
    if (out[5] == null) out[5] = Math.round(base4 * EXTRA_BEDROOM_MULTIPLIER);
    if (out[6] == null) out[6] = Math.round(out[5] * EXTRA_BEDROOM_MULTIPLIER);
  }
  return out;
}

// ---- Advisory Small Area FMR HTML scraper ----
//
// The county-fips JSON API above only returns real per-ZIP data for the
// (relatively few) metros where SAFMR is legally mandated — everywhere
// else it collapses to one flat number for the whole county, which is a
// poor approximation given how much rent actually varies ZIP to ZIP.
// VERIFIED live (2026-08-07): HUD separately publishes "Advisory Small
// Area FMRs" — the same per-ZIP calculation, just not legally binding —
// for ~600+ metro areas nationally (mandated and non-mandated alike),
// through an older, undocumented HTML lookup tool rather than the JSON
// API. No session/cookies needed, just a browser-like User-Agent and a
// matching Referer header; without those it silently returns an empty
// response rather than an error.
//
// This is 100% legitimate HUD data (same agency, same methodology) —
// "Advisory" means "not legally required for this metro's PHA to use,"
// not "unofficial." The JSON API's smallarea_status flag is kept as the
// signal for which label applies (see isMandatorySafmr below).
// HUD's path is per fiscal year (FY2026_code/2026summary_sa.odn, etc.) —
// built from CURRENT_FISCAL_YEAR so the annual cron follows along. If HUD
// ever changes the scheme, the "Small Area FMRs" check below fails loudly.
const SAFMR_HTML_URL = `https://www.huduser.gov/portal/datasets/fmr/fmrs/FY${CURRENT_FISCAL_YEAR}_code/${CURRENT_FISCAL_YEAR}summary_sa.odn`;
const SAFMR_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

function loadMetroCodes(path: string): Record<string, string> {
  const raw = JSON.parse(readFileSync(path, "utf8"));
  return raw.metros;
}

async function fetchAdvisorySafmrHtml(metroCode: string, year: number): Promise<string> {
  const res = await fetch(SAFMR_HTML_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "Referer": SAFMR_HTML_URL,
      "User-Agent": SAFMR_USER_AGENT
    },
    body: `metro_code=${encodeURIComponent(metroCode)}&year=${year}`
  });
  if (!res.ok) throw new Error(`SAFMR HTML lookup ${metroCode} -> ${res.status}`);
  const text = await res.text();
  if (!text.includes("Small Area FMRs")) throw new Error(`SAFMR HTML lookup ${metroCode} returned an unexpected/empty page`);
  return text;
}

// Parses rows shaped like:
//   <TH scope="row"><A HREF="...">53002</A></TH><TD>$860</TD><TD>$960</TD>
//   <TD>$1,140</TD><TD>$1,410</TD><TD>$1,540</TD>
// VERIFIED against real responses for Milwaukee-Waukesha, WI MSA and
// Chicago-Joliet-Naperville, IL (a mandated SAFMR area) — same shape both times.
function parseSafmrHtmlTable(html: string): Array<{ zip: string; rents: Record<number, number> }> {
  const rows: Array<{ zip: string; rents: Record<number, number> }> = [];
  const rowRegex = /<TH scope="row">[\s\S]*?>(\d{5})<\/A><\/TH>\s*((?:<TD>[^<]*<\/TD>\s*){5})/gi;
  let match: RegExpExecArray | null;
  while ((match = rowRegex.exec(html))) {
    const zip = match[1];
    const cells = [...match[2].matchAll(/<TD>([^<]*)<\/TD>/gi)].map((c) => c[1]);
    if (cells.length < 5) continue;
    const rents: Record<number, number> = {};
    [0, 1, 2, 3, 4].forEach((beds, i) => {
      const n = Number(cells[i].replace(/[^0-9.]/g, ""));
      if (Number.isFinite(n) && n > 0) rents[beds] = Math.round(n);
    });
    rows.push({ zip, rents });
  }
  return rows;
}

// Whether SAFMR is legally mandated for this metro (vs merely advisory) —
// checked via the JSON API's smallarea_status flag, confirmed live: "1"
// for a mandated area (Cook County, IL), absent entirely for a non-
// mandated one (Milwaukee) — even though the HTML scraper above returns
// real per-ZIP numbers for both cases uniformly. If the check itself
// fails, default to false (don't claim something's mandatory on a guess).
async function isMandatorySafmr(metroCode: string): Promise<boolean> {
  try {
    const raw = await hudFetch(`/data/${metroCode}?year=${CURRENT_FISCAL_YEAR}`);
    const body = raw?.data ?? raw;
    return body?.smallarea_status === "1";
  } catch {
    return false;
  }
}

// ---- Main ----
//
// Two passes, in order: county-wide FMRs first (a flat baseline for every
// ZIP, from the JSON API), then metro Advisory/mandated SAFMRs second
// (real per-ZIP granularity, from the HTML scraper). Both upsert into the
// same table/unique-constraint, so the second pass's more accurate numbers
// overwrite the first pass's flat baseline for any ZIP covered by both —
// ZIPs outside any metro (rural, non-SAFMR-covered) simply keep the flat
// county number, since that's the only data that exists for them.

async function main() {
  console.log(`CashCows HUD pull starting (fiscal year ${CURRENT_FISCAL_YEAR})${DEBUG_SAMPLE ? " [DEBUG_SAMPLE mode]" : ""}`);

  let zipsWritten = 0;
  let countiesProcessed = 0;
  let errors = 0;
  const rowBuffer: Array<{
    zip_code: string;
    bedroom_size: number;
    payment_standard: number;
    fiscal_year: number;
    source: string;
  }> = [];

  // ---- Phase 1: flat county-wide baseline (JSON API) ----
  if (!ENABLE_PHASE1) {
    console.log("Phase 1 (flat county baseline) is off by default — pass --enable-phase1 to opt in. Only Phase 2 (metro SAFMR scraper) will run.");
  } else {
  const countyToZips = await fetchZipCountyCrosswalk();
  console.log(`Loaded crosswalk: ${countyToZips.size} counties`);

  let states = await listStates();
  if (ONLY_STATE) states = states.filter((s) => s.state_code === ONLY_STATE);
  if (!states.length) {
    console.error("No states to process (check --state= filter or listStates() response shape).");
    process.exit(1);
  }

  for (const state of states) {
    let counties: Array<{ fips_code: string; county_name: string }>;
    try {
      counties = await listCounties(state.state_code);
    } catch (err) {
      console.error(`listCounties(${state.state_code}) failed:`, err);
      errors++;
      continue;
    }
    await sleep(REQUEST_DELAY_MS);

    for (const county of counties) {
      let raw: any;
      try {
        raw = await hudFetch(`/data/${county.fips_code}?year=${CURRENT_FISCAL_YEAR}`);
      } catch (err) {
        console.error(`data/${county.fips_code} (${county.county_name}, ${state.state_code}) failed:`, err);
        errors++;
        await sleep(REQUEST_DELAY_MS);
        continue;
      }

      if (DEBUG_SAMPLE) {
        console.log(`\n--- Sample raw response: ${state.state_code} / ${county.county_name} (${county.fips_code}) ---`);
        console.log(JSON.stringify(raw, null, 2));
        console.log("--- End sample. Re-run without DEBUG_SAMPLE=1 once field names are confirmed. ---");
        return;
      }

      let parsed: ParsedFmr;
      try {
        parsed = parseFmrPayload(raw);
      } catch (err) {
        console.error(`Failed to parse response for ${county.fips_code}:`, err);
        errors++;
        await sleep(REQUEST_DELAY_MS);
        continue;
      }

      for (const row of parsed.rows) {
        const rents = extrapolateBedrooms(row.rents);
        // isSmallArea true here means the JSON API itself returned real
        // per-ZIP data for this entity, which only happens for mandated
        // SAFMR areas (see parseFmrPayload) — matches Phase 2's taxonomy.
        const source = parsed.isSmallArea ? "hud_safmr_mandatory" : "hud_fmr_county";
        const zipsForRow = row.zip ? [row.zip] : countyToZips.get(county.fips_code) ?? [];

        if (!zipsForRow.length) {
          // No ZIP data at all for this county — nothing we can key this to.
          continue;
        }

        for (const zip of zipsForRow) {
          for (const [beds, amount] of Object.entries(rents)) {
            rowBuffer.push({
              zip_code: zip,
              bedroom_size: Number(beds),
              payment_standard: amount,
              fiscal_year: parsed.fiscalYear,
              source
            });
          }
          zipsWritten++;
        }
      }

      countiesProcessed++;

      // Flush periodically so one crash doesn't lose the whole run.
      if (rowBuffer.length >= 500) {
        errors += await flush(rowBuffer);
      }

      await sleep(REQUEST_DELAY_MS);
    }
  }

  errors += await flush(rowBuffer);
  console.log(`Phase 1 (county baseline) done. Counties processed: ${countiesProcessed}, ZIPs written: ${zipsWritten}, errors: ${errors}`);
  }

  // ---- Phase 2: real per-ZIP Advisory/mandated SAFMR (HTML scraper) ----
  let metroZipsWritten = 0;
  let metrosProcessed = 0;
  let metroErrors = 0;

  const metroCodes = loadMetroCodes(SAFMR_METRO_CODES_PATH);
  let metroEntries = Object.entries(metroCodes);
  if (ONLY_METRO) metroEntries = metroEntries.filter(([name]) => name.toLowerCase().includes(ONLY_METRO.toLowerCase()));
  console.log(`\nPhase 2 starting: ${metroEntries.length} metro areas to scrape.`);

  for (const [metroName, metroCode] of metroEntries) {
    let html: string;
    try {
      html = await fetchAdvisorySafmrHtml(metroCode, CURRENT_FISCAL_YEAR);
    } catch (err) {
      console.error(`SAFMR HTML fetch failed for ${metroName} (${metroCode}):`, err);
      metroErrors++;
      await sleep(REQUEST_DELAY_MS);
      continue;
    }

    const zipRows = parseSafmrHtmlTable(html);
    if (!zipRows.length) {
      console.error(`No ZIP rows parsed for ${metroName} (${metroCode}) — page shape may have changed.`);
      metroErrors++;
      await sleep(REQUEST_DELAY_MS);
      continue;
    }

    await sleep(REQUEST_DELAY_MS);
    const mandated = await isMandatorySafmr(metroCode);
    const source = mandated ? "hud_safmr_mandatory" : "hud_safmr_advisory";

    for (const row of zipRows) {
      const rents = extrapolateBedrooms(row.rents);
      for (const [beds, amount] of Object.entries(rents)) {
        rowBuffer.push({
          zip_code: row.zip,
          bedroom_size: Number(beds),
          payment_standard: amount,
          fiscal_year: CURRENT_FISCAL_YEAR,
          source
        });
      }
      metroZipsWritten++;
    }

    metrosProcessed++;
    if (rowBuffer.length >= 500) metroErrors += await flush(rowBuffer);
    await sleep(REQUEST_DELAY_MS);
  }

  metroErrors += await flush(rowBuffer);

  console.log(
    `\nDone. Phase 1: ${countiesProcessed} counties, ${zipsWritten} ZIPs, ${errors} errors. ` +
    `Phase 2: ${metrosProcessed} metros, ${metroZipsWritten} ZIPs, ${metroErrors} errors.`
  );
  if (errors > 0 || metroErrors > 0) process.exitCode = 1;
}

// Returns the number of rows that failed to write, so callers can fold it
// into their own error counts — silently swallowing a write failure here
// once let a run report "0 errors" while thousands of rows never made it
// into Supabase.
async function flush(buffer: Array<any>): Promise<number> {
  if (!buffer.length) return 0;
  const raw = buffer.splice(0, buffer.length);

  // A single upsert command can't apply ON CONFLICT DO UPDATE to the same
  // target row twice, so if the same (zip, beds, year) shows up more than
  // once in this batch — e.g. a ZIP that legitimately appears in more than
  // one scraped metro area, near an HUD metro-boundary overlap — Postgres
  // rejects the WHOLE batch, not just the duplicate. Dedupe first, keeping
  // whichever value was seen last.
  const dedupMap = new Map<string, any>();
  for (const row of raw) dedupMap.set(`${row.zip_code}|${row.bedroom_size}|${row.fiscal_year}`, row);
  const batch = Array.from(dedupMap.values());

  const { error } = await supabase
    .from("payment_standards")
    .upsert(batch, { onConflict: "zip_code,bedroom_size,fiscal_year" });
  if (error) {
    console.error(`Supabase upsert failed for a batch of ${batch.length} rows:`, error);
    return batch.length;
  }
  return 0;
}

main().catch((err) => {
  console.error("Pipeline failed:", err);
  process.exit(1);
});
