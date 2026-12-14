import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildHeaderIndex,
  isLineLevelHeader,
  parseDeliveryRowsFromMatrix,
} from "@/lib/import/deliveries";

/** The test report's columns as exported on 13 Dec 2026, plus a stray „Количество“. */
const REPORT_HEADERS = [
  "",
  "ID Процес",
  "Документ No",
  "Дата осчетоводяване",
  "Код контрагент",
  "Процес No",
  "ID ред",
  "Код артикул",
  "Име артикул",
  "Стоково количество",
  "Мярка",
  "Ед.себестойност",
  "Себестойност",
  "Склад",
  "OperationType",
  "Доп.разход",
  "Доп.разход - доставчик",
  "Доп.разхос - документ",
  "Доп.разход - дата осчет.",
  "Доп-разход - процес No",
  "Тип артикул",
  "Дата изпълнение процес",
  "Име файл",
  "Име контрагент",
  "ЕИК/ЕГН",
  "Коресп. док. No",
  "Дата документ",
  "Съставител",
  "Количество",
  "Ориг. цена",
  "Валута",
  "Курс",
  "Нетна цена",
  "Приключен процес",
];

function reportRow(cells: Partial<Record<string, string>>): string[] {
  return REPORT_HEADERS.map((header) => cells[header] ?? "");
}

const line = {
  "ID Процес": "42434",
  "Документ No": "883",
  "Дата осчетоводяване": "28.07.2026",
  "Код контрагент": "1000000000000005",
  "Процес No": "42434",
  "ID ред": "5581600004",
  "Код артикул": "01005",
  "Име артикул": "Изолация 9мм Бял",
  "Стоково количество": "50",
  "Мярка": "бр",
  "Ед.себестойност": "20.34368",
  "Себестойност": "1 017.18",
  "Склад": "1",
  "OperationType": "10",
  "Тип артикул": "Материал",
  "Дата изпълнение процес": "08.10.2026",
  "Име контрагент": "Acoustic Supplier Ltd",
  "ЕИК/ЕГН": "GB123456789",
  "Коресп. док. No": "INV-7781",
  "Дата документ": "27.07.2026",
  "Съставител": "Анна",
  "Ориг. цена": "19.1498",
  "Валута": "USD",
  "Курс": "0.8797",
  "Нетна цена": "16.8460791",
  "Приключен процес": "Приключен",
};

test("maps every report column to its own field", () => {
  const index = buildHeaderIndex(REPORT_HEADERS);
  const at = (header: string) => REPORT_HEADERS.indexOf(header);
  assert.equal(index.date, at("Дата изпълнение процес"));
  assert.equal(index.accountingDate, at("Дата осчетоводяване"));
  assert.equal(index.documentDate, at("Дата документ"));
  assert.equal(index.processNumber, at("Процес No"));
  assert.equal(index.extraCost, at("Доп.разход"));
  assert.equal(index.extraDocument, at("Доп.разхос - документ"));
  assert.equal(index.extraProcessNumber, at("Доп-разход - процес No"));
  assert.equal(index.stockQuantity, at("Стоково количество"));
  assert.equal(index.unit, at("Мярка"));
  assert.equal(index.unitCost, at("Ед.себестойност"));
  assert.equal(index.totalCost, at("Себестойност"));
  assert.equal(index.documentNumber, at("Документ No"));
  assert.equal(index.supplierInvoiceNumber, at("Коресп. док. No"));
  assert.equal(index.netUnitPrice, at("Нетна цена"));
});

