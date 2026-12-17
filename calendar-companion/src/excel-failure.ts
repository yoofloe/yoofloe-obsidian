// Public messages are fixed. Do not copy parser errors, cell values or file paths into diagnostics.
const hints = {
  size: "Workbook exceeds the file size limit. Save a smaller copy.",
  expanded: "Expanded workbook data exceeds the safe preview limit. Split the sheets.",
  sheets: "Too many sheets to open safely. Save fewer sheets.",
  invalid: "Workbook structure could not be verified. Open it in Excel and save a fresh copy.",
  protected: "The file appears encrypted or password protected. Use an authorized readable copy.",
  unsupported: "This workbook format is unsupported. Save a standard XLSX copy.",
  runtime: "This device cannot run the required local preview. Try another device with the workbook.",
  parse: "Could not read the spreadsheet. Try exporting it as a new XLSX file.",
  empty: "No visible saved values in the preview range. Check the first 16 sheets, hidden rows and cached formula results.",
  timeout: "Local conversion timed out. Retry or use a smaller workbook.",
  cancelled: "Conversion stopped. The saved note is unchanged.",
  budget: "Not enough preview space remains. Use a smaller workbook or a shorter note.",
  partial: "Only part of this workbook is shown. Check the original for all values.",
  worker: "The local preview worker stopped unexpectedly. Retry the conversion.",
  limit: "The workbook batch limit was reached. Retry the remaining files.",
  missing: "Workbook is missing here. Check sync or retry on the device with the original.",
  unreadable: "Could not read this file. Wait for sync and check file access.",
  changed: "The note or workbook changed. Review it again before retrying.",
  extraction: "The workbook could not be extracted safely. Check the original email.",
  reduced: "Large workbook preview. Only a limited range of values is shown.",
} as const;
export type ExcelCode = keyof typeof hints;
export type ExcelIssue = { path: string; code: ExcelCode };
export function excelHint(code: ExcelCode): string { return hints[code]; }
export function isExcelCode(code: unknown): code is ExcelCode {
  return typeof code === "string" && Object.prototype.hasOwnProperty.call(hints, code);
}
export class ExcelFailure extends Error {
  constructor(readonly code: ExcelCode, message?: string) { super(message ?? hints[code]); }
}
export function workbookLimit(path: string): number {
  return (/\.xls$/i.test(path) ? 4 : /\.xlsb$/i.test(path) ? 8 : 20) * 1024 * 1024;
}
