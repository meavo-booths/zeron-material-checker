/**
 * Zeron daily feed: mailbox → Material Checker workbook.
 *
 * Zeron e-mails the report „Опис на въведените доставки (детайлно) test“ every day.
 * This script finds the newest such e-mail, copies its attachment into the tab
 * FEED_TAB of the workbook it is bound to, and labels the e-mail so it is handled once.
 * The app's 6-hourly sheet sync (/api/cron/sync-sheet) then imports the tab; rows keyed
 * by Zeron's „ID ред“ replace their whole process, so overlapping days never duplicate.
 *
 * One fixed tab is overwritten each day on purpose: with a tab per day, a forced
 * re-sync could replay an older day over a later correction made in Zeron.
 *
 * Setup (once), in the Material Checker workbook:
 *   1. Extensions → Apps Script, paste this file.
 *   2. Run `checkLatestEmail` once and allow access; it changes nothing and logs what it found.
 *   3. Run `installTrigger` once: it runs `importLatestZeronEmail` every hour.
 */

// in:anywhere also covers Spam: Zeron sends as a meavo.com address from its own servers.
const SEARCH = 'in:anywhere subject:"Опис на въведените доставки" has:attachment newer_than:7d';
const DONE_LABEL = "Zeron feed/imported";
const FEED_TAB = "Zeron daily";
/** A header that only the line-level report has; marks the header row. */
const HEADER_MARK = "ID ред";

function importLatestZeronEmail() {
  const found = findLatest_();
  if (!found) return;

  const matrix = toMatrix_(found.attachment);
  writeFeedTab_(matrix);
  found.message.getThread().addLabel(doneLabel_());
  console.log(`Imported ${matrix.length - 1} rows from „${found.attachment.getName()}“ (${found.message.getDate()}).`);
}

/** Dry run: logs the newest unhandled e-mail and its first rows, writes nothing. */
function checkLatestEmail() {
  const found = findLatest_();
  if (!found) return;
  const matrix = toMatrix_(found.attachment);
  console.log(`From: ${found.message.getFrom()} | ${found.message.getDate()} | ${found.attachment.getName()} | ${matrix.length - 1} data rows`);
  matrix.slice(0, 3).forEach((row) => console.log(JSON.stringify(row)));
}

function installTrigger() {
  ScriptApp.getProjectTriggers()
    .filter((t) => t.getHandlerFunction() === "importLatestZeronEmail")
    .forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger("importLatestZeronEmail").timeBased().everyHours(1).create();
}

function findLatest_() {
  const label = doneLabel_();
  for (const thread of GmailApp.search(SEARCH, 0, 20)) {
    if (thread.getLabels().some((l) => l.getName() === label.getName())) continue;
    const messages = thread.getMessages();
    for (let i = messages.length - 1; i >= 0; i--) {
      const attachment = messages[i]
        .getAttachments()
        .find((a) => /\.(xlsx|xls|csv)$/i.test(a.getName()));
      if (attachment) return { message: messages[i], attachment };
    }
  }
  console.log("No new Zeron e-mail.");
  return null;
}

function doneLabel_() {
  return GmailApp.getUserLabelByName(DONE_LABEL) || GmailApp.createLabel(DONE_LABEL);
}

/** Attachment → rows of strings, starting at the header row. */
function toMatrix_(attachment) {
  let rows;
  if (/\.csv$/i.test(attachment.getName())) {
    rows = Utilities.parseCsv(attachment.getDataAsString("UTF-8"));
  } else {
    // Store the workbook, copy it as a Google Sheet (Drive converts on copy), read it,
    // then trash both temporary files.
    const xlsx = DriveApp.createFile(attachment.copyBlob()).setName(`zeron-feed-tmp-${Date.now()}.xlsx`);
    let sheetId = null;
    try {
      sheetId = convertToSheet_(xlsx.getId());
      const temp = SpreadsheetApp.openById(sheetId);
      const zone = temp.getSpreadsheetTimeZone();
      rows = temp
        .getSheets()[0]
        .getDataRange()
        .getValues()
        .map((row) => row.map((cell) => cellText_(cell, zone)));
    } finally {
      xlsx.setTrashed(true);
      if (sheetId) DriveApp.getFileById(sheetId).setTrashed(true);
    }
  }

  const headerAt = rows.findIndex((row) => row.some((cell) => String(cell).trim() === HEADER_MARK));
  if (headerAt < 0) {
    throw new Error(`No „${HEADER_MARK}“ column in ${attachment.getName()}: is the report's column setup unchanged?`);
  }
  return rows.slice(headerAt);
}

/** Copies a Drive file as a Google Sheet through the Drive REST API; returns the new ID. */
function convertToSheet_(fileId) {
  const response = UrlFetchApp.fetch(`https://www.googleapis.com/drive/v3/files/${fileId}/copy`, {
    method: "post",
    contentType: "application/json",
    headers: { Authorization: `Bearer ${ScriptApp.getOAuthToken()}` },
    payload: JSON.stringify({ name: `zeron-feed-tmp-${Date.now()}`, mimeType: MimeType.GOOGLE_SHEETS }),
  });
  return JSON.parse(response.getContentText()).id;
}

/** Plain text the app's parser reads: ISO dates, numbers with a dot decimal. */
function cellText_(cell, zone) {
  if (cell instanceof Date) return Utilities.formatDate(cell, zone, "yyyy-MM-dd'T'HH:mm:ss");
  if (typeof cell === "number") return String(cell);
  return cell === null || cell === undefined ? "" : String(cell);
}

function writeFeedTab_(matrix) {
  const book = SpreadsheetApp.getActive();
  const sheet = book.getSheetByName(FEED_TAB) || book.insertSheet(FEED_TAB);
  const width = Math.max(...matrix.map((row) => row.length));
  const padded = matrix.map((row) => row.concat(Array(width - row.length).fill("")));

  sheet.clear();
  const range = sheet.getRange(1, 1, padded.length, width);
  range.setNumberFormat("@"); // keep codes like 01001 and numbers exactly as written
  range.setValues(padded);
}
