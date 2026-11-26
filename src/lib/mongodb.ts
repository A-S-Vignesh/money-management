import mongoose from "mongoose";

// Connection cache that survives both serverless warm invocations and Next.js
// dev HMR. Module-level state is reset every time HMR re-evaluates this file,
// which used to open a fresh pool per edit; globalThis is not.
//
// We cache the PROMISE, not a boolean: concurrent first requests on a cold
// lambda all await the same in-flight connect instead of each racing to open
// their own pool (the old `isConnected` flag only flipped after the first
// connect finished, and its early branch never returned, so every call
// reconnected and logged).
type MongooseCache = {
  promise: Promise<typeof mongoose> | null;
};

const globalForMongoose = globalThis as typeof globalThis & {
  __mongooseCache?: MongooseCache;
};

const cache: MongooseCache =
  globalForMongoose.__mongooseCache ??
  (globalForMongoose.__mongooseCache = { promise: null });

export const connectToDatabase = async (): Promise<void> => {
  // Fast path: already connected (readyState 1). No logging — this runs on
  // every API request.
  if (mongoose.connection.readyState === 1) return;

  const uri = process.env.MONGODB_URI;
  if (!uri) {
    throw new Error("MONGODB_URI is not defined in environment variables.");
  }

  if (!cache.promise) {
    cache.promise = mongoose.connect(uri, {
      // Serverless: each instance handles one request at a time, so a small
      // pool is plenty and keeps us well under Atlas connection limits when
      // many lambdas are warm.
      maxPoolSize: 10,
      // Fail a request in 5s when the cluster is unreachable instead of the
      // driver's 30s default (which outlives most function timeouts).
      serverSelectionTimeoutMS: 5000,
    });
  }

  try {
    await cache.promise;
  } catch (error) {
    // Don't cache a failed connect — the next request retries.
    cache.promise = null;
    console.error("MongoDB connection error:", error);
    throw new Error("Failed to connect to Database");
  }
};
