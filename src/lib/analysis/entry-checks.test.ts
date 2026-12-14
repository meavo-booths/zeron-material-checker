import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeEntryChecks } from "@/lib/analysis/entry-checks";
import type { DeliveryPricePoint } from "@/lib/analysis/outliers";
import {
  parseDecimal,
  parseDeliveryRowsFromMatrix,
  ZERON_LINE_KEY_PREFIX,
} from "@/lib/import/deliveries";

function point(id: string, unitCost: number, extra: Partial<DeliveryPricePoint> = {}) {
  return {
    id,
    processNumber: `P-${id}`,
    deliveryDate: new Date("2026-03-01"),
    itemCode: "0101",
    itemName: "Egger кант",
    unitCost,
    quantity: 100,
    unit: "м",
    totalCost: 100 * unitCost,
    warehouse: "1",
    attachmentPresent: false,
    sourceTab: null,
    sourceFileName: null,
    ...extra,
  } satisfies DeliveryPricePoint;
}

test("flags a price entered in leva", () => {
  const findings = analyzeEntryChecks([
    point("a", 0.35),
    point("b", 0.36),
    point("c", 0.35),
    point("d", 0.35 * 1.95583),
  ]);
  assert.deepEqual(
    findings.map((f) => [f.id, f.reason]),
    [["d", "currency_leva"]],
  );
});

test("flags a misplaced decimal point", () => {
  const findings = analyzeEntryChecks([
    point("a", 0.2055),
    point("b", 0.21),
    point("c", 0.2),
    point("d", 2.055),
  ]);
  // Against the previous delivery as well as the median: reported once, as a jump.
  assert.deepEqual(
    findings.map((f) => [f.id, f.reason]),
    [["d", "price_step"]],
  );
});

test("flags a misplaced decimal against the median when it is not the latest step", () => {
  const findings = analyzeEntryChecks([
    point("a", 0.2, { deliveryDate: new Date("2026-03-01") }),
    point("b", 2.0, { deliveryDate: new Date("2026-03-02"), processNumber: "P-b" }),
    point("c", 0.21, { deliveryDate: new Date("2026-03-03") }),
    point("d", 0.2, { deliveryDate: new Date("2026-03-04") }),
  ]);
  // b is a jump from a; c is the return to the old price, so it is not flagged.
  assert.deepEqual(
    findings.map((f) => [f.id, f.reason]),
    [["b", "price_step"]],
  );
});

test("flags a 10× price copied forward once, with every later delivery in its impact", () => {
  const deliveries = [
    ...[0.068, 0.0716, 0.068, 0.068, 0.068, 0.068, 0.068].map((price, i) =>
      point(`old${i}`, price, {
        itemCode: "0318",
        quantity: 1600,
        totalCost: 1600 * price,
        deliveryDate: new Date(Date.UTC(2026, 0, 1 + i * 20)),
      }),
    ),
    ...[0.68, 0.68, 0.7125, 0.7125, 0.7125, 0.7125, 0.7125].map((price, i) =>
      point(`new${i}`, price, {
        itemCode: "0318",
        quantity: 1600,
        totalCost: 1600 * price,
        deliveryDate: new Date(Date.UTC(2026, 5, 3 + i * 20)),
      }),
    ),
  ];
  const findings = analyzeEntryChecks(deliveries);
  assert.deepEqual(
    findings.map((f) => [f.id, f.reason]),
    [["new0", "price_step"]],
  );
  assert.match(findings[0]!.explanation, /The 6 later deliveries kept the new price/);
  // (0.68 − 0.068) × 1600 × 2 + (0.7125 − 0.068) × 1600 × 5
  assert.ok(Math.abs(findings[0]!.impact - 7114.4) < 0.01, String(findings[0]!.impact));
});

test("labels an exact double apart from leva", () => {
  const doubled = analyzeEntryChecks([
    point("a", 101.51),
    point("b", 101.51),
    point("c", 101.51),
    point("d", 203.02),
  ]);
  assert.deepEqual(
    doubled.map((f) => [f.id, f.reason]),
    [["d", "doubled_or_halved"]],
  );
  const halved = analyzeEntryChecks([point("a", 0.504), point("b", 0.504), point("c", 0.252)]);
  assert.deepEqual(
    halved.map((f) => [f.id, f.reason]),
    [["c", "doubled_or_halved"]],
  );
});

test("compares net prices, so a change in allocated freight is not a price error", () => {
  const findings = analyzeEntryChecks([
    point("a", 1.0, { netUnitPrice: 1.0 }),
    point("b", 1.0, { netUnitPrice: 1.0 }),
    point("c", 1.0, { netUnitPrice: 1.0 }),
    // Landed cost doubled by a large customs charge, invoice price unchanged.
    point("d", 2.0, { netUnitPrice: 1.0 }),
  ]);
  assert.deepEqual(findings, []);
});

