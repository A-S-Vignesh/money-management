// lib/exportData.ts
// Exports the user's transactions as a CSV file and opens the OS share
// sheet so they can save it to Files, email it, etc.
//
// Uses the new expo-file-system SDK 55 API (File, Directory, Paths) and
// expo-sharing for the OS share sheet.
//
// Hardening:
//   - CSV/formula injection: descriptions are user-controlled (and imported
//     bank statements can carry anything). A cell like `=HYPERLINK(...)`
//     executes when the file is opened in Excel/Sheets, so text cells that
//     start with = + - @ TAB or CR are prefixed with `'`.
//   - Every field is quoted with "" escaping (category used to be raw).
//   - The plaintext file is deleted as soon as the share sheet closes, stale
//     ones are swept before each export, and sign-out clears the folder.

import { File } from "expo-file-system";
import * as Sharing from "expo-sharing";
import dayjs from "dayjs";

import { api } from "./api";
import { clearExportFiles, exportDir } from "./exportFiles";
import type { TransactionDoc } from "@/hooks/useTransactions";
import { useToast } from "./toast";

interface TransactionsEnvelope {
  data: TransactionDoc[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

const NUMERIC_RE = /^-?\d+(\.\d+)?$/;

/** One CSV field: formula-neutralised (text only) and always quoted. */
export function csvCell(value: unknown): string {
  let s = value == null ? "" : String(value);
  // Plain numbers we generate (amounts) are safe and must stay numeric for
  // spreadsheet maths; everything else that could start a formula is
  // forced to text.
  if (!NUMERIC_RE.test(s) && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

/**
 * Fetch all user transactions (paginated) and export as CSV.
 * Opens the system share sheet on completion.
 */
export async function exportTransactionsCSV(): Promise<void> {
  const toast = useToast.getState();
  let file: File | null = null;

  try {
    toast.info("Preparing export…", "Fetching your transactions");

    // Fetch all pages
    const allTxns: TransactionDoc[] = [];
    let page = 1;
    let totalPages = 1;

    while (page <= totalPages) {
      const envelope = await api<TransactionsEnvelope>("/api/transactions", {
        query: { page, limit: 100 },
        envelope: true,
      });
      allTxns.push(...envelope.data);
      totalPages = envelope.pagination.totalPages;
      page++;
    }

    if (allTxns.length === 0) {
      toast.info("No transactions to export");
      return;
    }

    // Build CSV (RFC 4180 line endings).
    const headers = ["Date", "Description", "Category", "Type", "Amount"];
    const rows = allTxns.map((tx) => [
      dayjs(tx.date).format("YYYY-MM-DD"),
      tx.description ?? "",
      tx.category ?? "",
      tx.type,
      tx.type === "expense" ? `-${tx.amount}` : String(tx.amount),
    ]);
    const csv = [headers, ...rows]
      .map((r) => r.map(csvCell).join(","))
      .join("\r\n");

    // Check if sharing is available (not on web) before writing anything.
    const canShare = await Sharing.isAvailableAsync();
    if (!canShare) {
      toast.error("Sharing not available on this device");
      return;
    }

    // Fresh, dedicated folder: drops any file a previous crash left behind.
    clearExportFiles();
    const dir = exportDir();
    dir.create({ intermediates: true, idempotent: true });
    file = new File(dir, `money-nest-transactions-${dayjs().format("YYYY-MM-DD")}.csv`);
    file.write(csv);

    // Resolves when the share sheet is dismissed.
    await Sharing.shareAsync(file.uri, {
      mimeType: "text/csv",
      dialogTitle: "Export Transactions",
      UTI: "public.comma-separated-values-text",
    });

    toast.success(
      "Export ready",
      `${allTxns.length} transaction${allTxns.length === 1 ? "" : "s"} exported`,
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Unknown error";
    toast.error("Export failed", msg);
  } finally {
    // Don't leave a plaintext copy of the user's finances in the cache.
    if (file) {
      try {
        if (file.exists) file.delete();
      } catch {
        // swept on the next export / sign-out
      }
    }
  }
}
