import type { Metadata } from "next";
import Link from "next/link";
import { Compass, Home, LayoutDashboard } from "lucide-react";

export const metadata: Metadata = {
  title: "Page not found",
  robots: { index: false },
};

export default function NotFound() {
  return (
    <main className="min-h-[60vh] flex items-center justify-center px-4 py-16">
      <div className="w-full max-w-md text-center">
        <div className="w-16 h-16 mx-auto mb-5 rounded-2xl bg-indigo-50 dark:bg-indigo-950/40 flex items-center justify-center">
          <Compass className="w-8 h-8 text-indigo-600 dark:text-indigo-400" />
        </div>
        <p className="text-sm font-semibold text-indigo-600 dark:text-indigo-400 mb-1">
          404
        </p>
        <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100 mb-2">
          This page doesn&apos;t exist
        </h1>
        <p className="text-sm text-gray-600 dark:text-gray-400 mb-8">
          The link may be broken or the page may have moved. Let&apos;s get your
          finances back on track.
        </p>
        <div className="flex flex-col sm:flex-row gap-2 justify-center">
          <Link
            href="/dashboard"
            className="inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg transition-colors"
          >
            <LayoutDashboard size={16} />
            Go to dashboard
          </Link>
          <Link
            href="/"
            className="inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800 rounded-lg transition-colors"
          >
            <Home size={16} />
            Home
          </Link>
        </div>
      </div>
    </main>
  );
}
