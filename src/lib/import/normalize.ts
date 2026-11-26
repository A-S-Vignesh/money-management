// lib/import/normalize.ts
//
// The bank-agnostic load layer. Everything here operates on the normalized
// RawStatementRow shape, so it's identical for every bank:
//   • value parsers (amount / balance / date) shared by all adapters
//   • categorize()   — keyword → app category
//   • toImportRow()  — RawStatementRow → a reviewable import line
//   • fingerprint()  — deterministic dedup key
//   • reconcile()    — running-balance correctness proof

import crypto from "crypto";
import type { RawStatementRow } from "./types";

// The app's category list (mirrors validations/transaction.ts categoryNames).
export type Category =
  | "Food"
  | "Housing"
  | "Transport"
  | "Lifestyle"
  | "Shopping"
  | "Learning"
  | "Personal"
  | "Salary"
  | "Transfer"
  | "Other";

// ── Value parsers ──────────────────────────────────────────────────────────

// "8,000.00" → 8000 ; "1,838.35 Cr." → 1838.35 ; "" / " " → null.
// Strips thousands commas, currency symbols, and Cr./Dr. suffixes.
export function parseAmount(raw: string): number | null {
  if (raw == null) return null;
  const cleaned = raw
    .replace(/[,₹$€£\s]/g, "")
    .replace(/cr\.?$/i, "")
    .replace(/dr\.?$/i, "")
    .trim();
  if (cleaned === "" || cleaned === "-") return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

// Running balance, signed. "1,838.35 Cr." → +1838.35 ; "500.00 Dr." → -500.
// A bare number with no suffix is taken as-is (already signed or assumed Cr).
export function parseBalance(raw: string): number | null {
  if (raw == null) return null;
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed === "-") return null;
  const magnitude = parseAmount(trimmed);
  if (magnitude == null) return null;
  const isDr = /dr\.?$/i.test(trimmed);
  return isDr ? -Math.abs(magnitude) : magnitude;
}

