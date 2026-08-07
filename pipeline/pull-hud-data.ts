/**
 * Pulls HUD Fair Market Rent / Small Area FMR data nationally by county and
 * upserts it into `payment_standards`. One-off/cron script — not part of
 * the Chrome extension bundle (see src/ + manifest.json for that).
 *
 * ============================================================================
 * CAVEAT — READ BEFORE RUNNING A FULL NATIONAL PULL
 * ============================================================================
 * The response field names below (STATE_LIST_FIELDS, COUNTY_LIST_FIELDS,
 * parseFmrPayload) are written from the HUD USER FMR API's documented/
 * typical shape, but this has NOT been verified against a live response —
 * there was no API token available to test against while writing this.
 * Before trusting a full run:
 *
 *   1. Get your HUD_API_TOKEN (sign up at huduser.gov, generate a token).
 *   2. Run with DEBUG_SAMPLE=1 and a single state, e.g.:
 *        DEBUG_SAMPLE=1 HUD_API_TOKEN=... node --experimental-strip-types \
 *          pull-hud-data.ts --state=WI
 *      This dumps the raw JSON for the first state/county/data call instead
 *      of writing anything, so you can confirm the field names match.
 *   3. Adjust parseFmrPayload()/the list endpoints' field names if they
 *      don't, then run for real.
 * ============================================================================
 */

import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";

// ---- Config ----

const HUD_API_BASE = "https://www.huduser.gov/hudapi/public/fmr";
const REQUEST_DELAY_MS = 300; // be polite to HUD's rate limit
const CURRENT_FISCAL_YEAR = new Date().getFullYear(); // HUD FMRs are effective each Oct 1 — override via --year= if pulling a specific year

// 5BR/6BR aren't returned by the HUD API (it tops out at 4BR). This is the
// extrapolation multiplier applied per additional bedroom beyond 4BR.
// SPEC FLAG: verify this against a couple of known PHA tables (e.g. HACM's)
// to calibrate the real multiplier before trusting the extrapolated values —
// +15%/bedroom is a common convention, not a confirmed HACM figure.
const EXTRA_BEDROOM_MULTIPLIER = 1.15;

const args = parseArgs(process.argv.slice(2));
const DEBUG_SAMPLE = process.env.DEBUG_SAMPLE === "1";
const ONLY_STATE = args.state; // e.g. --state=WI, for testing against one state first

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
const ZIP_COUNTY_CROSSWALK_PATH = requireEnv("ZIP_COUNTY_CROSSWALK_PATH");

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

// ---- ZIP <-> county crosswalk ----
//
// HUD only returns one FMR per COUNTY for non-SAFMR areas — every ZIP in
// that county shares the same number, so we need a ZIP-to-county map to
// expand "this county costs $X" into "these 40 ZIPs cost $X". Download
// HUD's own crosswalk file from:
//   https://www.huduser.gov/portal/datasets/usps_crosswalk.html
// (the "ZIP-COUNTY" file). Column names vary by release, so this looks for
// header columns containing "zip" and "county" case-insensitively — verify
// against the actual downloaded file if this doesn't find the right ones.

function loadCrosswalk(path: string): Map<string, string[]> {
  const text = readFileSync(path, "utf8");
  const lines = text.split(/\r?\n/).filter(Boolean);
  if (!lines.length) throw new Error(`Crosswalk file is empty: ${path}`);

  const header = lines[0].split(",").map((h) => h.trim().replace(/^"|"$/g, ""));
  const zipIdx = header.findIndex((h) => /zip/i.test(h));
  const countyIdx = header.findIndex((h) => /county/i.test(h));
  if (zipIdx === -1 || countyIdx === -1) {
    throw new Error(
      `Couldn't find ZIP/county columns in crosswalk header: ${header.join(", ")}. ` +
      `Update the column-matching regex in loadCrosswalk() to match this file's actual headers.`
    );
  }

  const countyToZips = new Map<string, string[]>();
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(",").map((c) => c.trim().replace(/^"|"$/g, ""));
    const zip = cols[zipIdx];
    const countyFips = cols[countyIdx];
    if (!zip || !countyFips) continue;
    if (!countyToZips.has(countyFips)) countyToZips.set(countyFips, []);
    const zips = countyToZips.get(countyFips)!;
    if (!zips.includes(zip)) zips.push(zip);
  }
  return countyToZips;
}

