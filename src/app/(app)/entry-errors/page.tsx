import Link from "next/link";
import { requireZeronAccess } from "@/lib/meavo-auth";
import { getUnitMismatchDashboardData } from "@/lib/domain/dashboard";
import {
  formatAmount,
  formatCurrency,
  formatDate,
  formatPercent,
  formatQuantity,
} from "@/lib/analysis/outliers";
import { comparablePrice, type EntryCheckReason } from "@/lib/analysis/entry-checks";

type SearchParams = Promise<{ itemCode?: string }>;

const ENTRY_CHECK_LABELS: Record<EntryCheckReason, string> = {
  currency_leva: "Leva?",
  doubled_or_halved: "2× or ½",
  decimal_slip: "Decimal slip",
  price_step: "Jump vs previous",
  line_total_mismatch: "Total ≠ qty × price",
};

export default async function EntryErrorsPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  await requireZeronAccess();
  const params = await searchParams;
  const { findings, entryChecks, missingDeliveries, fullExportReconciliation, stats } =
    await getUnitMismatchDashboardData({
      itemCode: params.itemCode?.trim() || undefined,
    });
  const { fullExport, missing: notInFullExport } = fullExportReconciliation;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-meavo-ink">Entry errors</h1>
        <p className="mt-1 text-sm text-meavo-grey">
          Delivery lines that look mistyped: prices entered in leva, prices exactly twice
          or half the usual one, misplaced decimal points, jumps of about 10× from the
          item&apos;s previous delivery, totals that do not match quantity × unit cost, and
          unit-of-measure mix-ups (e.g. 5×30m rolls entered as 150 rolls). Prices are
          compared on the invoice&apos;s net price, so allocated freight or customs does not
          count as a price change. Sorted by the euro amount at stake. Also lists
          deliveries that a newer Zeron export no longer contains, which usually means
          they were deleted or re-entered in Zeron and are now counted twice, and processes
          that the last full-history export did not contain.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-3 lg:grid-cols-6">
        <StatCard label="Deliveries scanned" value={stats.totalDeliveries} />
        <StatCard label="Not in full export" value={stats.notInFullExport} />
        <StatCard label="Missing from Zeron" value={stats.missingDeliveries} />
        <StatCard label="Price entry checks" value={stats.entryCheckRows} />
        <StatCard label="Unit mix-ups" value={stats.suspectedRows} />
        <StatCard label="Affected items" value={stats.affectedItems} />
      </div>

      <form method="get" className="card flex flex-wrap items-end gap-4">
        <div className="min-w-[12rem] flex-1">
          <label className="mb-1 block text-sm font-medium" htmlFor="itemCode">
            Item code
          </label>
          <input
            id="itemCode"
            name="itemCode"
            defaultValue={params.itemCode ?? ""}
            className="input"
            placeholder="0114"
          />
        </div>
        <button type="submit" className="btn-secondary">
          Apply filter
        </button>
      </form>

      {!fullExport && (
        <section className="space-y-3">
          <h2 className="text-lg font-semibold text-meavo-ink">
            Processes not in the last full Zeron export
          </h2>
          <div className="card">
            <p className="text-sm text-meavo-grey">
              No full-history export to compare with yet. An import counts as one when it
              reaches back at least as far as everything imported before it; the daily report
              covers the current month only. To check for processes deleted or re-entered in
              Zeron, export „Опис на въведените доставки (детайлно)“ for the whole history and
              upload it on the Sync page.
            </p>
          </div>
        </section>
      )}

      {fullExport && (
        <section className="space-y-3">
          <div>
            <h2 className="text-lg font-semibold text-meavo-ink">
              Processes not in the last full Zeron export
            </h2>
            <p className="mt-1 text-sm text-meavo-grey">
              {fullExport.sourceName}, imported {formatDate(fullExport.importedAt)}, covers{" "}
              {formatDate(fullExport.firstDate)}–{formatDate(fullExport.lastDate)}, which reaches
              back as far as everything stored before it, so it should contain every process
              stored here up to {formatDate(fullExport.lastDate)}. These processes were not in
              it. Look each one up in Zeron: if it was deleted, or re-entered under a new
              number, its rows here are stale and should be removed. A process whose lines were
              all rejected at import (e.g. no unit cost) can also show up here. Nothing is
              deleted automatically.
            </p>
          </div>
          {notInFullExport.length === 0 ? (
            <div className="card">
              <p className="text-sm text-meavo-grey">
                Every stored process up to {formatDate(fullExport.lastDate)} is in this export.
              </p>
            </div>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Process</th>
                    <th>Supplier</th>
                    <th>Date</th>
                    <th className="text-right">Lines</th>
                    <th className="text-right">Total</th>
                    <th>Last imported from</th>
                  </tr>
                </thead>
                <tbody>
                  {notInFullExport.map((row) => (
                    <tr key={`${row.processNumber}-${row.importRunId}`}>
                      <td className="font-medium">
                        {row.processNumber}
                        {!row.lineKeyed && (
                          <span className="badge-warning ml-2">old format</span>
                        )}
                      </td>
                      <td>{row.supplierName ?? "—"}</td>
                      <td className="whitespace-nowrap">{formatDate(row.firstDate)}</td>
                      <td className="text-right">{row.lineCount}</td>
                      <td className="text-right">{formatAmount(row.totalCost)}</td>
                      <td className="text-meavo-grey">
                        {row.importSourceName} · {formatDate(row.importedAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {missingDeliveries.length > 0 && (
        <section className="space-y-3">
          <div>
            <h2 className="text-lg font-semibold text-meavo-ink">
              Deliveries missing from Zeron&apos;s latest export
            </h2>
            <p className="mt-1 text-sm text-meavo-grey">
              A newer export covered these dates but didn&apos;t contain these processes. Look
              each one up in Zeron: if it was deleted, or re-entered under a new number, its
              rows here are stale and should be removed. A delivery whose lines were all
              rejected at import (e.g. no unit cost) can also show up here.
            </p>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Process</th>
                  <th>Date</th>
                  <th className="text-right">Lines</th>
                  <th className="text-right">Value</th>
                  <th>Last imported from</th>
                  <th>Not in</th>
                </tr>
              </thead>
              <tbody>
                {missingDeliveries.map((row) => (
                  <tr key={`${row.processNumber}-${row.importRunId}`}>
                    <td className="font-medium">
                      {row.processNumber}
                      {!row.lineKeyed && (
                        <span className="badge-warning ml-2">old format</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap">{formatDate(row.deliveryDate)}</td>
                    <td className="text-right">{row.lineCount}</td>
                    <td className="text-right">{formatCurrency(row.totalCost)}</td>
                    <td className="text-meavo-grey">
                      {row.importSourceName} · {formatDate(row.importedAt)}
                    </td>
                    <td className="text-meavo-grey">
                      {row.missingFrom.sourceName} · {formatDate(row.missingFrom.importedAt)}{" "}
                      (covers {formatDate(row.missingFrom.firstDate)}–
                      {formatDate(row.missingFrom.lastDate)})
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-meavo-ink">Price entry checks</h2>
        {entryChecks.length === 0 ? (
          <div className="card">
            <p className="text-sm text-meavo-grey">
              No leva prices, doubled prices, decimal slips, price jumps or mismatched totals
              found.
            </p>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Check</th>
                  <th>Item</th>
                  <th>Date · process</th>
                  <th className="text-right">Qty</th>
                  <th className="text-right">Net price</th>
                  <th className="text-right">Usual / previous</th>
                  <th className="text-right">At stake</th>
                  <th>Why</th>
                </tr>
              </thead>
              <tbody>
                {entryChecks.map((row) => (
                  <tr key={`${row.id}-${row.reason}`}>
                    <td>
                      <span
                        className={
                          row.reason === "line_total_mismatch" ? "badge-warning" : "badge-danger"
                        }
                      >
                        {ENTRY_CHECK_LABELS[row.reason]}
                      </span>
                    </td>
                    <td>
                      <Link
                        href={`/items/${encodeURIComponent(row.itemCode)}`}
                        className="font-medium hover:underline"
                      >
                        {row.itemCode}
                      </Link>{" "}
                      {row.itemName || "—"}
                    </td>
                    <td className="whitespace-nowrap">
                      {formatDate(row.accountingDate ?? row.deliveryDate)} · {row.processNumber || "—"}
                      {row.supplierName ? (
                        <div className="text-xs text-meavo-grey">
                          {row.supplierName}
                          {row.supplierInvoiceNumber ? ` · ${row.supplierInvoiceNumber}` : ""}
                        </div>
                      ) : null}
                    </td>
                    <td className="text-right">
                      {formatQuantity(row.quantity)} {row.unit ?? ""}
                    </td>
                    <td className="text-right">{formatCurrency(comparablePrice(row))}</td>
                    <td className="text-right">
                      {row.baselineUnitCost === null ? "—" : formatCurrency(row.baselineUnitCost)}
                    </td>
                    <td className="text-right">{formatAmount(row.impact)}</td>
                    <td className="text-meavo-grey">{row.explanation}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <h2 className="text-lg font-semibold text-meavo-ink">Unit-of-measure mix-ups</h2>

      {findings.length === 0 ? (
        <div className="card">
          <p className="text-sm text-meavo-grey">
            No reciprocal quantity/price mismatches found. Need at least three deliveries
            with quantity for an item to establish a typical pattern.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {findings.map((row) => (
            <section key={row.id} className="card space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-lg font-semibold">
                    {row.itemCode} · {row.itemName || "—"}
                  </h2>
                  <p className="mt-1 text-sm text-meavo-grey">
                    {formatDate(row.deliveryDate)} · process {row.processNumber || "—"} ·{" "}
                    {row.unit ?? "unit"}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <span
                    className={
                      row.reason === "reciprocal_qty_price"
                        ? "badge-danger"
                        : "badge-warning"
                    }
                  >
                    {row.reason === "reciprocal_qty_price"
                      ? "Reciprocal qty/price"
                      : "Stable line total"}
                  </span>
                  <Link
                    href={`/items/${encodeURIComponent(row.itemCode)}`}
                    className="btn-secondary text-xs"
                  >
                    Item history
                  </Link>
                </div>
              </div>

              <p className="text-sm text-meavo-ink">{row.explanation}</p>

              <div className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
                <Metric
                  label="Quantity"
                  value={`${formatQuantity(row.quantity)} (typical ${formatQuantity(row.typicalQuantity)})`}
                  hint={`${row.quantityFactor.toFixed(2)}×`}
                />
                <Metric
                  label="Unit cost"
                  value={`${formatCurrency(row.unitCost)} (typical ${formatCurrency(row.typicalUnitCost)})`}
                  hint={`${row.priceFactor.toFixed(2)}×`}
                />
                <Metric
                  label="Line total"
                  value={`${formatCurrency(row.lineTotal)} (typical ${formatCurrency(row.typicalLineTotal)})`}
                  hint={formatPercent(row.lineTotalDeviationPct)}
                />
                <Metric
                  label="Qty × price factor"
                  value={row.reciprocalScore.toFixed(2)}
                  hint="≈ 1 suggests unit mix-up"
                />
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

function StatCard({ label, value }: { label: string; value: number }) {
  return (
    <div className="card">
      <p className="text-sm text-meavo-grey">{label}</p>
      <p className="mt-2 text-2xl font-semibold text-meavo-ink">{value}</p>
    </div>
  );
}

function Metric({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint: string;
}) {
  return (
    <div className="rounded-xl bg-meavo-beige px-3 py-2">
      <p className="text-xs text-meavo-grey">{label}</p>
      <p className="mt-1 font-medium">{value}</p>
      <p className="text-xs text-meavo-grey">{hint}</p>
    </div>
  );
}
