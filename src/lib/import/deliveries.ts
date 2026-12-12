import { createHash } from "node:crypto";
import { parseCsv } from "@/lib/import/csv";

const HEADER_ALIASES: Record<string, string[]> = {
  processNumber: ["номер на процес", "процес no", "процес №", "process number", "process"],
  date: ["дата", "date"],
  itemCode: ["код артикул", "item code", "article code"],
  itemName: ["име артикул", "item name", "article name"],
  stockQuantity: ["стоково количество", "quantity", "stock quantity"],
  unit: ["мярка", "unit", "measure"],
  unitCost: ["ед.себестойност", "ед себестойност", "unit cost", "unit price"],
  totalCost: ["себестойност", "total cost"],
  warehouse: ["склад", "warehouse"],
  extraCost: ["доп.разход", "доп разход", "extra cost"],
  itemType: ["тип артикул", "item type"],
  sourceFileName: ["име файл", "file name", "filename"],
  lineId: ["id ред", "line id"],
};

const COLUMN_ORDER = [
  "processNumber",
  "date",
  "itemCode",
  "itemName",
  "stockQuantity",
  "unit",
  "unitCost",
  "totalCost",
  "warehouse",
  "extraCost",
  "itemType",
  "sourceFileName",
] as const;

/** sourceKey prefix for rows keyed by Zeron's own line ID („ID ред“). */
export const ZERON_LINE_KEY_PREFIX = "zeron-line:";

export type DeliveryField = (typeof COLUMN_ORDER)[number] | "lineId";

export type ParsedDeliveryRow = {
  rowNum: number;
  processNumber: string;
  deliveryDate: Date;
  itemCode: string;
  itemName: string;
  stockQuantity: string | null;
  unit: string | null;
  unitCost: string;
  totalCost: string | null;
  warehouse: string | null;
  extraCost: string | null;
  itemType: string | null;
  sourceFileName: string | null;
  attachmentPresent: boolean;
  sourceKey: string;
  /** Zeron „ID ред“ when the export carries it; such rows replace their whole process on import. */
  lineId: string | null;
};

type ParseResult = {
  rows: ParsedDeliveryRow[];
  errors: Array<{ row: number; message: string }>;
};

type HeaderIndex = Partial<Record<DeliveryField, number>>;

function normalizeHeader(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function buildHeaderIndex(headers: string[]): HeaderIndex {
  const index: HeaderIndex = {};

  headers.forEach((header, i) => {
    const normalized = normalizeHeader(header);
    if (!normalized) return;
    for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
      if (aliases.some((alias) => normalized === alias || normalized.includes(alias))) {
        index[field as DeliveryField] = i;
      }
    }
  });

  COLUMN_ORDER.forEach((field, i) => {
    if (index[field] === undefined && headers[i]?.trim()) {
      index[field] = i;
    }
  });

  return index;
}

function getCell(row: string[], index: HeaderIndex, field: DeliveryField): string {
  const pos = index[field];
  if (pos === undefined) return "";
  return row[pos]?.trim() ?? "";
}

/**
 * Reads "1 587.60", "1587,6", "1.587,60", "1,587.60" and "13.549" as numbers.
 * When both separators appear, the last one is the decimal mark. A single "." or ","
 * is a decimal mark; one that repeats is a thousands separator. Zeron groups thousands
 * with spaces, so "13.549" is 13.549, not 13549.
 */
function normalizeDecimalString(value: string): string {
  const cleaned = value.replace(/[\s ]/g, "").replace(/[^\d,.-]/g, "");
  const lastDot = cleaned.lastIndexOf(".");
  const lastComma = cleaned.lastIndexOf(",");

  if (lastDot !== -1 && lastComma !== -1) {
    const decimal = lastDot > lastComma ? "." : ",";
    const thousands = decimal === "." ? "," : ".";
    return cleaned.split(thousands).join("").replace(decimal, ".");
  }

  for (const separator of [".", ","]) {
    const count = cleaned.split(separator).length - 1;
    if (count > 1) return cleaned.split(separator).join("");
    if (count === 1) return cleaned.replace(separator, ".");
  }
  return cleaned;
}

export function parseDecimal(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;

  const num = Number(normalizeDecimalString(trimmed));
  if (!Number.isFinite(num)) {
    throw new Error(`Invalid number: ${value}`);
  }

  return num.toString();
}