// Parse a statement date. Supports the three common digit layouts plus a
// fallback to Date.parse for textual months. `format` disambiguates the
// all-numeric case (Indian banks are DMY). Returns null on anything unparseable.
export function parseDate(
  raw: string,
  format: "DMY" | "MDY" | "YMD" = "DMY",
): Date | null {
  if (!raw) return null;
  const s = raw.trim();

  // Numeric: dd/mm/yyyy, dd-mm-yyyy, yyyy/mm/dd, etc. (1–2 digit d/m, 2 or 4 yr)
  const m = s.match(/^(\d{1,4})[/.\-](\d{1,2})[/.\-](\d{1,4})$/);
  if (m) {
    let a = parseInt(m[1], 10);
    let b = parseInt(m[2], 10);
    let c = parseInt(m[3], 10);
    let year: number, month: number, day: number;
    if (format === "YMD") {
      [year, month, day] = [a, b, c];
    } else if (format === "MDY") {
      [month, day, year] = [a, b, c];
    } else {
      [day, month, year] = [a, b, c];
    }
    if (year < 100) year += year >= 70 ? 1900 : 2000;
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    // Build as UTC midnight so the stored date doesn't drift across timezones.
    const d = new Date(Date.UTC(year, month - 1, day));
    // Guard against rollover (e.g. 31/02 → 03 Mar).
    if (d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
    return d;
  }

  // Textual month fallback ("27 Jun 2025", "Jun 27, 2025"…).
  const parsed = Date.parse(s);
  if (!Number.isNaN(parsed)) {
    const d = new Date(parsed);
    return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  }
  return null;
}

// ── Categorization ─────────────────────────────────────────────────────────
// Bank narrations are dominated by the payment RAIL (UPI/NEFT/IMPS), numeric
// references and bank/IFSC codes — none of which say what the money was for.
// Keyword-matching the raw string therefore dumps almost everything into
// "Transfer" (the rail keyword). Instead we first extract the human-meaningful
// signal — the payee name and the trailing note of a UPI/IMPS string — and
// match merchant/purpose keywords against THAT. Direction matters too: incoming
// money can't be "Food", so credits only ever map to Salary or Other.
//
// A typical Indian narration: "UPI/<ref-number>/<payee>/<bank>/<note>".
//   "UPI/517937979638/NELSONPONRAJP/YESB/icecream" → signal "nelsonponrajp icecream" → Food
//   "UPI/517855028064/UMAPATHIK/TMBL/taxi"         → signal "umapathik taxi"        → Transport

// Strip the rail prefix, bank/IFSC codes and pure-numeric references from a
// narration, leaving the payee + note tokens that actually describe it.
export function extractSignal(description: string): string {
  // "035100050314773:Int.Pd:23-03-2025…" → drop the leading account-number prefix.
  let s = description.trim().replace(/^\d{6,}\s*:?\s*/, "");

  if (s.includes("/")) {
    const RAIL = /^(upi|imps|neft|rtgs|pos|ach|ecs|nach|atm|mmt|ift|ib|mb|ecom)$/i;
    // Bank/IFSC handles are UPPERCASE (UTIB, YESB, TMBL, SBIN0001234). Matching
    // uppercase-only avoids eating lowercase notes like "taxi"/"rent"/"food".
    const BANK = /^[A-Z]{4}\d{0,7}$/;
    const parts = s.split("/").map((p) => p.trim());
    const lastIdx = parts.length - 1;
    const tokens = parts.filter((p, i) => {
      if (!p) return false;
      if (i === 0 && RAIL.test(p)) return false; // leading rail token
      if (/^\d+$/.test(p)) return false; // numeric reference
      // Drop bank codes, but NEVER the last segment — that's the note, the most
      // descriptive token (e.g. ".../TMBL/taxi" must keep "taxi").
      if (i !== lastIdx && BANK.test(p)) return false;
      return true;
    });
    s = tokens.join(" ");
  }
  return s.toLowerCase();
}

// Spending rules (money OUT), checked in order; first match wins.
const SPEND_RULES: { category: Category; re: RegExp }[] = [
  {
    category: "Food",
    re: /swiggy|zomato|eatfit|domino|pizza|\bkfc\b|mcdonald|\bmcd\b|burger|biry?ani|restauran|cafe|coffee|\bchai\b|\btea\b|bakery|sweet|\bmess\b|canteen|dhaba|hotel|juice|ice ?cream|\bmilk\b|grocery|kirana|\bfood\b/i,
  },
  {
    category: "Transport",
    re: /uber|\bola\b|rapido|redbus|irctc|\bmetro\b|\btaxi\b|\bcab\b|\bauto\b|petrol|diesel|\bfuel\b|fastag|\btoll\b|parking|\bbus\b|hpcl|iocl|\bhp\b|bharat ?petrol|indian ?oil|\bshell\b/i,
  },
  {
    category: "Shopping",
    re: /amazon|flipkart|myntra|ajio|meesho|nykaa|\bdmart\b|big ?basket|blinkit|zepto|reliance ?(fresh|retail|smart|digital|trends)|croma|lifestyle|\bmall\b|\bmart\b|\bstore\b|textile|cosmetic|fancy|garment|footwear|jewell?er|\bshop\b/i,
  },
  {
    category: "Housing",
    re: /\brent\b|electricity|\beb\b|bescom|tangedco|water ?bill|\blpg\b|\bgas\b|broadband|\bwifi\b|fiber|fibre|\bact\b|maintenance|society|landlord|house ?tax|property ?tax/i,
  },
  {
    category: "Lifestyle",
    re: /netflix|spotify|prime ?video|hotstar|disney|sony ?liv|zee5|bookmyshow|\bpvr\b|\binox\b|movie|cinema|\bgym\b|fitness|cult\.?fit|salon|\bspa\b|\bgame\b|gaming|\bsteam\b|playstation|subscription|\bclub\b/i,
  },
  {
    category: "Learning",
    re: /udemy|coursera|unacademy|byju|vedantu|tuition|\bschool\b|college|universit|\bexam\b|\bfees?\b|academy|\bclass(es)?\b|library|book ?(s|store|shop)|stationery|\bcourse\b/i,
  },
  {
    category: "Personal",
    re: /pharmac|chemist|medical|medico|\bhospital\b|clinic|\bdoctor\b|medicine|apollo|\bmeds?\b|diagnostic|insurance|premium|\bpolicy\b|recharge|airtel|\bjio\b|\bvi\b|vodafone|\bbsnl\b|\bdth\b|barber|\bhair\b|beauty|parlou?r|donation|temple|church|mosque|charity/i,
  },
];

// Incoming money (money IN): only a couple of categories make sense.
function categorizeCredit(signal: string): Category {
  if (/salary|payroll|\bwages?\b|stipend/i.test(signal)) return "Salary";
  return "Other"; // interest, refunds, P2P receipts, incoming transfers, …
}

// Pick a category for a narration. `direction` defaults to "out" (spending).
export function categorize(
  description: string,
  direction: "in" | "out" = "out",
): Category {
  const signal = extractSignal(description);
  if (direction === "in") return categorizeCredit(signal);
  for (const rule of SPEND_RULES) {
    if (rule.re.test(signal)) return rule.category;
  }
  return "Other";
}

// ── Reviewable import line ─────────────────────────────────────────────────
// A RawStatementRow projected into the shape the user reviews and the commit
// endpoint stores. `type` follows the bank's debit/credit direction.
export interface ImportRow {
  date: string; // ISO yyyy-mm-dd
  description: string;
  amount: number; // positive magnitude
  type: "income" | "expense";
  category: Category;
  balance: number | null;
  signedAmount: number; // +credit / -debit, used for the fingerprint + reconcile
  fingerprint: string;
  rowIndex: number;
}

// Project one raw row into an ImportRow scoped to a target account (the account
// id is part of the fingerprint so the same statement imported into two
// different accounts doesn't collide).
export function toImportRow(
  row: RawStatementRow,
  accountId: string,
): ImportRow | null {
  const credit = row.credit ?? 0;
  const debit = row.debit ?? 0;
  // A row must move money one way or the other; skip zero/empty lines.
  if (credit <= 0 && debit <= 0) return null;
  const signedAmount = credit - debit;
  const isIncome = signedAmount > 0;
  const amount = Math.abs(signedAmount);
  // Slice BEFORE fingerprinting so the hash matches the exact description that
  // gets sent to the client and re-hashed at commit time.
  const description =
    (row.description.replace(/\s+/g, " ").trim() || "Bank transaction").slice(0, 200);
  const dateIso = row.date.toISOString().slice(0, 10);

  return {
    date: dateIso,
    description,
    amount,
    type: isIncome ? "income" : "expense",
    category: categorize(description, isIncome ? "in" : "out"),
    balance: row.balance,
    signedAmount,
    fingerprint: fingerprint({
      accountId,
      dateIso,
      signedAmount,
      description,
      balance: row.balance,
    }),
    rowIndex: row.rowIndex,
  };
}

// ── Dedup fingerprint ──────────────────────────────────────────────────────
// Deterministic key making re-imports idempotent. `balance` (the running
// balance after the line) usually keeps two otherwise-identical lines distinct,
// but a balance-LESS statement (no balance column) can't rely on it — so we
// also fold in an `occurrence` index (the Nth appearance of an identical group
// in stable statement order). Distinct same-day/same-amount/same-description
// lines get occurrences 0,1,… (both survive); a true re-import replays the same
// ordered rows → same occurrences → still collapses. The suffix is omitted for
// occurrence 0 so pre-existing fingerprints stay byte-identical (backward compat).
export function fingerprint(parts: {
  accountId: string;
  dateIso: string;
  signedAmount: number;
  description: string;
  balance: number | null;
  occurrence?: number;
}): string {
  const occ = parts.occurrence ?? 0;
  const key = [
    parts.accountId,
    parts.dateIso,
    parts.signedAmount.toFixed(2),
    parts.description.replace(/\s+/g, " ").trim().toLowerCase(),
    parts.balance == null ? "" : parts.balance.toFixed(2),
    occ > 0 ? `#${occ}` : "",
  ].join("|");
  return crypto.createHash("sha1").update(key).digest("hex");
}

// The occurrence-grouping key: the same fields the fingerprint hashes, minus the
// (constant) accountId and the occurrence suffix. Callers count identical keys
// in statement order to derive each row's occurrence index. MUST be computed
// identically in preview and commit so their fingerprints agree.
export function dedupGroupKey(parts: {
  dateIso: string;
  signedAmount: number;
  description: string;
  balance: number | null;
}): string {
  return [
    parts.dateIso,
    parts.signedAmount.toFixed(2),
    parts.description.replace(/\s+/g, " ").trim().toLowerCase(),
    parts.balance == null ? "" : parts.balance.toFixed(2),
  ].join("|");
}

// Map raw statement rows → reviewable ImportRows, assigning each an occurrence
// index and a matching fingerprint. Use this from the preview route so distinct
// identical-looking lines never collapse to one hash.
export function mapImportRows(
  rawRows: RawStatementRow[],
  accountId: string,
): ImportRow[] {
  const counts = new Map<string, number>();
  const out: ImportRow[] = [];
  for (const raw of rawRows) {
    const ir = toImportRow(raw, accountId);
    if (!ir) continue;
    const gk = dedupGroupKey({
      dateIso: ir.date,
      signedAmount: ir.signedAmount,
      description: ir.description,
      balance: ir.balance,
    });
    const occ = counts.get(gk) ?? 0;
    counts.set(gk, occ + 1);
    if (occ > 0) {
      // Re-hash with the occurrence suffix (occ 0 keeps toImportRow's hash).
      ir.fingerprint = fingerprint({
        accountId,
        dateIso: ir.date,
        signedAmount: ir.signedAmount,
        description: ir.description,
        balance: ir.balance,
        occurrence: occ,
      });
    }
    out.push(ir);
  }
  return out;
}

// ── Reconciliation: the correctness proof ──────────────────────────────────
// Walks consecutive rows that both carry a balance and asserts
//   prevBalance + credit - debit === balance
// If it ever fails, the parse/column-mapping is wrong and the caller MUST
// abort before writing anything. `checked` reports how many transitions were
// actually verified (0 means the statement carried no usable balances, so the
// import is unverified — surface that to the user).
export interface ReconcileResult {
  ok: boolean;
  checked: number;
  firstFailRowIndex?: number;
  detail?: string;
}

export function reconcile(rows: RawStatementRow[]): ReconcileResult {
  let prev: number | null = null;
  let checked = 0;
  const EPS = 0.01; // tolerate sub-paise float noise

  for (const row of rows) {
    if (row.balance == null) {
      prev = null; // a gap breaks the chain; resume from the next balance
      continue;
    }
    if (prev != null) {
      const delta = (row.credit ?? 0) - (row.debit ?? 0);
      const expected = prev + delta;
      if (Math.abs(expected - row.balance) > EPS) {
        return {
          ok: false,
          checked,
          firstFailRowIndex: row.rowIndex,
          detail: `At source row ${row.rowIndex + 1}: expected running balance ${expected.toFixed(
            2,
          )} but statement shows ${row.balance.toFixed(2)}.`,
        };
      }
      checked++;
    }
    prev = row.balance;
  }
  return { ok: true, checked };
}
