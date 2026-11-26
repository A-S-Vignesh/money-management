import type { Metadata } from "next";
import { WifiOff } from "lucide-react";

// Served by the service worker (public/sw.js precaches /offline) whenever a
// navigation fails without a network. Must stay static and public: no
// session, no data fetching.
export const metadata: Metadata = {
  title: "Offline",
  robots: { index: false },
};

export default function OfflinePage() {
  return (
    <main className="min-h-[70vh] flex items-center justify-center px-4 text-center">
      <div className="max-w-sm">
        <div className="w-14 h-14 mx-auto mb-4 rounded-full bg-indigo-50 dark:bg-indigo-950/40 flex items-center justify-center">
          <WifiOff className="w-7 h-7 text-indigo-600 dark:text-indigo-400" />
        </div>
        <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100 mb-2">
          You&apos;re offline
        </h1>
        <p className="text-sm text-gray-600 dark:text-gray-400">
          Please check your internet connection. Your data is safe and will
          load as soon as you&apos;re back online.
        </p>
      </div>
    </main>
  );
}
