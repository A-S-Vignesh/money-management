import { describe, it, expect } from "vitest";
import * as XLSX from "xlsx";
import {
  assertSheetWithinLimits,
  ImportParseError,
  MAX_GRID_COLS,
  MAX_GRID_ROWS,
  readWorkbook,
} from "./parse";

// Build a real .xlsx whose <dimension> tag LIES about its size: a two-row
// sheet declaring A1:XFD1048576 (the whole grid). Without the guards,
// sheet_to_json({ defval, blankrows }) would try to materialise ~17 billion
// cells. Built by patching the sheet XML inside the zip, because writing a
// sheet with a huge "!ref" through SheetJS would itself loop over the range.
function xlsxWithDimension(dimension: string): Buffer {
  const ws = XLSX.utils.aoa_to_sheet([
    ["Date", "Narration", "Amount"],
    ["01/01/2026", "Opening", "10.00"],
  ]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Statement");
  const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;

  const zip = XLSX.CFB.read(buf, { type: "buffer" });
  const entry = XLSX.CFB.find(zip, "/xl/worksheets/sheet1.xml");
  if (!entry) throw new Error("fixture: sheet1.xml not found");
  const xml = Buffer.from(entry.content as Uint8Array).toString("utf8");
  const patched = xml.replace(/<dimension ref="[^"]*"\/>/, `<dimension ref="${dimension}"/>`);
  if (patched === xml) throw new Error("fixture: <dimension> tag not found");
  entry.content = Buffer.from(patched, "utf8");
  entry.size = entry.content.length;
  return Buffer.from(XLSX.CFB.write(zip, { fileType: "zip", type: "buffer" }) as Uint8Array);
}

const csv = (rows: string[][]) => Buffer.from(rows.map((r) => r.join(",")).join("\n"));

describe("readWorkbook — malicious <dimension>", () => {
  it("parses a few-KB xlsx declaring A1:XFD1048576 to its real 2×3 grid, quickly", () => {
    const buf = xlsxWithDimension("A1:XFD1048576");
    expect(buf.length).toBeLessThan(64 * 1024);

    const started = Date.now();
    const { grid } = readWorkbook(buf);
    expect(Date.now() - started).toBeLessThan(2000);

    expect(grid).toEqual([
      ["Date", "Narration", "Amount"],
      ["01/01/2026", "Opening", "10.00"],
    ]);
  });
});

describe("readWorkbook — real oversized content", () => {
  it("rejects more than MAX_GRID_ROWS rows", () => {
    const rows = Array.from({ length: MAX_GRID_ROWS + 5 }, (_, i) => [
      "01/01/2026",
      `row ${i}`,
      "1.00",
    ]);
    expect(() => readWorkbook(csv(rows))).toThrow(ImportParseError);
  });

  it("accepts a statement right at the row cap", () => {
    const rows = Array.from({ length: MAX_GRID_ROWS }, () => ["01/01/2026", "x", "1.00"]);
    expect(readWorkbook(csv(rows)).grid).toHaveLength(MAX_GRID_ROWS);
  });

  it("rejects more than MAX_GRID_COLS columns", () => {
    const wide = [Array.from({ length: MAX_GRID_COLS + 1 }, (_, i) => `c${i}`)];
    expect(() => readWorkbook(csv(wide))).toThrow(/too many columns/);
  });
});

describe("assertSheetWithinLimits", () => {
  it("passes an empty sheet and normal statements", () => {
    expect(() => assertSheetWithinLimits(undefined)).not.toThrow();
    expect(() => assertSheetWithinLimits("A1:H120")).not.toThrow();
    expect(() => assertSheetWithinLimits(`A1:H${MAX_GRID_ROWS}`)).not.toThrow();
  });

  it.each([
    "A1:XFD1048576", // the whole-grid bomb
    `A1:H${MAX_GRID_ROWS + 1}`, // one row too many
    "A1:IW1", // 257 columns
  ])("rejects %s before any cells are materialised", (ref) => {
    expect(() => assertSheetWithinLimits(ref)).toThrow(ImportParseError);
  });
});