test("flags a total that does not match quantity × unit cost", () => {
  const findings = analyzeEntryChecks([point("a", 2, { totalCost: 250 })]);
  assert.equal(findings.length, 1);
  assert.equal(findings[0]!.reason, "line_total_mismatch");
  assert.equal(findings[0]!.expectedTotal, 200);
});

test("ignores ordinary price drift and items with too little history", () => {
  assert.deepEqual(
    analyzeEntryChecks([point("a", 1), point("b", 1.3), point("c", 0.8), point("d", 1.1)]),
    [],
  );
  assert.deepEqual(analyzeEntryChecks([point("a", 1), point("b", 1.95583)]), []);
});

const ZERON_HEADERS = [
  "",
  "ID Процес",
  "Процес No",
  "ID ред",
  "Код артикул",
  "Име артикул",
  "Стоково количество",
  "Мярка",
  "Ед.себестойност",
  "Себестойност",
  "Склад",
  "Доп.разход",
  "Тип артикул",
  "Дата изпълнение процес",
  "Име файл",
];

function zeronRow(cells: Partial<Record<string, string>>): string[] {
  return ZERON_HEADERS.map((header) => cells[header] ?? "");
}

const material = {
  "ID Процес": "4761",
  "Процес No": "4761",
  "ID ред": "476400002",
  "Код артикул": "0101",
  "Име артикул": "Egger Кант",
  "Стоково количество": "5100",
  "Мярка": "м",
  "Ед.себестойност": "0,35",
  "Себестойност": "1785",
  "Склад": "1",
  "Тип артикул": "Материал",
  "Дата изпълнение процес": "13.02.2026",
};

test("Zeron line export merges per-file copies and folds extra costs into the line", () => {
  const { rows, errors } = parseDeliveryRowsFromMatrix(
    [
      ZERON_HEADERS,
      zeronRow({ ...material, "Име файл": "invoice.pdf" }),
      zeronRow({ ...material, "Име файл": "packing.pdf" }),
      zeronRow({ ...material, "Доп.разход": "Мито", "Себестойност": "61,79", "Име файл": "invoice.pdf" }),
      zeronRow({ ...material, "Доп.разход": "Мито", "Себестойност": "61,79", "Име файл": "packing.pdf" }),
      zeronRow({ ...material, "Доп.разход": "Доставка в страната", "Себестойност": "29,91" }),
      zeronRow({ "Стоково количество": "5100", "Себестойност": "1785" }), // totals row
    ],
    "export.csv",
  );

  assert.deepEqual(errors, []);
  assert.equal(rows.length, 1);
  const row = rows[0]!;
  assert.equal(row.sourceKey, `${ZERON_LINE_KEY_PREFIX}476400002`);
  assert.equal(row.lineId, "476400002");
  assert.equal(row.processNumber, "4761");
  assert.equal(row.unitCost, "0.35");
  assert.equal(row.extraCost, "91.7");
  assert.equal(row.sourceFileName, "invoice.pdf; packing.pdf");
  assert.equal(row.attachmentPresent, true);
});

test("Zeron line export rejects copies of one line that disagree", () => {
  const { rows, errors } = parseDeliveryRowsFromMatrix(
    [
      ZERON_HEADERS,
      zeronRow(material),
      zeronRow({ ...material, "Ед.себестойност": "0,36", "Име файл": "b.pdf" }),
    ],
    "export.csv",
  );
  assert.equal(rows.length, 1);
  assert.equal(errors.length, 1);
  assert.match(errors[0]!.message, /different quantity or unit cost/);
});

test("Zeron line export refuses a line ID shown in scientific notation", () => {
  const { rows, errors } = parseDeliveryRowsFromMatrix(
    [ZERON_HEADERS, zeronRow({ ...material, "ID ред": "4.764E+08" })],
    "export.csv",
  );
  assert.equal(rows.length, 0);
  assert.match(errors[0]!.message, /scientific notation/);
});

test("parseDecimal reads Zeron and spreadsheet number formats", () => {
  const cases: Array<[string, string | null]> = [
    ["13.549", "13.549"],
    ["1 587.60", "1587.6"],
    ["1587,6", "1587.6"],
    ["486,87", "486.87"],
    ["1.587,60", "1587.6"],
    ["1,587.60", "1587.6"],
    ["1.234.567", "1234567"],
    ["- 143.49", "-143.49"],
    ["", null],
  ];
  for (const [input, expected] of cases) {
    assert.equal(parseDecimal(input), expected, input);
  }
});
