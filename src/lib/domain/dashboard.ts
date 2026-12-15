import "server-only";

import { prisma } from "@/lib/prisma";
import {
  analyzeAllItemOutliers,
  analyzeItemOutliers,
  normalizeUnitCostKey,
  type DeliveryPricePoint,
  type ItemOutlierSummary,
} from "@/lib/analysis/outliers";
import { analyzeUnitMismatches } from "@/lib/analysis/unit-mismatch";
import { analyzeEntryChecks } from "@/lib/analysis/entry-checks";
import {
  findMissingDeliveries,
  type LineImportCoverage,
  type MissingDeliveryFinding,
  type StoredDelivery,
} from "@/lib/analysis/missing-deliveries";
import {
  reconcileWithFullExport,
  type FullExportReconciliation,
  type StoredProcess,
} from "@/lib/analysis/full-export-reconciliation";
import { ZERON_LINE_KEY_PREFIX } from "@/lib/import/deliveries";

function toNumber(value: string | null | undefined): number {
  if (!value) return 0;
  const num = Number(value);
  return Number.isFinite(num) ? num : 0;
}

function toOptionalNumber(value: string | null | undefined): number | null {
  if (!value?.trim()) return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

export async function loadDeliveryPricePoints(filters?: {
  itemCode?: string;
  warehouse?: string;
  attachmentOnly?: boolean;
}): Promise<DeliveryPricePoint[]> {
  const rows = await prisma.zeronDeliveryRow.findMany({
    where: {
      itemCode: filters?.itemCode,
      warehouse: filters?.warehouse || undefined,
      attachmentPresent: filters?.attachmentOnly ? true : undefined,
    },
    orderBy: [{ deliveryDate: "desc" }, { itemCode: "asc" }],
  });

  return rows.map((row) => ({
    id: row.id,
    processNumber: row.processNumber,
    deliveryDate: row.deliveryDate,
    itemCode: row.itemCode,
    itemName: row.itemName,
    unitCost: toNumber(row.unitCost),
    quantity: toOptionalNumber(row.stockQuantity),
    unit: row.unit,
    totalCost: toOptionalNumber(row.totalCost),
    warehouse: row.warehouse,
    attachmentPresent: row.attachmentPresent,
    sourceTab: row.sourceTab,
    sourceFileName: row.sourceFileName,
    netUnitPrice: toOptionalNumber(row.netUnitPrice),
    accountingDate: row.accountingDate,
    supplierName: row.supplierName,
    supplierInvoiceNumber: row.supplierInvoiceNumber,
  }));
}

export async function loadAcceptedUnitCostsByItem(
  itemCodes?: string[],
): Promise<Map<string, number[]>> {
  const rows = await prisma.zeronAcceptedUnitCost.findMany({
    where: itemCodes?.length ? { itemCode: { in: itemCodes } } : undefined,
    select: { itemCode: true, unitCost: true },
  });

  const map = new Map<string, number[]>();
  for (const row of rows) {
    const value = toNumber(row.unitCost);
    if (value <= 0) continue;
    const list = map.get(row.itemCode) ?? [];
    list.push(value);
    map.set(row.itemCode, list);
  }
  return map;
}

export async function getOutlierDashboardData(filters?: {
  itemCode?: string;
  warehouse?: string;
  attachmentOnly?: boolean;
}): Promise<{
  summaries: ItemOutlierSummary[];
  stats: {
    totalDeliveries: number;
    totalItems: number;
    itemsWithOutliers: number;
    totalOutlierRows: number;
    importedTabs: number;
    acceptedPriceLevels: number;
  };
}> {
  const deliveries = await loadDeliveryPricePoints(filters);
  const itemCodes = [...new Set(deliveries.map((d) => d.itemCode))];
  const acceptedByItem = await loadAcceptedUnitCostsByItem(itemCodes);
  const summaries = analyzeAllItemOutliers(deliveries, acceptedByItem);
  const importedTabs = await prisma.zeronImportedTab.count();
  const acceptedPriceLevels = await prisma.zeronAcceptedUnitCost.count();

  return {
    summaries,
    stats: {
      totalDeliveries: deliveries.length,
      totalItems: itemCodes.length,
      itemsWithOutliers: summaries.length,
      totalOutlierRows: summaries.reduce((sum, item) => sum + item.outlierCount, 0),
      importedTabs,
      acceptedPriceLevels,
    },
  };
}

export async function getItemDetail(itemCode: string) {
  const deliveries = await loadDeliveryPricePoints({ itemCode });
  const acceptedByItem = await loadAcceptedUnitCostsByItem([itemCode]);
  const acceptedUnitCosts = acceptedByItem.get(itemCode) ?? [];
  const analysis = analyzeItemOutliers(deliveries, { acceptedUnitCosts });
  const acceptedRows = await prisma.zeronAcceptedUnitCost.findMany({
    where: { itemCode },
    orderBy: { createdAt: "desc" },
    include: {
      markedBy: { select: { email: true, name: true } },
    },
  });

  return {
    deliveries,
    analysis,
    acceptedRows,
    acceptedUnitCosts,
  };
}

export async function getMaterialsCatalog(filters?: {
  itemCode?: string;
  itemName?: string;
}): Promise<{
  materials: Array<{
    itemCode: string;
    itemName: string;
    deliveryCount: number;
    averageUnitCost: number;
    latestUnitCost: number;
    latestDeliveryDate: Date;
    latestProcessNumber: string;
    unit: string | null;
    changePct: number;
  }>;
  stats: {
    totalMaterials: number;
    totalDeliveries: number;
  };
}> {
  const deliveries = await loadDeliveryPricePoints({
    itemCode: filters?.itemCode,
  });

  const nameFilter = filters?.itemName?.trim().toLowerCase();
  const byCode = new Map<string, DeliveryPricePoint[]>();

  for (const delivery of deliveries) {
    if (
      nameFilter &&
      !delivery.itemName.toLowerCase().includes(nameFilter) &&
      !delivery.itemCode.toLowerCase().includes(nameFilter)
    ) {
      continue;
    }
    const list = byCode.get(delivery.itemCode) ?? [];
    list.push(delivery);
    byCode.set(delivery.itemCode, list);
  }

  const materials = [...byCode.entries()]
    .map(([itemCode, rows]) => {
      const prices = rows.map((r) => r.unitCost).filter((p) => p > 0);
      const averageUnitCost =
        prices.length > 0
          ? prices.reduce((sum, value) => sum + value, 0) / prices.length
          : 0;

      const latest = [...rows].sort((a, b) => {
        const byDate = b.deliveryDate.getTime() - a.deliveryDate.getTime();
        if (byDate !== 0) return byDate;
        return b.id.localeCompare(a.id);
      })[0]!;

      const latestName =
        [...rows]
          .sort((a, b) => b.deliveryDate.getTime() - a.deliveryDate.getTime())
          .find((r) => r.itemName.trim())?.itemName ?? latest.itemName;

      const changePct =
        averageUnitCost > 0
          ? (latest.unitCost - averageUnitCost) / averageUnitCost
          : 0;

      return {
        itemCode,
        itemName: latestName,
        deliveryCount: rows.length,
        averageUnitCost,
        latestUnitCost: latest.unitCost,
        latestDeliveryDate: latest.deliveryDate,
        latestProcessNumber: latest.processNumber,
        unit: latest.unit,
        changePct,
      };
    })
    .sort((a, b) => a.itemCode.localeCompare(b.itemCode, "bg"));

  return {
    materials,
    stats: {
      totalMaterials: materials.length,
      totalDeliveries: deliveries.length,
    },
  };
}

/** Stored deliveries that a newer Zeron line-ID export covered by date but no longer contains. */
export async function getMissingDeliveries(): Promise<MissingDeliveryFinding[]> {
  const linePattern = `${ZERON_LINE_KEY_PREFIX}%`;
  const [deliveries, coverages] = await Promise.all([
    prisma.$queryRaw<
      Array<{
        processNumber: string;
        deliveryDate: Date;
        importRunId: string;
        importedAt: Date;
        importSourceName: string;
        lineCount: bigint;
        totalCost: number | null;
        lineKeyed: boolean;
      }>
    >`
      select d."processNumber", min(d."deliveryDate") as "deliveryDate", d."importRunId",
             r."createdAt" as "importedAt", r."sourceName" as "importSourceName",
             count(*) as "lineCount",
             sum(case when d."totalCost" ~ '^-?[0-9]+([.][0-9]+)?$' then d."totalCost"::numeric end)::float as "totalCost",
             bool_or(d."sourceKey" like ${linePattern}) as "lineKeyed"
      from "ZeronDeliveryRow" d
      join "ZeronImportRun" r on r.id = d."importRunId"
      group by d."processNumber", d."importRunId", r."createdAt", r."sourceName"`,
    prisma.$queryRaw<LineImportCoverage[]>`
      select r.id as "importRunId", r."createdAt" as "importedAt", r."sourceName",
             min(d."deliveryDate") as "firstDate", max(d."deliveryDate") as "lastDate"
      from "ZeronImportRun" r
      join "ZeronDeliveryRow" d on d."importRunId" = r.id
      where d."sourceKey" like ${linePattern}
      group by r.id, r."createdAt", r."sourceName"`,
  ]);

  const stored: StoredDelivery[] = deliveries.map((row) => ({
    ...row,
    lineCount: Number(row.lineCount),
    totalCost: row.totalCost ?? 0,
  }));
  return findMissingDeliveries(stored, coverages);
}

/** Stored processes that the last full-history Zeron export did not contain. */
export async function getFullExportReconciliation(): Promise<FullExportReconciliation> {
  const linePattern = `${ZERON_LINE_KEY_PREFIX}%`;
  const rows = await prisma.$queryRaw<
    Array<Omit<StoredProcess, "lineCount" | "totalCost"> & {
      lineCount: bigint;
      totalCost: number | null;
    }>
  >`
    select d."processNumber", d."importRunId",
           r."createdAt" as "importedAt", r."sourceName" as "importSourceName",
           min(coalesce(d."accountingDate", d."deliveryDate")) as "firstDate",
           max(coalesce(d."accountingDate", d."deliveryDate")) as "lastDate",
           max(d."supplierName") as "supplierName",
           count(*) as "lineCount",
           sum(case when d."totalCost" ~ '^-?[0-9]+([.][0-9]+)?$' then d."totalCost"::numeric end)::float as "totalCost",
           bool_or(d."sourceKey" like ${linePattern}) as "lineKeyed"
    from "ZeronDeliveryRow" d
    join "ZeronImportRun" r on r.id = d."importRunId"
    group by d."processNumber", d."importRunId", r."createdAt", r."sourceName"`;

  return reconcileWithFullExport(
    rows.map((row) => ({
      ...row,
      lineCount: Number(row.lineCount),
      totalCost: row.totalCost ?? 0,
    })),
  );
}

export async function getUnitMismatchDashboardData(filters?: {
  itemCode?: string;
}) {
  const deliveries = await loadDeliveryPricePoints({
    itemCode: filters?.itemCode,
  });
  const findings = analyzeUnitMismatches(deliveries);
  const entryChecks = analyzeEntryChecks(deliveries);
  const [missingDeliveries, fullExportReconciliation] = await Promise.all([
    getMissingDeliveries(),
    getFullExportReconciliation(),
  ]);

  return {
    findings,
    entryChecks,
    missingDeliveries,
    fullExportReconciliation,
    stats: {
      notInFullExport: fullExportReconciliation.missing.length,
      entryCheckRows: entryChecks.length,
      missingDeliveries: missingDeliveries.length,
      totalDeliveries: deliveries.length,
      suspectedRows: findings.length,
      affectedItems: new Set(findings.map((f) => f.itemCode)).size,
    },
  };
}

export async function markOutlierAsCorrect(input: {
  deliveryRowId: string;
  userId: string;
  note?: string;
}) {
  const row = await prisma.zeronDeliveryRow.findUnique({
    where: { id: input.deliveryRowId },
  });
  if (!row) {
    throw new Error("Delivery row not found");
  }

  const unitCostKey = normalizeUnitCostKey(toNumber(row.unitCost));
  if (!unitCostKey) {
    throw new Error("Invalid unit cost on delivery row");
  }

  return prisma.zeronAcceptedUnitCost.upsert({
    where: {
      itemCode_unitCost: {
        itemCode: row.itemCode,
        unitCost: unitCostKey,
      },
    },
    create: {
      itemCode: row.itemCode,
      itemName: row.itemName,
      unitCost: unitCostKey,
      note: input.note?.trim() ?? "",
      deliveryRowId: row.id,
      markedById: input.userId,
    },
    update: {
      itemName: row.itemName,
      note: input.note?.trim() ?? "",
      deliveryRowId: row.id,
      markedById: input.userId,
    },
  });
}

export async function revokeAcceptedUnitCost(input: {
  acceptedId: string;
}) {
  await prisma.zeronAcceptedUnitCost.delete({
    where: { id: input.acceptedId },
  });
}