// ---- HUD API ----

async function hudFetch(path: string): Promise<any> {
  const res = await fetch(`${HUD_API_BASE}${path}`, {
    headers: { Authorization: `Bearer ${HUD_API_TOKEN}` }
  });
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

// Parses whatever `data/{entityid}` returns into a normalized shape. HUD's
// SAFMR responses nest per-ZIP entries; standard county/metro FMRs return a
// single set of 0-4BR numbers for the whole entity. Field names here
// (basicdata, Zip Code / zip_code, Efficiency/One-Bedroom/etc. or "40th"
// style keys) are a best-effort guess at the documented shape — confirm
// with DEBUG_SAMPLE=1 before trusting this.
function parseFmrPayload(raw: any): ParsedFmr {
  const body = raw?.data ?? raw;
  const fiscalYear = Number(body?.year ?? body?.fmr_year ?? CURRENT_FISCAL_YEAR);
  const basicdata = body?.basicdata;

  const bedroomKeys: Array<[number, string[]]> = [
    [0, ["Efficiency", "efficiency", "studio"]],
    [1, ["One-Bedroom", "one_bedroom", "1br"]],
    [2, ["Two-Bedroom", "two_bedroom", "2br"]],
    [3, ["Three-Bedroom", "three_bedroom", "3br"]],
    [4, ["Four-Bedroom", "four_bedroom", "4br"]]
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

  if (Array.isArray(basicdata) && basicdata.length && (basicdata[0].zip_code || basicdata[0]["ZIP Code"])) {
    // Small Area FMR: one entry per ZIP.
    return {
      fiscalYear,
      isSmallArea: true,
      rows: basicdata.map((entry: any) => ({
        zip: String(entry.zip_code ?? entry["ZIP Code"]),
        rents: extractRents(entry)
      }))
    };
  }

  // Standard county/metro FMR: one set of numbers for the whole entity.
  const entry = Array.isArray(basicdata) ? basicdata[0] : basicdata ?? body;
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

// ---- Main ----

async function main() {
  console.log(`CashCows HUD pull starting (fiscal year ${CURRENT_FISCAL_YEAR})${DEBUG_SAMPLE ? " [DEBUG_SAMPLE mode]" : ""}`);

  const countyToZips = loadCrosswalk(ZIP_COUNTY_CROSSWALK_PATH);
  console.log(`Loaded crosswalk: ${countyToZips.size} counties`);

  let states = await listStates();
  if (ONLY_STATE) states = states.filter((s) => s.state_code === ONLY_STATE);
  if (!states.length) {
    console.error("No states to process (check --state= filter or listStates() response shape).");
    process.exit(1);
  }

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
        raw = await hudFetch(`/data/${county.fips_code}`);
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
        const source = parsed.isSmallArea ? "hud_safmr" : "hud_fmr_county";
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
        await flush(rowBuffer);
      }

      await sleep(REQUEST_DELAY_MS);
    }
  }

  await flush(rowBuffer);

  console.log(`\nDone. Counties processed: ${countiesProcessed}, ZIPs written: ${zipsWritten}, errors: ${errors}`);
  if (errors > 0) process.exitCode = 1;
}

async function flush(buffer: Array<any>) {
  if (!buffer.length) return;
  const batch = buffer.splice(0, buffer.length);
  const { error } = await supabase
    .from("payment_standards")
    .upsert(batch, { onConflict: "zip_code,bedroom_size,fiscal_year" });
  if (error) {
    console.error(`Supabase upsert failed for a batch of ${batch.length} rows:`, error);
  }
}

main().catch((err) => {
  console.error("Pipeline failed:", err);
  process.exit(1);
});
