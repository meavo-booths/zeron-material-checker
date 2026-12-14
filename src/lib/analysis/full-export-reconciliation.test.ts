import { test } from "node:test";
import assert from "node:assert/strict";
import {
  reconcileWithFullExport,
  type StoredProcess,
} from "@/lib/analysis/full-export-reconciliation";

type Run = { id: string; at: string; name: string };

const julyCsv: Run = { id: "run-july", at: "2026-07-22T08:00:00Z", name: "july.csv" };
const fullExport: Run = { id: "run-full", at: "2026-12-14T10:00:00Z", name: "Zeron full" };
const daily: Run = { id: "run-daily", at: "2026-12-15T06:00:00Z", name: "Zeron daily" };

function stored(
  processNumber: string,
  run: Run,
  firstDate: string,
  extra: Partial<StoredProcess> = {},
): StoredProcess {
  return {
    processNumber,
    importRunId: run.id,
    importedAt: new Date(run.at),
    importSourceName: run.name,
    firstDate: new Date(firstDate),
    lastDate: new Date(extra.lastDate ?? firstDate),
    supplierName: "Доставчик ООД",
    lineCount: 3,
    totalCost: 120.5,
    lineKeyed: true,
    ...extra,
  };
}

/** A full export from 2025-11-03 to 2026-12-12, imported after the July CSV. */
function fullHistory(): StoredProcess[] {
  return [
    stored("30001", fullExport, "2025-11-03"),
    stored("44563", fullExport, "2026-08-07"),
    stored("45999", fullExport, "2026-12-12"),
  ];
}

test("flags a process stored before a full export that the export did not contain", () => {
  const result = reconcileWithFullExport([
    ...fullHistory(),
    stored("38029", julyCsv, "2026-07-06", { lineCount: 11, totalCost: 2610.11 }),
  ]);

  assert.equal(result.fullExport?.importRunId, "run-full");
  assert.deepEqual(
    result.missing.map((p) => p.processNumber),
    ["38029"],
  );
  assert.equal(result.missing[0]!.totalCost, 2610.11);
});

test("a full export's own processes are never flagged", () => {
  const result = reconcileWithFullExport([
    ...fullHistory(),
    stored("38029", julyCsv, "2026-07-06"),
  ]);
  assert.equal(result.fullExport?.importRunId, "run-full");
  assert.ok(result.missing.every((p) => p.importRunId !== "run-full"));
});

test("the first import has nothing to compare with and is not a full export", () => {
  const result = reconcileWithFullExport(fullHistory());
  assert.equal(result.fullExport, null);
  assert.deepEqual(result.missing, []);
});

test("the current-month daily report is not a full export and flags nothing older", () => {
  const result = reconcileWithFullExport([
    stored("30001", julyCsv, "2025-11-03"),
    stored("38029", julyCsv, "2026-07-06"),
    stored("46010", daily, "2026-12-01"),
    stored("46011", daily, "2026-12-15"),
  ]);

  assert.equal(result.fullExport, null);
  assert.deepEqual(result.missing, []);
});

test("a daily import after the full export does not hide the full export's findings", () => {
  const result = reconcileWithFullExport([
    ...fullHistory().filter((p) => p.processNumber !== "45999"),
    // The daily report re-imported December's process and took it over.
    stored("45999", daily, "2026-12-12"),
    stored("46011", daily, "2026-12-15"),
    stored("38029", julyCsv, "2026-07-06"),
  ]);

  assert.equal(result.fullExport?.importRunId, "run-full");
  assert.deepEqual(
    result.missing.map((p) => p.processNumber),
    ["38029"],
  );
});

test("a process re-imported by a later import is still in Zeron and not flagged", () => {
  const result = reconcileWithFullExport([
    ...fullHistory(),
    // An older run still owns old-format rows of 45000, but the daily report has it too.
    stored("45000", julyCsv, "2026-07-10", { lineKeyed: false }),
    stored("45000", daily, "2026-07-10"),
  ]);

  assert.deepEqual(result.missing, []);
});

test("an export that starts later than the stored history is not full", () => {
  const result = reconcileWithFullExport([
    stored("20001", julyCsv, "2025-01-15"),
    stored("38029", julyCsv, "2026-07-06"),
    stored("30001", fullExport, "2025-11-03"),
    stored("44563", fullExport, "2026-08-07"),
  ]);

  assert.equal(result.fullExport, null);
  assert.deepEqual(result.missing, []);
});

test("falls back to an older full export when the newest line import is partial", () => {
  const result = reconcileWithFullExport([
    stored("38029", julyCsv, "2026-07-06"),
    ...fullHistory(),
    stored("46011", daily, "2026-12-15"),
  ]);

  assert.equal(result.fullExport?.importRunId, "run-full");
  assert.deepEqual(
    result.missing.map((p) => p.processNumber),
    ["38029"],
  );
});

test("processes dated after the export's last date are not flagged", () => {
  const exportedEarly: Run = { id: "run-csv", at: "2026-12-14T10:00:00Z", name: "full.csv" };
  const result = reconcileWithFullExport([
    stored("30001", exportedEarly, "2025-11-03"),
    stored("45100", exportedEarly, "2026-12-07"),
    // Imported by the daily feed the day before the (week-old) CSV was uploaded.
    stored("46000", { ...daily, at: "2026-12-13T06:00:00Z" }, "2026-12-10"),
    stored("38029", julyCsv, "2026-07-06"),
  ]);

  assert.equal(result.fullExport?.importRunId, "run-csv");
  assert.deepEqual(
    result.missing.map((p) => p.processNumber),
    ["38029"],
  );
});

test("lists missing processes newest first", () => {
  const result = reconcileWithFullExport([
    ...fullHistory(),
    stored("31000", julyCsv, "2026-02-01"),
    stored("38029", julyCsv, "2026-07-06"),
    stored("35000", julyCsv, "2026-05-20"),
  ]);

  assert.deepEqual(
    result.missing.map((p) => p.processNumber),
    ["38029", "35000", "31000"],
  );
});

test("old-format runs alone never count as a full export", () => {
  const result = reconcileWithFullExport([
    stored("30001", julyCsv, "2025-11-03", { lineKeyed: false }),
    stored("38029", { id: "run-old", at: "2026-01-01T00:00:00Z", name: "old" }, "2026-07-06", {
      lineKeyed: false,
    }),
  ]);

  assert.equal(result.fullExport, null);
});
