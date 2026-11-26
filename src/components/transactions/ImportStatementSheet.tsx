"use client";

// ImportStatementSheet — the bank-statement import flow.
//
// Two server steps, three UI states:
//   select  → pick account + file, POST /preview (parse + reconcile + dup check)
//   preview → review parsed rows/stats, POST /commit (bulk insert + recompute)
//   done    → show counts
//
// Mirrors the modal pattern used by BalancePage (portal, slide-up on mobile).

import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useQueryClient } from "@tanstack/react-query";
import { useAccounts } from "@/hooks/accounts/useAccounts";
import { useToastStore } from "@/store/useToastStore";
import { formatCurrency } from "@/utils/formatCurrency";
import { categoryNames } from "@/validations/transaction";
import {
  UploadCloud,
  FileSpreadsheet,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  ShieldCheck,
  X,
} from "lucide-react";

type ImportableAccount = {
  _id: string;
  name: string;
  type: string;
  accountNumberLast4?: string;
};

interface PreviewRow {
  date: string;
  description: string;
  amount: number;
  type: "income" | "expense";
  category: string;
  balance: number | null;
  isDuplicate: boolean;
}

interface PreviewResponse {
  success: boolean;
  needsMapping?: boolean;
  suggestedMapping?: unknown;
  message?: string;
  meta?: { bankName?: string; accountNumberLast4?: string; currency?: string };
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
  rows?: PreviewRow[];
}

// Statement imports only make sense for spending accounts.
const IMPORTABLE_TYPES = ["bank", "cash", "credit", "other"];

