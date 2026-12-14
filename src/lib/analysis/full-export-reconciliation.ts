/**
 * Processes stored here that the last full-history Zeron export did not contain.
 *
 * A line-ID import replaces every stored row of every process it contains, so right after
 * it every process the export contained belongs to that import (or to a later one). A
 * process still owned by an earlier import was not in the export: it was deleted in Zeron,
 * or re-entered under a new number, and its rows are stale.
 *
 * That only holds for an export of the whole history. The daily e-mailed report covers the
 * current month only and must not flag older processes. An import counts as a full export
 * when its earliest date (accounting date, else delivery date) is on or before the
 * earliest date of every process imported before it, i.e. it reaches at least as far back
 * as the data it is compared with. The newest import that passes is the one used; the very
 * first import has nothing to be compared with and never counts.
 *
 * Only processes dated up to the export's latest date are flagged, since anything newer may
 * have been entered in Zeron after the export was taken.
 *
 * The coverage is read from the rows each import still owns. Later imports take over the
 * processes they re-import, so this can only narrow what an export seems to cover, never
 * widen it: the check may miss a stale process, but should not flag a live one.
 */

export type StoredProcess = {
  processNumber: string;
  importRunId: string;
  importedAt: Date;
  importSourceName: string;
  /** Earliest accounting date of the process's lines, else delivery date. */
  firstDate: Date;
  /** Latest accounting date of the process's lines, else delivery date. */
  lastDate: Date;
  supplierName: string | null;
  lineCount: number;
  totalCost: number;
  lineKeyed: boolean;
};

export type FullExport = {
  importRunId: string;
  importedAt: Date;
  sourceName: string;
  firstDate: Date;
  lastDate: Date;
};

export type FullExportReconciliation = {
  /** The newest import that covers the whole stored history, or null if none does. */
  fullExport: FullExport | null;
  /** Processes stored before that import which it did not contain, newest first. */
  missing: StoredProcess[];
};

function importsNewestFirst(processes: StoredProcess[]): FullExport[] {
  const runs = new Map<string, FullExport>();
  for (const process of processes) {
    if (!process.lineKeyed) continue;
    const run = runs.get(process.importRunId);
    if (!run) {
      runs.set(process.importRunId, {
        importRunId: process.importRunId,
        importedAt: process.importedAt,
        sourceName: process.importSourceName,
        firstDate: process.firstDate,
        lastDate: process.lastDate,
      });
      continue;
    }
    if (process.firstDate < run.firstDate) run.firstDate = process.firstDate;
    if (process.lastDate > run.lastDate) run.lastDate = process.lastDate;
  }
  return [...runs.values()].sort((a, b) => b.importedAt.getTime() - a.importedAt.getTime());
}

export function reconcileWithFullExport(processes: StoredProcess[]): FullExportReconciliation {
  for (const candidate of importsNewestFirst(processes)) {
    const importedAt = candidate.importedAt.getTime();
    const older = processes.filter((process) => process.importedAt.getTime() < importedAt);
    // With nothing imported before it there is nothing to reconcile.
    if (older.length === 0) continue;
    const coversHistory = older.every(
      (process) => candidate.firstDate.getTime() <= process.firstDate.getTime(),
    );
    if (!coversHistory) continue;

    // A process with any rows from this import or a later one is still in Zeron.
    const current = new Set(
      processes
        .filter((process) => process.importedAt.getTime() >= importedAt)
        .map((process) => process.processNumber),
    );
    const missing = older
      .filter(
        (process) =>
          !current.has(process.processNumber) &&
          process.firstDate.getTime() <= candidate.lastDate.getTime(),
      )
      .sort(
        (a, b) =>
          b.firstDate.getTime() - a.firstDate.getTime() ||
          b.totalCost - a.totalCost ||
          a.processNumber.localeCompare(b.processNumber),
      );
    return { fullExport: candidate, missing };
  }

  return { fullExport: null, missing: [] };
}
