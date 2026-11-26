// lib/import/adapters/generic.ts
//
// Fallback for banks we don't have a preset for. It never auto-detects; instead
// it parses against an explicit ColumnMapping supplied by the user (or by
// suggestMapping() below, which pre-fills a best guess for the mapping UI).
//
// This is what makes "any bank" tractable: a new format is either a tiny preset
// adapter or a one-time column mapping the user confirms — and either way the
// reconciliation check (normalize.reconcile) catches a wrong mapping before any
// data is written.

import type {
  ColumnMapping,
  ParsedStatement,
  RawStatementRow,
  StatementMeta,
} from "../types";
import { parseAmount, parseBalance, parseDate } from "../normalize";

// Header keywords we look for when guessing an unknown layout.
const HEADER_HINTS = {
  date: /^(date|txn date|transaction date|value date|posting date)/i,
  desc: /^(description|narration|particulars|remarks|details|transaction details)/i,
  debit: /^(debit|withdrawal|withdrawal amt|dr|paid out|amount debited)/i,
  credit: /^(credit|deposit|deposit amt|cr|paid in|amount credited)/i,
  amount: /^(amount|amt)$/i,
  balance: /^(balance|closing balance|running balance|available balance)/i,
  ref: /^(chq|cheque|ref|reference|utr)/i,
};

// Infer the date layout from the actual values in the date column, so an
// unknown US (MDY) or ISO (YMD) statement isn't force-parsed as Indian DMY
// (which would silently drop every row whose day > 12). Samples up to 40 rows:
//   • a 4-digit first part            → YMD
//   • a first part in 13..31          → day-first → DMY
//   • a second part in 13..31         → day-second → MDY
// Ambiguous (all parts ≤ 12) defaults to DMY.
function detectDateFormat(
  grid: string[][],
  dateCol: number,
  dataStartRow: number,
): "DMY" | "MDY" | "YMD" {
  const re = /^(\d{1,4})[/.\-](\d{1,2})[/.\-](\d{1,4})$/;
  let votesDMY = 0;
  let votesMDY = 0;
  const end = Math.min(grid.length, dataStartRow + 40);
  for (let r = dataStartRow; r < end; r++) {
    const m = (grid[r]?.[dateCol] ?? "").trim().match(re);
    if (!m) continue;
    const a = parseInt(m[1], 10);
    const b = parseInt(m[2], 10);
    if (m[1].length === 4 || a > 31) return "YMD";
    if (a > 12 && a <= 31) votesDMY++;
    else if (b > 12 && b <= 31) votesMDY++;
  }
  if (votesMDY > votesDMY) return "MDY";
  return "DMY";
}

// Scan the first ~30 rows for a row that looks like a header (matches at least
// a date-ish and an amount-ish column), then map columns by keyword. Returns
// null if nothing convincing is found — the UI then asks the user to map
// manually from scratch.
export function suggestMapping(grid: string[][]): ColumnMapping | null {
  const limit = Math.min(grid.length, 30);
  for (let r = 0; r < limit; r++) {
    const row = grid[r];
    const find = (re: RegExp) =>
      row.findIndex((c) => re.test(c.trim()));

    const dateCol = find(HEADER_HINTS.date);
    const descCol = find(HEADER_HINTS.desc);
    const debitCol = find(HEADER_HINTS.debit);
    const creditCol = find(HEADER_HINTS.credit);
    const amountCol = find(HEADER_HINTS.amount);
    const balanceCol = find(HEADER_HINTS.balance);
    const refCol = find(HEADER_HINTS.ref);

    const hasDate = dateCol !== -1;
    const hasAmount = debitCol !== -1 || creditCol !== -1 || amountCol !== -1;
    if (hasDate && hasAmount && descCol !== -1) {
      return {
        headerRow: r,
        dataStartRow: r + 1,
        dateCol,
        descCol,
        debitCol: debitCol === -1 ? undefined : debitCol,
        creditCol: creditCol === -1 ? undefined : creditCol,
        amountCol: amountCol === -1 ? undefined : amountCol,
        balanceCol: balanceCol === -1 ? undefined : balanceCol,
        refCol: refCol === -1 ? undefined : refCol,
        dateFormat: detectDateFormat(grid, dateCol, r + 1),
      };
    }
  }
  return null;
}

// Parse a grid against an explicit (user-confirmed) mapping.
export function parseWithMapping(
  grid: string[][],
  mapping: ColumnMapping,
): ParsedStatement {
  const rows: RawStatementRow[] = [];

  for (let r = mapping.dataStartRow; r < grid.length; r++) {
    const row = grid[r];
    const date = parseDate(cell(row, mapping.dateCol), mapping.dateFormat);
    if (!date) continue; // skip non-data rows (blanks, totals, legends)

    let debit: number | null = null;
    let credit: number | null = null;

    if (mapping.amountCol != null) {
      // Single signed-amount column: negative = money out.
      const amt = parseAmount(cell(row, mapping.amountCol));
      if (amt != null) {
        if (amt < 0) debit = Math.abs(amt);
        else credit = amt;
      }
    } else {
      debit =
        mapping.debitCol != null ? parseAmount(cell(row, mapping.debitCol)) : null;
      credit =
        mapping.creditCol != null
          ? parseAmount(cell(row, mapping.creditCol))
          : null;
    }

    rows.push({
      date,
      description: cell(row, mapping.descCol),
      debit,
      credit,
      balance:
        mapping.balanceCol != null
          ? parseBalance(cell(row, mapping.balanceCol))
          : null,
      ref:
        mapping.refCol != null ? cell(row, mapping.refCol) || undefined : undefined,
      rowIndex: r,
    });
  }

  const meta: StatementMeta = { adapterId: "generic", bankName: undefined };
  return { rows, meta };
}

function cell(row: string[], idx: number): string {
  return (row[idx] ?? "").trim();
}