export function parseDeliveryDate(value: string): Date {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error("Missing date");
  }

  const isoMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    return new Date(`${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}T00:00:00.000Z`);
  }

  const dotted = trimmed.match(/^(\d{1,2})[./](\d{1,2})[./](\d{2,4})/);
  if (dotted) {
    const day = dotted[1]!.padStart(2, "0");
    const month = dotted[2]!.padStart(2, "0");
    const yearRaw = dotted[3]!;
    const year = yearRaw.length === 2 ? `20${yearRaw}` : yearRaw;
    return new Date(`${year}-${month}-${day}T00:00:00.000Z`);
  }

  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`Invalid date: ${value}`);
  }
  return new Date(
    Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate()),
  );
}

function buildSourceKey(parts: {
  sourceName: string;
  processNumber: string;
  itemCode: string;
  deliveryDate: Date;
  unitCost: string;
  rowNum: number;
}): string {
  const payload = [
    parts.sourceName,
    parts.processNumber,
    parts.itemCode,
    parts.deliveryDate.toISOString().slice(0, 10),
    parts.unitCost,
    String(parts.rowNum),
  ].join("|");
  return createHash("sha256").update(payload).digest("hex");
}

/** Zeron line IDs are integers; reject spreadsheet renderings that lost digits. */
function normalizeLineId(value: string): string {
  const trimmed = value.replace(/\s/g, "").replace(/\.0+$/, "");
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(
      `Invalid line ID (ID ред): ${value}. Format the column as plain numbers, not scientific notation.`,
    );
  }
  return trimmed;
}

/** In the Zeron line export „Доп.разход“ holds a label (Мито, Доставка…), not an amount. */
function isExtraCostLabel(value: string): boolean {
  return value !== "" && !/^[\d\s.,-]+$/.test(value);
}

function roundAmount(value: number): string {
  return Number(value.toFixed(6)).toString();
}

/**
 * Parses an export of „Опис на въведените доставки (детайлно)“ that includes „ID ред“.
 *
 * - Rows repeat once per attached file („Име файл“); they are merged by line ID and the
 *   file names joined.
 * - Extra-cost rows (Мито, Доставка…) share the line ID of the material line they are
 *   allocated to; their amounts (Себестойност) are summed into that line's extraCost.
 */
