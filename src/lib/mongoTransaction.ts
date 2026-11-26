// lib/mongoTransaction.ts
//
// One code path for multi-document writes, in every environment.
//
// Previously each route did `if (NODE_ENV === "production") startTransaction()`
// by hand — so the transactional branch was never exercised locally, reads
// inside it often forgot the session, and a TransientTransactionError (two
// concurrent writes to the same account) surfaced as a 500 because manual
// startTransaction() never retries.
//
// runInTransaction() instead:
//   • detects once whether the connected deployment supports transactions
//     (replica set / sharded cluster — Atlas always does);
//   • when it does, runs `fn` inside mongoose's connection.transaction(),
//     which wraps the driver's session.withTransaction(): automatic retry on
//     TransientTransactionError / UnknownTransactionCommitResult, and
//     mongoose document state reset between attempts;
//   • when it doesn't (a local standalone mongod), runs `fn` with no session
//     in development and REFUSES in production — money writes must never
//     silently lose atomicity in prod.
//
// Contract for callers: pass `session` to EVERY read and write inside `fn`
// (`{ session }` is a no-op when it's undefined), and make `fn` safe to run
// more than once — it can be retried.

import mongoose, { type ClientSession } from "mongoose";
import { connectToDatabase } from "@/lib/mongodb";

let supportPromise: Promise<boolean> | null = null;

async function detectTransactionSupport(): Promise<boolean> {
  await connectToDatabase();
  const db = mongoose.connection.db;
  if (!db) return false;
  try {
    const hello = await db.admin().command({ hello: 1 });
    return Boolean(hello.setName) || hello.msg === "isdbgrid";
  } catch {
    return false;
  }
}

export function supportsTransactions(): Promise<boolean> {
  if (!supportPromise) {
    supportPromise = detectTransactionSupport().catch((err) => {
      // Don't cache a failed probe — the next call retries.
      supportPromise = null;
      throw err;
    });
  }
  return supportPromise;
}

/**
 * Throw from inside a runInTransaction() callback to abort the transaction
 * and answer the request with a specific status/body — e.g. a 404 from an
 * in-session read, or a 409 when a compare-and-set loses a race. It is NOT
 * retried: withTransaction only retries errors labelled
 * TransientTransactionError / UnknownTransactionCommitResult.
 *
 *   try { await runInTransaction(...) }
 *   catch (err) { if (err instanceof TxAbort) return err.toResponse(); throw err; }
 */
export class TxAbort extends Error {
  readonly status: number;
  readonly body: Record<string, unknown>;

  constructor(status: number, body: Record<string, unknown>) {
    super(typeof body.message === "string" ? body.message : "Transaction aborted");
    this.name = "TxAbort";
    this.status = status;
    this.body = body;
  }

  toResponse(): Response {
    return Response.json(this.body, { status: this.status });
  }
}

let warnedStandalone = false;

export async function runInTransaction<T>(
  fn: (session: ClientSession | undefined) => Promise<T>,
): Promise<T> {
  if (await supportsTransactions()) {
    return mongoose.connection.transaction((session) => fn(session));
  }

  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "MongoDB deployment does not support transactions (needs a replica set). Refusing to run multi-document money writes without atomicity.",
    );
  }

  if (!warnedStandalone) {
    warnedStandalone = true;
    console.warn(
      "[mongo] Standalone mongod detected — running multi-document writes WITHOUT a transaction (dev only). Start mongod as a single-node replica set (`--replSet rs0` + rs.initiate()) to exercise the production code path.",
    );
  }
  return fn(undefined);
}
