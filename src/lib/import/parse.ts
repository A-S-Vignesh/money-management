// lib/import/parse.ts
//
// Thin wrapper over SheetJS that turns an uploaded statement (xls / xlsx / csv)
// into a plain string grid plus a little workbook metadata. Parsing happens
// server-side so the grid is authoritative and the upload can't be tampered
// with after parsing.
//
// Security notes:
//   • We pin the patched SheetJS build (CDN 0.20.3) — the npm `xlsx@0.18.5` is
//     frozen with prototype-pollution (CVE-2023-30533) and ReDoS
//     (CVE-2024-22363) issues.
//   • cellFormula:false / cellHTML:false avoid evaluating or retaining embedded
//     formulas/HTML from an untrusted file.

import * as XLSX from "xlsx";
import type { WorkbookMeta } from "./types";

export interface ParsedWorkbook {
  grid: string[][];
  meta: WorkbookMeta;
}

// Cap rows defensively even though the route already caps file size — a small
// but pathological file could still expand to a huge grid.
export const MAX_GRID_ROWS = 20_000;
// No bank statement has anywhere near this many columns; the cap exists so
// rows × columns (what sheet_to_json allocates with defval/blankrows) stays
// bounded at MAX_GRID_ROWS × MAX_GRID_COLS cells.
export const MAX_GRID_COLS = 256;

/**
 * Reject a sheet whose used range exceeds the grid caps BEFORE it's
 * converted. `ref` is the sheet's "!ref" (e.g. "A1:H120"). Exported for tests.
 *
 * Why this matters: sheet_to_json({ header: 1, defval: "", blankrows: true })
 * materialises EVERY cell in the range, and SheetJS sizes the range from the
 * file's own <dimension> tag. A few-KB xlsx declaring A1:XFD1048576 would
 * allocate ~1M × 16K cells before the old post-hoc row check ever ran.
 * readWorkbook() also parses with `nodim` (range computed from real cells,
 * ignoring <dimension>) and `sheetRows` (stop reading past the row cap), so
 * by the time we get here the range is bounded by actual content.
 */
export function assertSheetWithinLimits(ref: string | undefined): void {
  if (!ref) return; // empty sheet → empty grid
  const range = XLSX.utils.decode_range(ref);
  const rows = range.e.r - range.s.r + 1;
  const cols = range.e.c - range.s.c + 1;
  if (!(rows > 0 && cols > 0)) {
    throw new ImportParseError("The statement's sheet range is invalid.");
  }
  if (rows > MAX_GRID_ROWS) {
    throw new ImportParseError(
      `Statement is too large (more than ${MAX_GRID_ROWS} rows).`,
    );
  }
  if (cols > MAX_GRID_COLS) {
    throw new ImportParseError(
      `Statement has too many columns (${cols}). Maximum is ${MAX_GRID_COLS}.`,
    );
  }
}

export function readWorkbook(buf: Buffer): ParsedWorkbook {
  const wb = XLSX.read(buf, {
    type: "buffer",
    cellDates: false, // keep everything as formatted strings; we parse dates ourselves
    cellFormula: false, // don't evaluate or retain formulas (untrusted input)
    cellHTML: false,
    sheetStubs: true, // emit empty cells so column positions stay stable
    // DoS guards (see assertSheetWithinLimits): derive the range from the
    // cells actually present rather than the file's <dimension> claim; stop
    // reading one row past the cap (so "too large" is still detectable);
    // and only parse the first sheet — the only one we read.
    nodim: true,
    sheetRows: MAX_GRID_ROWS + 1,
    sheets: 0,
  });

  const sheetName = wb.SheetNames[0];
  if (!sheetName) {
    throw new ImportParseError("The file has no sheets to read.");
  }
  const ws = wb.Sheets[sheetName];
  if (!ws) {
    throw new ImportParseError("The file has no sheets to read.");
  }

  assertSheetWithinLimits(ws["!ref"]);

  const rawGrid = XLSX.utils.sheet_to_json<unknown[]>(ws, {
    header: 1,
    raw: false, // formatted text (so "1,838.35 Cr." comes through verbatim)
    defval: "",
    blankrows: true,
  });

  // Belt and braces — the range check above already bounds this.
  if (rawGrid.length > MAX_GRID_ROWS) {
    throw new ImportParseError(
      `Statement is too large (${rawGrid.length} rows). Maximum is ${MAX_GRID_ROWS}.`,
    );
  }

  // Normalize every cell to a trimmed string so downstream code never has to
  // null-check or coerce.
  const grid = rawGrid.map((row) =>
    (row ?? []).map((cell) => (cell == null ? "" : String(cell).trim())),
  );

  // The creating application is embedded in the OLE/OOXML document properties
  // (e.g. "JasperReports Library version …"). Best-effort — undefined is fine.
  const appName =
    (wb.Props && (wb.Props as Record<string, unknown>).Application
      ? String((wb.Props as Record<string, unknown>).Application)
      : undefined) || undefined;

  return { grid, meta: { appName, sheetName } };
}

// Distinct error type so routes can return a clean 422 ("we couldn't read this
// file") instead of a generic 500.
export class ImportParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImportParseError";
  }
}
