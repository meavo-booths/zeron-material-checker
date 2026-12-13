import type { DeliveryPricePoint } from "@/lib/analysis/outliers";

/** Fixed BGN per EUR rate since Bulgaria joined the euro on 1 January 2026. */
export const BGN_PER_EUR = 1.95583;

/** How close a price ratio must be to 1.95583 (or its inverse) to suggest leva. */
export const CURRENCY_RATIO_TOLERANCE = 0.03;

/**
 * How close a price ratio must be to 2 (or 1/2) to call it doubled or halved. Leva
 * (1.956) and a double (2) are only 2.2% apart, so a ratio within range of both is
 * labelled by whichever it is nearer.
 */
export const DOUBLE_RATIO_TOLERANCE = 0.03;

/** How close a price ratio must be to a power of ten to suggest a decimal slip. */
export const DECIMAL_SLIP_TOLERANCE = 0.1;

/** Later deliveries within this share of a new price count as keeping it. */
export const SAME_PRICE_LEVEL = 0.15;

/** Allowed gap between quantity × unit cost and the line total. */
export const LINE_TOTAL_TOLERANCE = 0.01;

/** Items need this many priced deliveries before a baseline is trusted. */
export const MIN_DELIVERIES_FOR_BASELINE = 3;

export type EntryCheckReason =
  | "currency_leva"
  | "doubled_or_halved"
  | "decimal_slip"
  | "price_step"
  | "line_total_mismatch";

export type EntryCheckFinding = DeliveryPricePoint & {
  reason: EntryCheckReason;
  baselineUnitCost: number | null;
  ratio: number | null;
  expectedTotal: number | null;
  /** Rough euro amount at stake: price gap × quantity, or the total gap. */
  impact: number;
  explanation: string;
};

/**
 * The price the checks compare: the invoice's net price when the export has it, so a
 * change in freight or customs allocated to the line does not look like a price change.
 */
export function comparablePrice(delivery: DeliveryPricePoint): number {
  const net = delivery.netUnitPrice;
  return net !== null && net !== undefined && net > 0 ? net : delivery.unitCost;
}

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

function factorLabel(factor: number): string {
  return factor >= 1 ? `${factor}×` : `1/${Math.round(1 / factor)}`;
}

function formatDate(date: Date): string {
  const iso = date.toISOString().slice(0, 10);
  const [year, month, day] = iso.split("-");
  return `${day}.${month}.${year}`;
}

function formatPrice(value: number): string {
  return Number(value.toPrecision(4)).toString();
}

function sortDate(delivery: DeliveryPricePoint): number {
  return (delivery.accountingDate ?? delivery.deliveryDate).getTime();
}

function byDateThenProcess(a: DeliveryPricePoint, b: DeliveryPricePoint): number {
  return (
    sortDate(a) - sortDate(b) ||
    a.processNumber.localeCompare(b.processNumber, undefined, { numeric: true })
  );
}

