"use client";

// Last-resort boundary for errors thrown in the root layout itself (theme
// provider, session provider, …). It REPLACES the root layout, so it must
// render its own <html>/<body> and can't rely on the app's providers —
// hence plain markup, Tailwind classes from globals.css, and a full reload
// as the retry (reset() alone can't recover a broken root layout).
import { useEffect } from "react";
import * as Sentry from "@sentry/nextjs";
import "./globals.css";

export default function GlobalError({
  error,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  return (
    <html lang="en">
      <body className="antialiased bg-white dark:bg-gray-950 text-gray-900 dark:text-gray-100">
        <main className="min-h-screen flex items-center justify-center px-4">
          <div className="w-full max-w-md text-center bg-white dark:bg-gray-900 border border-gray-100 dark:border-gray-800 rounded-2xl shadow-sm p-8">
            <p className="text-sm font-semibold text-indigo-600 dark:text-indigo-400 mb-2">
              Money Nest
            </p>
            <h1 className="text-xl font-bold mb-2">Something went wrong</h1>
            <p className="text-sm text-gray-600 dark:text-gray-400 mb-6">
              The app hit an unexpected error. Your data is safe — reloading
              usually fixes it.
            </p>
            <div className="flex flex-col sm:flex-row gap-2 justify-center">
              <button
                onClick={() => window.location.reload()}
                className="px-4 py-2 text-sm font-medium text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg transition-colors"
              >
                Reload
              </button>
              {/* Plain <a>: next/link needs the router the root layout provides. */}
              {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
              <a
                href="/"
                className="px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 border border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800 rounded-lg transition-colors"
              >
                Go home
              </a>
            </div>
            {error.digest && (
              <p className="mt-6 text-xs text-gray-400 dark:text-gray-500">
                Reference: <code className="font-mono">{error.digest}</code>
              </p>
            )}
          </div>
        </main>
      </body>
    </html>
  );
}
