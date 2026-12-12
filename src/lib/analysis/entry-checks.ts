import type { DeliveryPricePoint } from "@/lib/analysis/outliers";

/** Fixed BGN per EUR rate since Bulgaria joined the euro on 1 January 2026. */
export const BGN_PER_EUR = 1.95583;

/** How close a price ratio must be to 1.95583 (or its inverse) to suggest leva. */
export const CURRENCY_RATIO_TOLERANCE = 0.03;

/** How close a price ratio must be to a power of ten to suggest a decimal slip. */
export const DECIMAL_SLIP_TOLERANCE = 0.1;

/** Allowed gap between quantity × unit cost and the line total. */
export const LINE_TOTAL_TOLERANCE = 0.01;

/** Items need this many priced deliveries before a baseline is trusted. */
export const MIN_DELIVERIES_FOR_BASELINE = 3;

export type EntryCheckReason = "currency_leva" | "decimal_slip" | "line_total_mismatch";

export type EntryCheckFinding = DeliveryPricePoint & {
  reason: EntryCheckReason;
  baselineUnitCost: number | null;
  ratio: number | null;
  expectedTotal: number | null;
  /** Rough euro amount at stake: price gap × quantity, or the total gap. */
  impact: number;
  explanation: string;
};

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
}

function near(value: number, target: number, tolerance: number): boolean {
  return Math.abs(value - target) / target <= tolerance;
}

const DECIMAL_FACTORS = [10, 100, 1000];

function decimalFactor(ratio: number): number | null {
  for (const factor of DECIMAL_FACTORS) {
    if (near(ratio, factor, DECIMAL_SLIP_TOLERANCE)) return factor;
    if (near(ratio, 1 / factor, DECIMAL_SLIP_TOLERANCE)) return 1 / factor;
  }
  return null;
}

function priceFinding(
  delivery: DeliveryPricePoint,
  baseline: number,
): EntryCheckFinding | null {
  const ratio = delivery.unitCost / baseline;
  const impact = Math.abs(delivery.unitCost - baseline) * Math.abs(delivery.quantity ?? 1);

  if (
    near(ratio, BGN_PER_EUR, CURRENCY_RATIO_TOLERANCE) ||
    near(ratio, 1 / BGN_PER_EUR, CURRENCY_RATIO_TOLERANCE)
  ) {
    const higher = ratio > 1;
    return {
      ...delivery,
      reason: "currency_leva",
      baselineUnitCost: baseline,
      ratio,
      expectedTotal: null,
      impact,
      explanation: higher
        ? `Unit cost is ${ratio.toFixed(3)}× the usual price, the leva-to-euro rate. It was probably entered in leva.`
        : `Unit cost is 1/${(1 / ratio).toFixed(3)} of the usual price. The usual price may be in leva, or this one was converted twice.`,
    };
  }

  const factor = decimalFactor(ratio);
  if (factor !== null) {
    const label = factor >= 1 ? `${factor}×` : `1/${Math.round(1 / factor)}`;
    return {
      ...delivery,
      reason: "decimal_slip",
      baselineUnitCost: baseline,
      ratio,
      expectedTotal: null,
      impact,
      explanation: `Unit cost is about ${label} the usual price, which suggests a misplaced decimal point.`,
    };
  }

  return null;
}

function totalFinding(delivery: DeliveryPricePoint): EntryCheckFinding | null {
  if (delivery.quantity === null || delivery.totalCost === null) return null;
  const expected = delivery.quantity * delivery.unitCost;
  const gap = Math.abs(expected - delivery.totalCost);
  if (gap <= Math.max(0.05, LINE_TOTAL_TOLERANCE * Math.abs(delivery.totalCost))) {
    return null;
  }
  return {
    ...delivery,
    reason: "line_total_mismatch",
    baselineUnitCost: null,
    ratio: null,
    expectedTotal: expected,
    impact: gap,
    explanation: `Quantity × unit cost is ${expected.toFixed(2)}, but the line total is ${delivery.totalCost.toFixed(2)}.`,
  };
}

/**
 * Flags delivery lines that look mistyped rather than genuinely priced differently:
 * prices entered in leva, misplaced decimal points, and totals that do not match
 * quantity × unit cost. Price checks compare against the item's median unit cost.
 */
export function analyzeEntryChecks(deliveries: DeliveryPricePoint[]): EntryCheckFinding[] {
  const findings: EntryCheckFinding[] = [];
  const byCode = new Map<string, DeliveryPricePoint[]>();

  for (const delivery of deliveries) {
    if (delivery.unitCost <= 0) continue;
    const total = totalFinding(delivery);
    if (total) findings.push(total);

    if (delivery.quantity !== null && delivery.quantity < 0) continue; // returns
    const list = byCode.get(delivery.itemCode) ?? [];
    list.push(delivery);
    byCode.set(delivery.itemCode, list);
  }

  for (const group of byCode.values()) {
    if (group.length < MIN_DELIVERIES_FOR_BASELINE) continue;
    const baseline = median(group.map((d) => d.unitCost));
    if (baseline <= 0) continue;
    for (const delivery of group) {
      const finding = priceFinding(delivery, baseline);
      if (finding) findings.push(finding);
    }
  }

  return findings.sort((a, b) => b.impact - a.impact);
}