function priceFinding(
  delivery: DeliveryPricePoint,
  baseline: number,
): EntryCheckFinding | null {
  const price = comparablePrice(delivery);
  const ratio = price / baseline;
  const impact = Math.abs(price - baseline) * Math.abs(delivery.quantity ?? 1);
  const base = { ...delivery, baselineUnitCost: baseline, ratio, expectedTotal: null, impact };

  // Compare on the larger side so 1/2 and 1/1.956 are judged like 2 and 1.956.
  const up = ratio >= 1 ? ratio : 1 / ratio;
  const levaGap = Math.abs(up - BGN_PER_EUR) / BGN_PER_EUR;
  const doubleGap = Math.abs(up - 2) / 2;

  if (levaGap <= CURRENCY_RATIO_TOLERANCE && levaGap < doubleGap) {
    return {
      ...base,
      reason: "currency_leva",
      explanation:
        ratio > 1
          ? `Unit price is ${ratio.toFixed(3)}× the usual price, the leva-to-euro rate. It was probably entered in leva.`
          : `Unit price is 1/${(1 / ratio).toFixed(3)} of the usual price. The usual price may be in leva, or this one was converted twice.`,
    };
  }

  if (doubleGap <= DOUBLE_RATIO_TOLERANCE) {
    return {
      ...base,
      reason: "doubled_or_halved",
      explanation:
        ratio > 1
          ? "Unit price is exactly twice the usual price. Check the pack size or the quantity entered."
          : "Unit price is exactly half the usual price. Check the pack size or the quantity entered.",
    };
  }

  const factor = decimalFactor(ratio);
  if (factor !== null) {
    return {
      ...base,
      reason: "decimal_slip",
      explanation: `Unit price is about ${factorLabel(factor)} the usual price, which suggests a misplaced decimal point.`,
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
 * Compares each delivery with the item's previous one. A step of about 10×, 100× or
 * 1000× is flagged once, where it happens; later deliveries that kept the new price are
 * counted into its impact, so a slip copied forward ranks by everything it affected.
 */
function priceStepFindings(group: DeliveryPricePoint[]): EntryCheckFinding[] {
  const sorted = [...group].sort(byDateThenProcess);
  const findings: EntryCheckFinding[] = [];
  // Where a flagged step's run ends, and the price before it: a return there is the fix.
  const returns = new Map<number, number>();

  for (let i = 1; i < sorted.length; i++) {
    const previous = sorted[i - 1]!;
    const delivery = sorted[i]!;
    const before = comparablePrice(previous);
    const price = comparablePrice(delivery);
    const ratio = price / before;
    const factor = decimalFactor(ratio);
    if (factor === null) continue;
    const priceBeforeStep = returns.get(i);
    if (priceBeforeStep !== undefined && near(price, priceBeforeStep, SAME_PRICE_LEVEL)) {
      continue;
    }

    let impact = Math.abs(price - before) * Math.abs(delivery.quantity ?? 1);
    let kept = 0;
    for (let j = i + 1; j < sorted.length; j++) {
      const later = sorted[j]!;
      const laterPrice = comparablePrice(later);
      if (!near(laterPrice, price, SAME_PRICE_LEVEL)) break;
      impact += Math.abs(laterPrice - before) * Math.abs(later.quantity ?? 1);
      kept++;
    }
    returns.set(i + kept + 1, before);

    const laterNote =
      kept === 0
        ? ""
        : kept === 1
          ? " The next delivery kept the new price."
          : ` The ${kept} later deliveries kept the new price.`;
    findings.push({
      ...delivery,
      reason: "price_step",
      baselineUnitCost: before,
      ratio,
      expectedTotal: null,
      impact,
      explanation:
        `Unit price is ${factorLabel(factor)} the previous delivery ` +
        `(process ${previous.processNumber} on ${formatDate(previous.accountingDate ?? previous.deliveryDate)}: ` +
        `${formatPrice(before)} → ${formatPrice(price)}).${laterNote}`,
    });
  }

  return findings;
}

/**
 * Flags delivery lines that look mistyped rather than genuinely priced differently:
 * prices entered in leva, exact doubles or halves, misplaced decimal points (against
 * the item's median and against its previous delivery), and totals that do not match
 * quantity × unit cost.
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
    const steps = priceStepFindings(group);
    findings.push(...steps);
    const stepped = new Set(steps.map((finding) => finding.id));

    if (group.length < MIN_DELIVERIES_FOR_BASELINE) continue;
    const baseline = median(group.map(comparablePrice));
    if (baseline <= 0) continue;
    for (const delivery of group) {
      const finding = priceFinding(delivery, baseline);
      // A decimal step already explained against the previous delivery is not repeated.
      if (finding && !(finding.reason === "decimal_slip" && stepped.has(delivery.id))) {
        findings.push(finding);
      }
    }
  }

  return findings.sort((a, b) => b.impact - a.impact);
}
