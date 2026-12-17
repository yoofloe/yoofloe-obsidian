import { workbookTables, type ExcelJob } from "./excel-tables";

// The worker receives only one local workbook, its format and its output budget.
self.onmessage = (event: MessageEvent<ExcelJob>) => {
  try { self.postMessage(workbookTables(event.data)); }
  catch { self.postMessage(null); }
};
