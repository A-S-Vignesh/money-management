// POST /api/transactions/import/preview
//
// Step 1 of the two-step import. Accepts a multipart upload (file + accountId,
// optional column mapping), parses it server-side, runs the reconciliation
// check, flags duplicates against already-imported rows, and returns a
// reviewable preview. Writes NOTHING to the database.

import { NextRequest } from "next/server";
import { getUserId } from "@/lib/mobileAuth";
import { connectToDatabase } from "@/lib/mongodb";
import Account from "@/models/Account";
import Transaction from "@/models/Transaction";
import { checkRateLimit } from "@/lib/rateLimit";
import { readWorkbook, ImportParseError } from "@/lib/import/parse";
import { detectAdapter } from "@/lib/import/registry";
import {
  parseWithMapping,
  suggestMapping,
} from "@/lib/import/adapters/generic";
import { reconcile, mapImportRows } from "@/lib/import/normalize";
import { hashAccountNumber } from "@/lib/crypto";
import { columnMappingSchema } from "@/validations/import";
import { isObjectId } from "@/validations/common";
import { roundMoney } from "@/lib/money";
import type { ParsedStatement } from "@/lib/import/types";

// Uses Node crypto + Buffer — must run on the Node.js runtime, not Edge.
export const runtime = "nodejs";

const MAX_FILE_BYTES = 5 * 1024 * 1024; // 5 MB
// Multipart framing + the accountId/mapping fields on top of the file.
const MAX_BODY_BYTES = MAX_FILE_BYTES + 256 * 1024;
const ALLOWED_EXT = /\.(xls|xlsx|csv)$/i;

const tooLarge = () =>
  Response.json(
    { message: "File too large (max 5 MB).", type: "error", success: false },
    { status: 413 },
  );

