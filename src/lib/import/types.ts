// lib/import/types.ts
//
// Shared contract for the bank-statement importer. The design splits into two
// layers so that supporting "any bank" stays tractable:
//
//   1. Extraction (varies per bank) — a BankAdapter turns a raw spreadsheet
//      grid into a normalized RawStatementRow[]. This is the only part that
//      knows a given bank's quirks (header offset, column positions, date
//      format, Cr/Dr suffixes…).
//   2. Load (bank-agnostic) — everything downstream of RawStatementRow[]:
//      categorize → fingerprint → reconcile → dedup → insert. Identical for
//      every bank. See lib/import/normalize.ts.

// One normalized transaction line, as extracted from a statement. Amounts are
// always positive magnitudes; direction is encoded by which of debit/credit is
// set. `balance` is the running balance AFTER this line (signed: negative for
// an overdrawn/Dr balance), or null when the statement omits it.
export interface RawStatementRow {
  date: Date;
  description: string;
  debit: number | null;
  credit: number | null;
  balance: number | null;
  ref?: string; // cheque no. / UTR / reference, when present
  rowIndex: number; // 0-based index in the source grid (for error messages)
}

// How to read a grid whose layout we don't already know (unknown banks). Either
// separate debit/credit columns OR a single signed amount column is supported.
export interface ColumnMapping {
  headerRow: number; // 0-based grid index of the header row
  dataStartRow: number; // 0-based grid index of the first transaction row
  dateCol: number;
  descCol: number;
  debitCol?: number;
  creditCol?: number;
  amountCol?: number; // signed amount; negative = money out
  balanceCol?: number;
  refCol?: number;
  // Disambiguates all-numeric dates. "DMY" = 27/06/2025 (Indian banks).
  dateFormat: "DMY" | "MDY" | "YMD";
}

export interface StatementMeta {
  adapterId: string;
  bankName?: string;
  accountNumber?: string; // full number, parsed in-memory only — never persisted
  ifsc?: string;
  currency?: string;
  periodFrom?: string;
  periodTo?: string;
}

export interface ParsedStatement {
  rows: RawStatementRow[];
  meta: StatementMeta;
}

// Lightweight metadata about the workbook itself (not its cells), used as an
// extra detection signal — e.g. the creating application embedded in the OLE
// document properties ("JasperReports…").
export interface WorkbookMeta {
  appName?: string;
  sheetName?: string;
}

export interface BankAdapter {
  id: string;
  label: string;
  // Cheap, side-effect-free signature check against the grid + workbook meta.
  detect(grid: string[][], wbMeta: WorkbookMeta): boolean;
  // Full extraction. Only called after detect() returns true.
  parse(grid: string[][]): ParsedStatement;
}
