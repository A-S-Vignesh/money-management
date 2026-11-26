// hooks/useImportStatement.ts
// Client for the bank-statement import endpoints (preview + commit). The web
// app drives the same two-step flow; here we just upload the picked file as
// multipart form-data and post the reviewed rows back.

import { api } from "@/lib/api";

export interface ImportPreviewRow {
  date: string; // ISO yyyy-mm-dd
  description: string;
  amount: number;
  type: "income" | "expense";
  category: string;
  balance: number | null;
  isDuplicate: boolean;
}

export interface ImportPreview {
  success: boolean;
  needsMapping?: boolean;
  suggestedMapping?: unknown;
  message?: string;
  meta?: {
    bankName?: string;
    adapterId?: string;
    accountNumberLast4?: string;
    currency?: string;
  };
  accountNumberMatches?: boolean | null;
  reconcile?: { ok: boolean; checked: number; detail?: string };
  stats?: {
    total: number;
    newCount: number;
    dupCount: number;
    income: number;
    expense: number;
    dateFrom?: string;
    dateTo?: string;
    openingBalance?: number | null;
    closingBalance?: number | null;
  };
  rows?: ImportPreviewRow[];
}

export interface PickedFile {
  uri: string;
  name: string;
  mimeType?: string;
}

// Step 1 — upload + parse + reconcile-check + dup-flag. Writes nothing.
export async function previewStatement(opts: {
  file: PickedFile;
  accountId: string;
  mapping?: unknown;
}): Promise<ImportPreview> {
  const form = new FormData();
  // React Native FormData accepts a { uri, name, type } file descriptor.
  form.append("file", {
    uri: opts.file.uri,
    name: opts.file.name || "statement.xls",
    type: opts.file.mimeType || "application/octet-stream",
  } as unknown as Blob);
  form.append("accountId", opts.accountId);
  if (opts.mapping) form.append("mapping", JSON.stringify(opts.mapping));

  return api<ImportPreview>("/api/transactions/import/preview", {
    method: "POST",
    body: form,
    envelope: true,
    // Upload + server-side parse of a bank statement can outlast the
    // default 20 s request timeout on a slow link.
    timeoutMs: 90_000,
  });
}

export interface CommitRow {
  date: string;
  description: string;
  amount: number;
  type: "income" | "expense";
  category: string;
  balance: number | null;
}

export interface CommitResult {
  success: boolean;
  message?: string;
  inserted: number;
  skipped: number;
  balance?: number | null;
}

// Step 2 — bulk-insert the reviewed rows + reconcile the balance.
export async function commitStatement(body: {
  accountId: string;
  rows: CommitRow[];
  openingBalance?: number | null;
  closingBalance?: number | null;
}): Promise<CommitResult> {
  return api<CommitResult>("/api/transactions/import/commit", {
    method: "POST",
    body,
    envelope: true,
    // Bulk insert of hundreds of rows + balance reconcile.
    timeoutMs: 60_000,
  });
}