export async function POST(req: NextRequest) {
  const userId = await getUserId(req);
  if (!userId) {
    return Response.json(
      { message: "Unauthorized", type: "error", success: false },
      { status: 401 },
    );
  }

  // Refuse an oversized upload BEFORE req.formData() buffers the whole body
  // in memory — the per-file size check below only runs after that. (A
  // chunked request without Content-Length still gets the post-parse check.)
  const declaredLength = Number(req.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
    return tooLarge();
  }

  const rl = checkRateLimit(`${userId}:import-preview`, {
    limit: 20,
    windowMs: 60_000,
  });
  if (!rl.allowed) {
    return Response.json(
      { message: "Too many imports. Please wait a moment.", success: false },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } },
    );
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return Response.json(
      { message: "Upload must be multipart/form-data", type: "error", success: false },
      { status: 400 },
    );
  }

  try {
    const file = form.get("file");
    const accountId = String(form.get("accountId") || "");
    const mappingRaw = form.get("mapping");

    if (!(file instanceof File)) {
      return Response.json(
        { message: "No file uploaded", success: false },
        { status: 400 },
      );
    }
    if (!ALLOWED_EXT.test(file.name)) {
      return Response.json(
        { message: "Unsupported file type. Upload a .xls, .xlsx or .csv.", success: false },
        { status: 415 },
      );
    }
    if (file.size > MAX_FILE_BYTES) {
      return tooLarge();
    }
    if (!accountId || !isObjectId(accountId)) {
      return Response.json(
        { message: "Please choose an account to import into", success: false },
        { status: 400 },
      );
    }

    await connectToDatabase();

    // The target account must belong to this user and be importable.
    const account = await Account.findOne({
      _id: accountId,
      userId,
      isDeleted: { $ne: true },
    }).select("_id type accountNumberHash accountNumberLast4");
    if (!account) {
      return Response.json(
        { message: "Account not found", success: false },
        { status: 404 },
      );
    }
    if (["system", "goal", "investment"].includes(account.type)) {
      return Response.json(
        {
          message:
            "Bank statements can only be imported into bank, cash, credit or other accounts.",
          success: false,
        },
        { status: 400 },
      );
    }

    const buf = Buffer.from(await file.arrayBuffer());
    const { grid, meta: wbMeta } = readWorkbook(buf);

    // 1) Known bank → preset adapter. 2) Explicit mapping → generic parse.
    // 3) Otherwise suggest a mapping and ask the client to confirm it.
    const adapter = detectAdapter(grid, wbMeta);
    let parsed: ParsedStatement;

    if (adapter) {
      parsed = adapter.parse(grid);
    } else if (mappingRaw) {
      // Malformed JSON is a client error, not a "failed to read" 500.
      let mappingJson: unknown;
      try {
        mappingJson = JSON.parse(String(mappingRaw));
      } catch {
        mappingJson = undefined;
      }
      const mp = columnMappingSchema.safeParse(mappingJson);
      if (!mp.success) {
        return Response.json(
          { message: "Invalid column mapping", success: false },
          { status: 422 },
        );
      }
      parsed = parseWithMapping(grid, mp.data);
    } else {
      const suggestion = suggestMapping(grid);
      return Response.json({
        success: true,
        needsMapping: true,
        suggestedMapping: suggestion,
        // A small preview of the raw grid so the user can map columns.
        sampleGrid: grid.slice(0, 25),
        message:
          "We don't recognize this bank's format yet — map the columns to continue.",
      });
    }

    const { rows, meta } = parsed;
    if (rows.length === 0) {
      return Response.json(
        {
          message: "No transactions found in this file.",
          success: false,
        },
        { status: 422 },
      );
    }

    // Correctness proof: if the running balances don't reconcile, the parse /
    // mapping is wrong — refuse to let the user import bad data.
    const rec = reconcile(rows);
    if (!rec.ok) {
      return Response.json(
        {
          success: false,
          message: `This statement didn't reconcile, so the columns are likely mapped wrong. ${rec.detail ?? ""}`,
          reconcile: rec,
        },
        { status: 422 },
      );
    }

    // Does the statement's account number match the chosen account?
    let accountNumberMatches: boolean | null = null;
    if (meta.accountNumber && account.accountNumberHash) {
      accountNumberMatches =
        hashAccountNumber(meta.accountNumber) === account.accountNumberHash;
    }

    // Project to reviewable rows (with occurrence-aware fingerprints so distinct
    // identical-looking lines don't collapse) and flag duplicates against prior
    // imports.
    const importRows = mapImportRows(rows, accountId);

    const fingerprints = importRows.map((r) => r.fingerprint);
    const existing = await Transaction.find({
      userId,
      importHash: { $in: fingerprints },
    }).select("importHash");
    const existingSet = new Set(existing.map((e) => e.importHash));

    let income = 0;
    let expense = 0;
    let dupCount = 0;
    const preview = importRows.map((r) => {
      const isDuplicate = existingSet.has(r.fingerprint);
      if (isDuplicate) dupCount++;
      else if (r.type === "income") income += r.amount;
      else expense += r.amount;
      return {
        date: r.date,
        description: r.description,
        amount: r.amount,
        type: r.type,
        category: r.category,
        balance: r.balance,
        isDuplicate,
      };
    });

    const dates = importRows.map((r) => r.date).sort();

    // A statement is a *period*: it doesn't list the balance that existed before
    // its first line. Derive that opening balance (so the account can be
    // reconciled to the statement's closing balance after import):
    //   openingBalance = earliestRow.balance − earliestRow.signedAmount
    //   closingBalance = latestRow.balance  (= what the account should read)
    const withBalance = importRows.filter((r) => r.balance != null);
    let openingBalance: number | null = null;
    let closingBalance: number | null = null;
    if (withBalance.length > 0) {
      const first = withBalance[0];
      const last = withBalance[withBalance.length - 1];
      // Handle both ascending and descending statement orders.
      const ascending = last.date >= first.date;
      const earliest = ascending ? first : last;
      const latest = ascending ? last : first;
      openingBalance = roundMoney((earliest.balance as number) - earliest.signedAmount);
      closingBalance = latest.balance as number;
    }

    return Response.json({
      success: true,
      needsMapping: false,
      meta: {
        bankName: meta.bankName,
        adapterId: meta.adapterId,
        accountNumberLast4: meta.accountNumber
          ? meta.accountNumber.replace(/[\s-]/g, "").slice(-4)
          : undefined,
        currency: meta.currency,
      },
      accountNumberMatches,
      reconcile: rec,
      stats: {
        total: preview.length,
        newCount: preview.length - dupCount,
        dupCount,
        income: roundMoney(income),
        expense: roundMoney(expense),
        dateFrom: dates[0],
        dateTo: dates[dates.length - 1],
        openingBalance,
        closingBalance,
      },
      rows: preview,
    });
  } catch (error) {
    if (error instanceof ImportParseError) {
      return Response.json(
        { message: error.message, success: false },
        { status: 422 },
      );
    }
    console.error("POST /api/transactions/import/preview error:", error);
    return Response.json(
      { message: "Failed to read the statement file", success: false },
      { status: 500 },
    );
  }
}