test("reads supplier, invoice and price details and every kind of extra cost", () => {
  const { rows, errors } = parseDeliveryRowsFromMatrix(
    [
      REPORT_HEADERS,
      reportRow(line),
      reportRow({
        ...line,
        OperationType: "30",
        "Стоково количество": "",
        "Мярка": "",
        "Ед.себестойност": "",
        "Себестойност": "61.79",
        "Доп.разход": "Мито",
        "Доп.разход - доставчик": "Агенция Митници",
        "Доп.разхос - документ": "26BG002007",
        "Доп.разход - дата осчет.": "27.07.2026",
        "Доп-разход - процес No": "43038",
      }),
      // An extra cost Zeron left without a label: only OperationType 30 marks it.
      reportRow({
        ...line,
        OperationType: "30",
        "Стоково количество": "",
        "Мярка": "",
        "Ед.себестойност": "",
        "Себестойност": "29.91",
      }),
    ],
    "report.csv",
  );

  assert.deepEqual(errors, []);
  assert.equal(rows.length, 1);
  const row = rows[0]!;
  assert.equal(row.deliveryDate.toISOString().slice(0, 10), "2026-10-08");
  assert.equal(row.accountingDate?.toISOString().slice(0, 10), "2026-07-28");
  assert.equal(row.documentDate?.toISOString().slice(0, 10), "2026-07-27");
  assert.equal(row.stockQuantity, "50");
  assert.equal(row.unitCost, "20.34368");
  assert.equal(row.totalCost, "1017.18");
  assert.equal(row.documentNumber, "883");
  assert.equal(row.supplierCode, "1000000000000005");
  assert.equal(row.supplierName, "Acoustic Supplier Ltd");
  assert.equal(row.supplierTaxId, "GB123456789");
  assert.equal(row.supplierInvoiceNumber, "INV-7781");
  assert.equal(row.netUnitPrice, "16.8460791");
  assert.equal(row.originalUnitPrice, "19.1498");
  assert.equal(row.currency, "USD");
  assert.equal(row.exchangeRate, "0.8797");
  assert.equal(row.enteredBy, "Анна");
  assert.equal(row.processCompleted, true);
  assert.equal(row.extraCost, "91.7");
  assert.deepEqual(row.extraCostDetails, [
    {
      label: "Мито",
      amount: 61.79,
      supplier: "Агенция Митници",
      document: "26BG002007",
      accountingDate: "2026-07-27",
      processNumber: "43038",
    },
    {
      label: null,
      amount: 29.91,
      supplier: null,
      document: null,
      accountingDate: null,
      processNumber: null,
    },
  ]);
});

test("older exports without OperationType fold in unlabelled extra costs", () => {
  const headers = [
    "Процес No",
    "ID ред",
    "Код артикул",
    "Стоково количество",
    "Ед.себестойност",
    "Себестойност",
    "Доп.разход",
    "Дата изпълнение процес",
  ];
  const { rows, errors } = parseDeliveryRowsFromMatrix(
    [
      headers,
      ["100", "1000001", "0101", "10", "2", "20", "", "01.03.2026"],
      ["100", "1000001", "0101", "", "", "3.5", "", "01.03.2026"],
    ],
    "old.csv",
  );
  assert.deepEqual(errors, []);
  assert.equal(rows[0]!.extraCost, "3.5");
  assert.equal(rows[0]!.netUnitPrice, null);
});

/** The workbook tab „21/07/2026“: the old 12-column export, without Zeron's line ID. */
const OLD_EXPORT_HEADERS = [
  "Процес No",
  "Дата изпълнение процес",
  "Код артикул",
  "Име артикул",
  "Стоково количество",
  "Мярка",
  "Ед.себестойност",
  "Себестойност",
  "Склад",
  "Доп.разход",
  "Тип артикул",
  "Име файл",
];

test("isLineLevelHeader accepts the line-level report and rejects the old export", () => {
  assert.equal(isLineLevelHeader(REPORT_HEADERS), true);
  // The daily e-mail's attachment starts at „ID Процес“, with no blank first column.
  assert.equal(isLineLevelHeader(REPORT_HEADERS.slice(1)), true);
  assert.equal(isLineLevelHeader(["Процес No", " ID ред ", "Код артикул"]), true);
  assert.equal(isLineLevelHeader(OLD_EXPORT_HEADERS), false);
  assert.equal(isLineLevelHeader([]), false);
});
