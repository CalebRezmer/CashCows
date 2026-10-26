/**
 * Parser for HUD's yearly national Small Area FMR spreadsheet (e.g.
 * fmr2027/FY27_safmrs.xlsx) — one sheet, one row per (ZIP, HUD area),
 * covering every metro HUD publishes SAFMRs for, mandated and advisory
 * alike. Kept separate from pull-hud-data.ts so it can be tested without
 * HUD/Supabase credentials.
 *
 * VERIFIED against the real FY27 file (2026-10-25): a single "SAFMRs"
 * sheet whose header row is
 *   "ZIP\nCode", "HUD Area Code", "HUD Fair Market Rent Area Name",
 *   "SAFMR\n0BR", "SAFMR\n0BR - 90%\nPayment\nStandard",
 *   "SAFMR\n0BR - 110%\nPayment\nStandard", ... through 4BR
 * e.g. 60617 / METRO16980M16980 / Chicago-Joliet-Naperville → 4BR $2,230.
 * Columns are located by header text rather than position so a reordered
 * or extra column in a future year doesn't silently shift every number.
 */

import ExcelJS from "exceljs";

export interface SafmrXlsxRow {
  zip: string;
  areaCode: string;
  areaName: string;
  rents: Record<number, number>;
}

function cellText(v: ExcelJS.CellValue): string {
  if (v == null) return "";
  if (typeof v === "object") {
    if ("richText" in v) return v.richText.map((r) => r.text).join("");
    if ("result" in v) return String(v.result ?? "");
    if ("text" in v) return String(v.text);
  }
  return String(v);
}

export async function parseSafmrXlsx(buf: ArrayBuffer): Promise<SafmrXlsxRow[]> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  const ws = wb.worksheets[0];
  if (!ws) throw new Error("SAFMR spreadsheet has no worksheets");

  // Header is row 1 in every year checked, but scan the first few rows in
  // case HUD ever adds a title row above it.
  let headerRow = 0;
  const cols = { zip: 0, areaCode: 0, areaName: 0, beds: {} as Record<number, number> };
  for (let r = 1; r <= 5 && !headerRow; r++) {
    ws.getRow(r).eachCell((cell, c) => {
      const h = cellText(cell.value).replace(/\s+/g, " ").trim();
      if (/^ZIP Code$/i.test(h)) cols.zip = c;
      else if (/^HUD Area Code$/i.test(h)) cols.areaCode = c;
      else if (/^HUD Fair Market Rent Area Name$/i.test(h)) cols.areaName = c;
      else {
        // Only the plain SAFMR column — not the "- 90%/110% Payment Standard" ones.
        const m = h.match(/^SAFMR ([0-4])BR$/i);
        if (m) cols.beds[Number(m[1])] = c;
      }
    });
    if (cols.zip && Object.keys(cols.beds).length === 5) headerRow = r;
  }
  if (!headerRow) {
    throw new Error(
      `SAFMR spreadsheet header not recognized — expected "ZIP Code" and "SAFMR 0BR".."SAFMR 4BR" columns, got: ` +
      JSON.stringify(ws.getRow(1).values)
    );
  }

  const rows: SafmrXlsxRow[] = [];
  ws.eachRow((row, r) => {
    if (r <= headerRow) return;
    // ZIPs can come through as numbers (dropping leading zeros, e.g. 2108
    // for Boston's 02108) depending on how HUD typed the column — pad back.
    const zip = cellText(row.getCell(cols.zip).value).trim().padStart(5, "0");
    if (!/^\d{5}$/.test(zip)) return;
    const rents: Record<number, number> = {};
    for (const [beds, c] of Object.entries(cols.beds)) {
      const n = Number(cellText(row.getCell(c).value).replace(/[^0-9.]/g, ""));
      if (Number.isFinite(n) && n > 0) rents[Number(beds)] = Math.round(n);
    }
    if (!Object.keys(rents).length) return;
    rows.push({
      zip,
      areaCode: cols.areaCode ? cellText(row.getCell(cols.areaCode).value).trim() : "",
      areaName: cols.areaName ? cellText(row.getCell(cols.areaName).value).trim() : "",
      rents
    });
  });
  return rows;
}
