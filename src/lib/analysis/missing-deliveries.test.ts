import { test } from "node:test";
import assert from "node:assert/strict";
import {
  findMissingDeliveries,
  type LineImportCoverage,
  type StoredDelivery,
} from "@/lib/analysis/missing-deliveries";

const julySheet = { id: "run-july", at: new Date("2026-07-22T08:00:00Z"), name: "July tab" };
const backfill: LineImportCoverage = {
  importRunId: "run-backfill",
  importedAt: new Date("2026-12-12T10:00:00Z"),
  sourceName: "backfill.csv",
  firstDate: new Date("2025-11-20"),
  lastDate: new Date("2026-12-10"),
};

function delivery(processNumber: string, date: string, extra: Partial<StoredDelivery> = {}): StoredDelivery {
  return {
    processNumber,
    deliveryDate: new Date(date),
    importRunId: julySheet.id,
    importedAt: julySheet.at,
    importSourceName: julySheet.name,
    lineCount: 11,
    totalCost: 2610.11,
    lineKeyed: false,
    ...extra,
  };
}

test("flags an older delivery that a newer export covered but didn't contain", () => {
  const findings = findMissingDeliveries([delivery("38029", "2026-07-06")], [backfill]);
  assert.equal(findings.length, 1);
  assert.equal(findings[0]!.processNumber, "38029");
  assert.equal(findings[0]!.missingFrom.importRunId, "run-backfill");
});

test("ignores deliveries owned by the covering export itself", () => {
  const own = delivery("44563", "2026-08-07", {
    importRunId: backfill.importRunId,
    importedAt: backfill.importedAt,
    lineKeyed: true,
  });
  assert.equal(findMissingDeliveries([own], [backfill]).length, 0);
});

test("ignores deliveries outside the export's dates or near its edges", () => {
  const daily: LineImportCoverage = {
    importRunId: "run-daily",
    importedAt: new Date("2026-12-14T06:00:00Z"),
    sourceName: "daily",
    firstDate: new Date("2026-11-14"),
    lastDate: new Date("2026-12-13"),
  };
  const older = { importRunId: backfill.importRunId, importedAt: backfill.importedAt, lineKeyed: true };
  const findings = findMissingDeliveries(
    [
      delivery("before", "2026-10-01", older),
      delivery("near-start", "2026-11-17", older),
      delivery("inside", "2026-11-30", older),
      delivery("near-end", "2026-12-10", older),
    ],
    [daily],
  );
  assert.deepEqual(
    findings.map((f) => f.processNumber),
    ["inside"],
  );
});

test("ignores exports made before the delivery was imported", () => {
  const later = delivery("50000", "2026-07-06", {
    importRunId: "run-later",
    importedAt: new Date("2026-12-13T10:00:00Z"),
  });
  assert.equal(findMissingDeliveries([later], [backfill]).length, 0);
});
