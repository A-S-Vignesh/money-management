// lib/exportFiles.ts
// Location + cleanup for generated export files (CSV). Kept separate from
// exportData.ts (which imports the API client) so auth.ts can clear exports
// on sign-out without an import cycle.
//
// Every export goes into its own cache sub-folder so cleanup is a single
// directory delete and can never touch anything else in the cache.

import { Directory, Paths } from "expo-file-system";

export function exportDir(): Directory {
  return new Directory(Paths.cache, "exports");
}

/** Delete every export file left on disk. Best-effort, never throws. */
export function clearExportFiles(): void {
  try {
    const dir = exportDir();
    if (dir.exists) dir.delete();
  } catch {
    // Cache already gone / not writable — nothing to clean.
  }
}
