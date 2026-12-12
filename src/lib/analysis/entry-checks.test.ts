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
  assert.deepEqual(
    findings.map((f) => [f.id, f.reason]),
    [["d", "decimal_slip"]],
  );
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
