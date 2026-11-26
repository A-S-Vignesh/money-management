// lib/import/registry.ts
//
// The list of known-bank adapters and the detection entry point. Adding support
// for a new bank = write one adapter (detect + parse) and register it here.
// When none match, callers fall back to the generic mapping flow.

import type { BankAdapter, WorkbookMeta } from "./types";
import { tmbAdapter } from "./adapters/tmb";

export const ADAPTERS: BankAdapter[] = [tmbAdapter];

// Return the first adapter whose signature matches, or null if the format is
// unknown (→ generic column-mapping flow).
export function detectAdapter(
  grid: string[][],
  wbMeta: WorkbookMeta,
): BankAdapter | null {
  return ADAPTERS.find((a) => a.detect(grid, wbMeta)) ?? null;
}
