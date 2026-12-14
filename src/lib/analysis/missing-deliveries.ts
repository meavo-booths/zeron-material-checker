/**
 * Deliveries that a later Zeron line export should have contained but didn't.
 *
 * A line-ID export replaces every process it contains, but it can't know about processes
 * that were deleted in Zeron or re-entered under a new number: their old rows stay in the
 * database and are counted twice. A stored delivery is flagged when a newer line-ID import
 * covered its date and did not include it.
 *
 * An import's coverage is the date span of the rows it still owns. Later imports take over
 * the rows they re-import, so this span can only be narrower than what the export really
 * covered, never wider. Deliveries close to either end of the span are ignored, because the
 * export may filter on a different date (e.g. the accounting date) than the one we store.
 */

export const EDGE_MARGIN_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

export type StoredDelivery = {
  processNumber: string;
  deliveryDate: Date;
  importRunId: string;
  importedAt: Date;
  importSourceName: string;
  lineCount: number;
  totalCost: number;
  lineKeyed: boolean;
};

export type LineImportCoverage = {
  importRunId: string;
  importedAt: Date;
  sourceName: string;
  firstDate: Date;
  lastDate: Date;
};

export type MissingDeliveryFinding = StoredDelivery & {
  missingFrom: LineImportCoverage;
};

export function findMissingDeliveries(
  deliveries: StoredDelivery[],
  coverages: LineImportCoverage[],
  edgeMarginDays = EDGE_MARGIN_DAYS,
): MissingDeliveryFinding[] {
  const margin = edgeMarginDays * DAY_MS;
  const newestFirst = [...coverages].sort(
    (a, b) => b.importedAt.getTime() - a.importedAt.getTime(),
  );

  const findings: MissingDeliveryFinding[] = [];
  for (const delivery of deliveries) {
    const date = delivery.deliveryDate.getTime();
    const missingFrom = newestFirst.find(
      (coverage) =>
        coverage.importRunId !== delivery.importRunId &&
        coverage.importedAt.getTime() > delivery.importedAt.getTime() &&
        date >= coverage.firstDate.getTime() + margin &&
        date <= coverage.lastDate.getTime() - margin,
    );
    if (missingFrom) findings.push({ ...delivery, missingFrom });
  }

  return findings.sort(
    (a, b) => b.deliveryDate.getTime() - a.deliveryDate.getTime() || b.totalCost - a.totalCost,
  );
}
