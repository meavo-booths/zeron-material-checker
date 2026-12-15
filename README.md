# Zeron Material Checker

**Release gate:** Follow [RELEASE_POLICY.md](RELEASE_POLICY.md). Prepare changes on `feat/*` branches and validate through `staging`. The only human gate is the `staging` → `main` release: one yes covers the release bundle, including its release tag and production SQL. Rollbacks, redeploys and production configuration changes outside a release need their own yes; this runbook is not approval. Use isolated non-production data and integrations for preview checks.

Meavo web app for reviewing Zeron delivery exports and highlighting unit-cost outliers by item code.

**Production:** [https://zeron.meavo.app](https://zeron.meavo.app)

## Features

- Sync delivery exports directly from a Google Sheets workbook (one tab per export date)
- CSV upload fallback for manual imports
- Outlier detection when `Ед.себестойност` deviates by more than 10% from the item baseline
- Dashboard with average price excluding outliers, outlier rows, process number, date, and attachment presence (`Име файл`)
- Item detail view with full delivery history

## Stack

- Next.js 15 App Router
- Prisma + Postgres (Neon), schema from `@meavo/db` (see [Database](#database))
- NextAuth credentials login
- Google Sheets API (service account)
- Vercel (`fra1`)

## Database

All MEAVO apps use one Postgres database (Neon). Its schema lives in **[meavo-db](https://github.com/meavo-booths/meavo-db)**, the only repository allowed to alter the database. This app consumes it as `@meavo/db`, pinned to a release tag in `package.json`, and Prisma reads `node_modules/@meavo/db/prisma/schema.prisma`.

Nothing is applied from this repo. It carries no Prisma schema and no SQL scripts; `npm install` and `npm run build` only run `prisma generate`, which reads the installed schema and never connects to a database. `npm run db:push` is disabled.

Schema changes, also for the `Zeron*` tables that only this app writes, are made in meavo-db and released under its policy. Then re-pin `@meavo/db` here through a PR into `staging` (see [AGENTS.md](AGENTS.md)).

## Setup

1. Install dependencies (this also generates the Prisma client from `@meavo/db`):

```bash
npm install
```

2. Copy environment file:

```bash
cp .env.example .env
```

3. There is no database setup step in this repo. The Zeron tables are part of the shared schema in meavo-db and are applied from there. Users and tool-card access are managed in meavo-gateway (see [Access](#access)).

4. Configure Google Sheets access in `.env`:

- `GOOGLE_SERVICE_ACCOUNT_JSON` — service account JSON string
- `GOOGLE_SHEETS_SPREADSHEET_ID` — workbook ID with dated tabs

Share the spreadsheet with the service account email.

5. Start the app:

```bash
npm run dev
```

## Access

Login is Google-only (`@meavo.com`). Access is granted via the **Zeron Materials** tool card in [meavo.app](https://meavo.app) gateway admin — same pattern as Clock, Hols, and the other satellite apps.

```bash
# In meavo-gateway:
npx tsx --env-file=.env.local scripts/seed-zeron-tool-card.ts
```

## Expected export columns

| Column | Field |
|--------|-------|
| A | Номер на процес |
| B | Дата |
| C | Код артикул |
| D | Име артикул |
| E | Стоково количество |
| F | Мярка |
| G | Ед.себестойност |
| H | Себестойност |
| I | Склад |
| J | Доп.разход |
| K | Тип артикул |
| L | Име файл |

Attachment in Zeron is inferred from column L: non-empty means yes.

### Line-ID exports (preferred)

The Zeron report „Опис на въведените доставки (детайлно) test“ (Справки → Търговия → Доставки) also shows **ID Процес** and **ID ред**. When the import finds an `ID ред` column it switches to line mode. Columns are matched by header, so their order doesn't matter. A header that equals a known name wins over one that only contains it, and each header feeds one field, so „Дата осчетоводяване“ cannot replace the date („Дата изпълнение процес“) and „Доп.разход - документ“ cannot replace `Доп.разход`.

- **Merged copies.** Zeron repeats a line once per attached file. The import merges these copies by `ID ред` and joins the file names.
- **Extra costs.** Rows with `OperationType` 30 are extra costs (Мито, Доставка…), with or without a label in `Доп.разход`. Older exports without that column mark them with a label, or with an amount and no quantity or unit cost. Each shares the `ID ред` of the material line it belongs to; its `Себестойност` is added to that line's `extraCost` and listed, with the supplier, document, date and process of the charge, in `extraCostDetails`. Zeron's `Ед.себестойност` and `Себестойност` on the material line already include these charges; `Нетна цена` does not.
- **Document, supplier and price details.** When the report has them, each line also stores the Zeron document (`Документ No`), the accounting and invoice dates, the supplier (`Код контрагент`, `Име контрагент`, `ЕИК/ЕГН`), the supplier's invoice number (`Коресп. док. No`), the net price in EUR (`Нетна цена`), the invoice price, currency and rate (`Ориг. цена`, `Валута`, `Курс`), who entered it (`Съставител`) and whether the process is finished (`Приключен процес`).
- **Process replacement.** Each import replaces every stored row of the processes it contains, so corrections made in Zeron replace the old rows instead of duplicating them. Older exports can no longer re-add a process once it has been loaded by line ID.
- **Numbers.** Thousands may be grouped with spaces (`1 587.60`). A single `.` or `,` is read as the decimal mark.

The **Entry errors** page checks for these kinds of mistake. Prices are compared on the net price when the export has it, so a change in allocated freight or customs is not mistaken for a price change.

- prices entered in leva (≈ 1.95583× the item's median);
- prices exactly twice or half the median, which usually means a pack-size or quantity mix-up; a ratio near both 1.956 and 2 gets the nearer label;
- misplaced decimal points (≈ 10×, 100× or 1000× the median);
- jumps of about 10×, 100× or 1000× from the item's previous delivery. Each is flagged once, where it happens, and the later deliveries that kept the new price count towards its amount at stake. The delivery that returns to the old price is not flagged;
- line totals that don't equal quantity × unit cost.

Unit-of-measure mix-ups are listed below these.

The page also lists **deliveries missing from Zeron's latest export**. These are stored processes whose date a newer line-ID import covered, but which that import didn't contain. That usually means the delivery was deleted in Zeron or re-entered under a new number, so its old rows are counted twice. Deliveries within 7 days of either end of the export's dates are not checked. Nothing is deleted automatically.

It also lists **processes not in the last full Zeron export**. A line-ID import replaces every process it contains, so any process still stored from an earlier import was not in it. That only means something for an export of the whole history: the daily report covers the current month only. An import counts as a full export when its earliest date (`Дата осчетоводяване`, else the delivery date) is on or before the earliest date of everything imported before it. The newest such import is used, and only processes dated up to its latest date are listed, since newer ones may have been entered after the export was taken. This works the same for a sheet tab and a CSV upload, with no extra setting; the import result also says how many processes such an export did not contain. To run the check, export the report for the whole history and upload it, or put it in a tab of the sync workbook. Nothing is deleted automatically.

## Deploy

See [docs/deployment.md](docs/deployment.md).

## Scripts

- `npm run dev` — local development
- `npm run build` — production build (`prisma generate`, then `next build`)
- `npm run db:generate` — regenerate the Prisma client from `@meavo/db`
- `npm run db:push` — disabled; schema changes go through meavo-db
- `npm test` — run parser/outlier tests

## Cron sync

`vercel.json` registers `/api/cron/sync-sheet` every 6 hours. Protect it with `CRON_SECRET`.

```bash
curl -H "Authorization: Bearer $CRON_SECRET" https://zeron.meavo.app/api/cron/sync-sheet
```

## Daily Zeron feed

Zeron e-mails the report „Опис на въведените доставки (детайлно) test“ to Boyan's mailbox every day. The Apps Script [`scripts/zeron-mail-feed.gs`](scripts/zeron-mail-feed.gs), bound to the sync workbook, copies the newest attachment into the tab **Zeron daily** every hour and labels the e-mail `Zeron feed/imported`. The cron sync above then imports that tab. Rows carry Zeron's „ID ред“, so each process in the file replaces its stored rows: corrections in Zeron update rather than duplicate.

The tab is overwritten rather than adding one per day, so a forced re-sync can never replay an older day over a later correction. Setup steps are at the top of the script.

The sheet sync reads whole tabs and imports only tabs with an „ID ред“ column. Older exports (such as the tab „21/07/2026“) are skipped as "old export format": importing them again would re-add rows of processes that Zeron has since deleted or re-entered. They stay in the workbook for reference.
