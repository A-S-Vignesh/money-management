// hooks/useChartTheme.ts
//
// Recharts can't consume Tailwind `dark:` classes — grid strokes, axis tick
// fills and tooltip styles are plain SVG/inline-style values. This hook maps
// the resolved next-themes theme to the same gray ramp the rest of the app
// uses so charts flip with the `.dark` class like everything else.
"use client";

import { useTheme } from "next-themes";
import type { CSSProperties } from "react";

export function useChartTheme() {
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme === "dark";

  return {
    isDark,
    /** CartesianGrid stroke — gray-100 / gray-800 */
    grid: isDark ? "#1f2937" : "#f3f4f6",
    /** Default axis tick fill — gray-500 / gray-400 */
    tick: isDark ? "#9ca3af" : "#6b7280",
    /** Emphasized axis tick fill (category labels) — gray-700 / gray-300 */
    tickStrong: isDark ? "#d1d5db" : "#374151",
    /** Bar-hover cursor fill — gray-50 / subtle white wash */
    cursorFill: isDark ? "rgba(255,255,255,0.06)" : "#f9fafb",
    /** Pie slice separator — matches card bg (white / gray-900) */
    pieStroke: isDark ? "#111827" : "#ffffff",
    /** Tooltip contentStyle — card surface + border in both themes */
    tooltip: {
      borderRadius: 8,
      border: `1px solid ${isDark ? "#374151" : "#e5e7eb"}`,
      backgroundColor: isDark ? "#111827" : "#ffffff",
      color: isDark ? "#f3f4f6" : "#111827",
      fontSize: 12,
    } satisfies CSSProperties,
  };
}