function parseZeronLineRows(dataRows: string[][], headerIndex: HeaderIndex): ParseResult {
  const errors: ParseResult["errors"] = [];
  const lines = new Map<string, ParsedDeliveryRow & { files: Set<string> }>();
  const extras = new Map<string, { rowNum: number; amounts: Map<string, number> }>();

  for (let i = 0; i < dataRows.length; i++) {
    const rowNum = i + 2;
    const row = dataRows[i] ?? [];

    try {
      const itemCode = getCell(row, headerIndex, "itemCode");
      const lineIdRaw = getCell(row, headerIndex, "lineId");
      if (!itemCode && !lineIdRaw) continue; // blank or totals row

      if (!lineIdRaw) throw new Error("Missing line ID (ID ред)");
      if (!itemCode) throw new Error("Missing item code (Код артикул)");
      const lineId = normalizeLineId(lineIdRaw);

      const extraLabel = getCell(row, headerIndex, "extraCost");
      if (isExtraCostLabel(extraLabel)) {
        const amount = parseDecimal(getCell(row, headerIndex, "totalCost"));
        if (amount === null) {
          throw new Error(`Missing amount (Себестойност) for extra cost „${extraLabel}“`);
        }
        const entry = extras.get(lineId) ?? { rowNum, amounts: new Map() };
        // The same charge repeats once per attached file; count it once.
        entry.amounts.set(`${extraLabel}|${amount}`, Number(amount));
        extras.set(lineId, entry);
        continue;
      }

      const unitCost = parseDecimal(getCell(row, headerIndex, "unitCost"));
      if (!unitCost) {
        throw new Error("Missing or invalid unit cost (Ед.себестойност)");
      }

      const processNumber = getCell(row, headerIndex, "processNumber");
      if (!processNumber) throw new Error("Missing process number (Процес No)");

      const sourceFileName = getCell(row, headerIndex, "sourceFileName");
      // Normalised so a decimal comma (486,87) still reads as a number downstream.
      const stockQuantity = parseDecimal(getCell(row, headerIndex, "stockQuantity"));

      const existing = lines.get(lineId);
      if (existing) {
        if (existing.unitCost !== unitCost || existing.stockQuantity !== stockQuantity) {
          throw new Error(
            `Line ID ${lineId} appears twice with different quantity or unit cost`,
          );
        }
        if (sourceFileName) existing.files.add(sourceFileName);
        continue;
      }

      lines.set(lineId, {
        rowNum,
        processNumber,
        deliveryDate: parseDeliveryDate(getCell(row, headerIndex, "date")),
        itemCode,
        itemName: getCell(row, headerIndex, "itemName"),
        stockQuantity,
        unit: getCell(row, headerIndex, "unit") || null,
        unitCost,
        totalCost: parseDecimal(getCell(row, headerIndex, "totalCost")),
        warehouse: getCell(row, headerIndex, "warehouse") || null,
        extraCost: null,
        itemType: getCell(row, headerIndex, "itemType") || null,
        sourceFileName: null,
        attachmentPresent: false,
        sourceKey: `${ZERON_LINE_KEY_PREFIX}${lineId}`,
        lineId,
        files: new Set(sourceFileName ? [sourceFileName] : []),
      });
    } catch (error) {
      errors.push({
        row: rowNum,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  for (const [lineId, entry] of extras) {
    const line = lines.get(lineId);
    if (!line) {
      errors.push({
        row: entry.rowNum,
        message: `Extra cost for line ID ${lineId} has no material line in this export`,
      });
      continue;
    }
    const sum = [...entry.amounts.values()].reduce((total, amount) => total + amount, 0);
    line.extraCost = roundAmount(sum);
  }

  const rows: ParsedDeliveryRow[] = [];
  for (const { files, ...line } of lines.values()) {
    const names = [...files];
    rows.push({
      ...line,
      sourceFileName: names.length > 0 ? names.join("; ") : null,
      attachmentPresent: names.length > 0,
    });
  }

  return { rows, errors };
}

function parseLegacyRows(
  dataRows: string[][],
  headerIndex: HeaderIndex,
  sourceName: string,
): ParseResult {
  const rows: ParsedDeliveryRow[] = [];
  const errors: ParseResult["errors"] = [];

  for (let i = 0; i < dataRows.length; i++) {
    const rowNum = i + 2;
    const row = dataRows[i] ?? [];

    try {
      const itemCode = getCell(row, headerIndex, "itemCode");
      const unitCostRaw = getCell(row, headerIndex, "unitCost");
      if (!itemCode && !unitCostRaw) continue;

      if (!itemCode) {
        throw new Error("Missing item code (Код артикул)");
      }

      const unitCost = parseDecimal(unitCostRaw);
      if (!unitCost) {
        throw new Error("Missing or invalid unit cost (Ед.себестойност)");
      }

      const deliveryDate = parseDeliveryDate(getCell(row, headerIndex, "date"));
      const processNumber = getCell(row, headerIndex, "processNumber");
      const sourceFileName = getCell(row, headerIndex, "sourceFileName") || null;

      rows.push({
        rowNum,
        processNumber,
        deliveryDate,
        itemCode,
        itemName: getCell(row, headerIndex, "itemName"),
        stockQuantity: getCell(row, headerIndex, "stockQuantity") || null,
        unit: getCell(row, headerIndex, "unit") || null,
        unitCost,
        totalCost: parseDecimal(getCell(row, headerIndex, "totalCost")),
        warehouse: getCell(row, headerIndex, "warehouse") || null,
        extraCost: parseDecimal(getCell(row, headerIndex, "extraCost")),
        itemType: getCell(row, headerIndex, "itemType") || null,
        sourceFileName,
        attachmentPresent: Boolean(sourceFileName?.trim()),
        sourceKey: buildSourceKey({
          sourceName,
          processNumber,
          itemCode,
          deliveryDate,
          unitCost,
          rowNum,
        }),
        lineId: null,
      });
    } catch (error) {
      errors.push({
        row: rowNum,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return { rows, errors };
}

export function parseDeliveryRowsFromMatrix(
  matrix: string[][],
  sourceName: string,
): ParseResult {
  if (matrix.length === 0) {
    return { rows: [], errors: [] };
  }

  const headers = matrix[0]!.map((cell) => cell.trim());
  const dataRows = matrix.slice(1);
  const headerIndex = buildHeaderIndex(headers);

  if (headerIndex.lineId !== undefined) {
    return parseZeronLineRows(dataRows, headerIndex);
  }
  return parseLegacyRows(dataRows, headerIndex, sourceName);
}

export function parseDeliveryRowsFromCsv(text: string, sourceName: string): ParseResult {
  const { headers, rows } = parseCsv(text);
  const matrix = [headers, ...rows];
  return parseDeliveryRowsFromMatrix(matrix, sourceName);
}
