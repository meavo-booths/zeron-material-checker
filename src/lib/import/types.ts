export type ImportRowError = {
  row: number;
  message: string;
};

export type ImportResult = {
  ok: boolean;
  created: number;
  updated: number;
  skipped: number;
  errors: ImportRowError[];
  /**
   * Set when the import was a full-history line-ID export: stored processes it did not
   * contain, listed on the Entry errors page. Null or absent otherwise.
   */
  missingFromFullExport?: number | null;
};

export function emptyImportResult(): ImportResult {
  return {
    ok: true,
    created: 0,
    updated: 0,
    skipped: 0,
    errors: [],
  };
}
