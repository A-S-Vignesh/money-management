import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "tests/**/*.test.ts"],
    globals: false,
    // Some suites import heavy modules (mongoose, next-auth). Running each test
    // file in its own forked process and disabling cross-file parallelism keeps
    // those imports from clobbering a shared worker (which surfaced as a
    // "failed to find the runner" crash under the default threaded pool).
    pool: "forks",
    fileParallelism: false,
  },
});