export default function ImportStatementSheet({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const showToast = useToastStore((s) => s.showToast);
  const { data: accountsData } = useAccounts({ page: 1, limit: 100 });

  const accounts = useMemo<ImportableAccount[]>(
    () =>
      (accountsData?.data ?? []).filter((a) =>
        IMPORTABLE_TYPES.includes(a.type),
      ) as ImportableAccount[],
    [accountsData],
  );

  const [accountId, setAccountId] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [step, setStep] = useState<"select" | "preview" | "done">("select");
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  // Editable copy of the previewed rows — the user can correct any auto-assigned
  // category before committing (heuristics never get P2P payments right).
  const [rows, setRows] = useState<PreviewRow[]>([]);
  const [result, setResult] = useState<{
    inserted: number;
    skipped: number;
    balance: number | null;
  } | null>(null);

  const reset = () => {
    setAccountId("");
    setFile(null);
    setStep("select");
    setBusy(false);
    setPreview(null);
    setRows([]);
    setResult(null);
  };

  const setRowCategory = (rowIndex: number, category: string) =>
    setRows((prev) =>
      prev.map((r, i) => (i === rowIndex ? { ...r, category } : r)),
    );

  // Bulk helper for the common case: assign every still-"Other" row at once.
  const setAllOther = (category: string) =>
    setRows((prev) =>
      prev.map((r) => (r.category === "Other" ? { ...r, category } : r)),
    );

  const close = () => {
    reset();
    onClose();
  };

  // Step 1 → preview. Auto-retries once with a suggested mapping when the bank
  // format isn't recognized but the columns could be guessed.
  const runPreview = async (mapping?: unknown) => {
    if (!accountId) {
      showToast("Please choose an account", "error");
      return;
    }
    if (!file) {
      showToast("Please choose a statement file", "error");
      return;
    }
    setBusy(true);
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("accountId", accountId);
      if (mapping) form.append("mapping", JSON.stringify(mapping));

      const res = await fetch("/api/transactions/import/preview", {
        method: "POST",
        body: form,
      });
      const data: PreviewResponse = await res.json();

      if (!res.ok || !data.success) {
        showToast(data.message || "Couldn't read this statement", "error");
        return;
      }
      if (data.needsMapping) {
        if (data.suggestedMapping && !mapping) {
          // Best-effort generic parse for an unknown bank.
          await runPreview(data.suggestedMapping);
          return;
        }
        showToast(
          data.message ||
            "This bank's format isn't supported yet. Try exporting as CSV/XLS.",
          "warning",
        );
        return;
      }
      setPreview(data);
      setRows(data.rows ?? []);
      setStep("preview");
    } catch {
      showToast("Network error while reading the statement", "error");
    } finally {
      setBusy(false);
    }
  };

  // Step 2 → commit. Sends only the new (non-duplicate) rows; the server
  // re-checks anyway.
  const runCommit = async () => {
    // Send ALL rows (the server dedups). We deliberately include duplicates so a
    // re-import can still reconcile the balance — booking the opening balance —
    // even when every row is already imported.
    const payload = rows.map((r) => ({
      date: r.date,
      description: r.description,
      amount: r.amount,
      type: r.type,
      category: r.category,
      balance: r.balance,
    }));
    if (payload.length === 0) {
      showToast("Nothing to import", "info");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/transactions/import/commit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          accountId,
          rows: payload,
          // The server anchors the account to the pre-statement opening balance
          // (order-independent), so importing an older statement never rewinds
          // the current balance.
          openingBalance: preview?.stats?.openingBalance ?? null,
          closingBalance: preview?.stats?.closingBalance ?? null,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        showToast(data.message || "Import failed", "error");
        return;
      }
      setResult({
        inserted: data.inserted ?? 0,
        skipped: data.skipped ?? 0,
        balance: typeof data.balance === "number" ? data.balance : null,
      });
      setStep("done");
      // Refresh everything the import touched.
      queryClient.invalidateQueries({ queryKey: ["transactions"] });
      queryClient.invalidateQueries({ queryKey: ["accounts"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      queryClient.invalidateQueries({ queryKey: ["reports"] });
      showToast(data.message || "Import complete", "success");
    } catch {
      showToast("Network error during import", "error");
    } finally {
      setBusy(false);
    }
  };

  if (!open || typeof document === "undefined") return null;

  const stats = preview?.stats;
  const rec = preview?.reconcile;

  return createPortal(
    <div
      className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-end md:items-center justify-center z-[200] md:p-4"
      onClick={busy ? undefined : close}
    >
      <div
        className="bg-white dark:bg-gray-900 w-full md:max-w-2xl rounded-t-[2rem] md:rounded-2xl shadow-2xl animate-slide-up md:animate-none flex flex-col max-h-[92vh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-12 h-1.5 bg-gray-300 dark:bg-gray-600 rounded-full mx-auto mt-4 mb-2 md:hidden" />
        <div className="flex justify-between items-center px-6 pt-2 md:pt-6 pb-4 border-b border-gray-100 dark:border-gray-800">
          <h2 className="text-xl font-bold text-gray-900 dark:text-gray-100 flex items-center gap-2">
            <FileSpreadsheet className="text-indigo-600 dark:text-indigo-400" size={22} />
            Import Statement
          </h2>
          <button
            onClick={close}
            className="text-gray-400 dark:text-gray-500 hover:text-gray-600 p-1 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800"
          >
            <X size={20} />
          </button>
        </div>

        <div className="overflow-y-auto overscroll-contain no-scrollbar px-6 py-5 pb-safe">
          {/* ── Step 1: select ─────────────────────────────────────────── */}
          {step === "select" && (
            <div className="space-y-5">
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                  Import into
                </label>
                <select
                  value={accountId}
                  onChange={(e) => setAccountId(e.target.value)}
                  className="w-full px-4 py-2.5 border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 rounded-xl text-base md:text-sm focus:ring-2 focus:ring-indigo-500"
                >
                  <option value="" disabled>
                    Select an account
                  </option>
                  {accounts.map((a) => (
                    <option key={a._id} value={a._id}>
                      {a.name}
                      {a.accountNumberLast4 ? ` •••• ${a.accountNumberLast4}` : ""}
                    </option>
                  ))}
                </select>
                {accounts.length === 0 && (
                  <p className="mt-1 text-xs text-amber-600 dark:text-amber-400">
                    Add a bank/cash/credit account first.
                  </p>
                )}
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                  Statement file
                </label>
                <label
                  className={`flex flex-col items-center justify-center gap-2 px-4 py-8 border-2 border-dashed rounded-xl cursor-pointer transition-colors ${
                    file
                      ? "border-indigo-400 bg-indigo-50/60 dark:bg-indigo-950/30"
                      : "border-gray-300 dark:border-gray-700 hover:border-indigo-400"
                  }`}
                >
                  <UploadCloud
                    className="text-indigo-500 dark:text-indigo-400"
                    size={28}
                  />
                  <span className="text-sm text-gray-700 dark:text-gray-300 text-center break-all">
                    {file ? file.name : "Tap to choose a .xls, .xlsx or .csv"}
                  </span>
                  <input
                    type="file"
                    accept=".xls,.xlsx,.csv"
                    className="hidden"
                    onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                  />
                </label>
                <p className="mt-1.5 text-xs text-gray-400 dark:text-gray-500">
                  Max 5 MB. We read the file securely and never store it.
                </p>
              </div>

              <button
                onClick={() => runPreview()}
                disabled={busy || !accountId || !file}
                className="w-full px-4 py-3 bg-indigo-600 text-white rounded-xl hover:bg-indigo-700 disabled:opacity-50 flex items-center justify-center gap-2 font-medium"
              >
                {busy ? (
                  <>
                    <Loader2 size={16} className="animate-spin" /> Reading…
                  </>
                ) : (
                  "Analyze statement"
                )}
              </button>
            </div>
          )}

          {/* ── Step 2: preview ────────────────────────────────────────── */}
          {step === "preview" && stats && (
            <div className="space-y-4">
              {/* Reconciliation + match badges */}
              <div className="flex flex-wrap gap-2">
                {rec?.ok && rec.checked > 0 ? (
                  <Badge tone="green" icon={<ShieldCheck size={14} />}>
                    Reconciled {rec.checked} rows
                  </Badge>
                ) : (
                  <Badge tone="amber" icon={<AlertTriangle size={14} />}>
                    Balance not verified
                  </Badge>
                )}
                {preview?.meta?.bankName && (
                  <Badge tone="gray">{preview.meta.bankName}</Badge>
                )}
                {preview?.accountNumberMatches === true && (
                  <Badge tone="green">Account number matches</Badge>
                )}
                {preview?.accountNumberMatches === false && (
                  <Badge tone="amber" icon={<AlertTriangle size={14} />}>
                    Account number mismatch
                  </Badge>
                )}
              </div>

              {/* Stats grid */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <Stat label="New" value={String(stats.newCount)} />
                <Stat label="Duplicates" value={String(stats.dupCount)} muted />
                <Stat
                  label="Money in"
                  value={formatCurrency(stats.income)}
                  tone="green"
                />
                <Stat
                  label="Money out"
                  value={formatCurrency(stats.expense)}
                  tone="red"
                />
              </div>
              {stats.dateFrom && (
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  {stats.total} transactions from {stats.dateFrom} to {stats.dateTo}
                </p>
              )}

              {/* Reconciliation note — the account is set to the statement's
                  closing balance, including the opening balance that predates
                  the first row (so it matches the bank, not just the row sum). */}
              {typeof stats.closingBalance === "number" && (
                <div className="rounded-xl bg-indigo-50 dark:bg-indigo-950/30 border border-indigo-100 dark:border-indigo-900/40 px-3 py-2.5 text-sm">
                  <div className="flex items-center justify-between">
                    <span className="text-gray-600 dark:text-gray-400">
                      Statement closing balance
                    </span>
                    <span className="font-semibold text-gray-900 dark:text-gray-100">
                      {formatCurrency(stats.closingBalance)}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-gray-500 dark:text-gray-400">
                    Your account will be reconciled to match the bank.
                  </p>
                </div>
              )}

              {/* Bulk re-categorize — fast path for the many P2P rows that land
                  in "Other" (a person's name with no note can't be guessed). */}
              {(() => {
                const otherCount = rows.filter(
                  (r) => !r.isDuplicate && r.category === "Other",
                ).length;
                if (otherCount === 0) return null;
                return (
                  <div className="flex flex-wrap items-center gap-2 text-xs bg-gray-50 dark:bg-gray-800/60 rounded-xl px-3 py-2">
                    <span className="text-gray-600 dark:text-gray-400">
                      {otherCount} uncategorized — set all to
                    </span>
                    <select
                      defaultValue=""
                      onChange={(e) => {
                        if (e.target.value) setAllOther(e.target.value);
                        e.target.value = "";
                      }}
                      className="px-2 py-1 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
                    >
                      <option value="" disabled>
                        Choose…
                      </option>
                      {categoryNames
                        .filter((c) => c !== "Other")
                        .map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                    </select>
                  </div>
                );
              })()}

              {/* Rows table — category is an inline, editable dropdown */}
              <div className="border border-gray-200 dark:border-gray-800 rounded-xl overflow-hidden">
                <div className="max-h-72 overflow-y-auto no-scrollbar divide-y divide-gray-100 dark:divide-gray-800">
                  {rows.slice(0, 300).map((r, i) => (
                    <div
                      key={`${r.date}|${r.amount}|${r.type}|${i}`}
                      className={`flex items-center gap-3 px-3 py-2 text-sm ${
                        r.isDuplicate ? "opacity-50" : ""
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-gray-900 dark:text-gray-100">
                          {r.description}
                        </div>
                        <div className="text-[11px] text-gray-400 dark:text-gray-500">
                          {r.date}
                          {r.isDuplicate ? " · already imported" : ""}
                        </div>
                      </div>
                      <select
                        value={r.category}
                        disabled={r.isDuplicate}
                        onChange={(e) => setRowCategory(i, e.target.value)}
                        className="shrink-0 max-w-[7.5rem] text-[11px] px-1.5 py-1 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-200 disabled:opacity-60"
                      >
                        {categoryNames.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                      <div
                        className={`font-medium whitespace-nowrap w-20 text-right ${
                          r.type === "income"
                            ? "text-green-600 dark:text-green-400"
                            : "text-red-600 dark:text-red-400"
                        }`}
                      >
                        {r.type === "income" ? "+" : "-"}
                        {formatCurrency(r.amount)}
                      </div>
                    </div>
                  ))}
                </div>
                {rows.length > 300 && (
                  <div className="px-3 py-2 text-[11px] text-gray-400 bg-gray-50 dark:bg-gray-800/50">
                    Showing first 300 of {rows.length} for editing. All{" "}
                    {stats.newCount} new rows will be imported (use “set all” above
                    to categorize the rest).
                  </div>
                )}
              </div>

              <div className="flex gap-3 pt-1">
                <button
                  onClick={() => {
                    setStep("select");
                    setPreview(null);
                  }}
                  className="flex-1 px-4 py-3 text-gray-700 dark:text-gray-300 border border-gray-300 dark:border-gray-700 rounded-xl hover:bg-gray-50 dark:hover:bg-gray-800 font-medium"
                >
                  Back
                </button>
                <button
                  onClick={runCommit}
                  disabled={busy || rows.length === 0}
                  className="flex-1 px-4 py-3 bg-indigo-600 text-white rounded-xl hover:bg-indigo-700 disabled:opacity-50 flex items-center justify-center gap-2 font-medium"
                >
                  {busy ? (
                    <>
                      <Loader2 size={16} className="animate-spin" /> Importing…
                    </>
                  ) : stats.newCount === 0 ? (
                    // Everything already imported — the action now just fixes the
                    // balance (books the opening balance) to match the statement.
                    "Sync balance"
                  ) : (
                    `Import ${stats.newCount} transaction${stats.newCount === 1 ? "" : "s"}`
                  )}
                </button>
              </div>
            </div>
          )}

          {/* ── Step 3: done ───────────────────────────────────────────── */}
          {step === "done" && result && (
            <div className="py-8 text-center space-y-3">
              <CheckCircle2
                className="mx-auto text-green-500"
                size={48}
                strokeWidth={1.5}
              />
              <p className="text-lg font-semibold text-gray-900 dark:text-gray-100">
                {result.inserted > 0
                  ? `Imported ${result.inserted} transaction${result.inserted === 1 ? "" : "s"}`
                  : "Balance synced"}
              </p>
              {result.skipped > 0 && (
                <p className="text-sm text-gray-500 dark:text-gray-400">
                  Skipped {result.skipped} duplicate
                  {result.skipped === 1 ? "" : "s"} already in your history.
                </p>
              )}
              {typeof result.balance === "number" && (
                <p className="text-sm text-gray-700 dark:text-gray-300">
                  Account balance is now{" "}
                  <span className="font-semibold">
                    {formatCurrency(result.balance)}
                  </span>
                  .
                </p>
              )}
              <button
                onClick={close}
                className="mt-2 px-6 py-2.5 bg-indigo-600 text-white rounded-xl hover:bg-indigo-700 font-medium"
              >
                Done
              </button>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

// ── Small presentational helpers ──────────────────────────────────────────
function Stat({
  label,
  value,
  tone,
  muted,
}: {
  label: string;
  value: string;
  tone?: "green" | "red";
  muted?: boolean;
}) {
  const color =
    tone === "green"
      ? "text-green-600 dark:text-green-400"
      : tone === "red"
        ? "text-red-600 dark:text-red-400"
        : muted
          ? "text-gray-400 dark:text-gray-500"
          : "text-gray-900 dark:text-gray-100";
  return (
    <div className="bg-gray-50 dark:bg-gray-800/60 rounded-xl px-3 py-2.5">
      <div className="text-[11px] text-gray-500 dark:text-gray-400">{label}</div>
      <div className={`text-base font-semibold truncate ${color}`}>{value}</div>
    </div>
  );
}

function Badge({
  children,
  tone,
  icon,
}: {
  children: React.ReactNode;
  tone: "green" | "amber" | "gray";
  icon?: React.ReactNode;
}) {
  const cls =
    tone === "green"
      ? "bg-green-100 dark:bg-green-900/40 text-green-700 dark:text-green-300"
      : tone === "amber"
        ? "bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300"
        : "bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300";
  return (
    <span
      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium ${cls}`}
    >
      {icon}
      {children}
    </span>
  );
}
