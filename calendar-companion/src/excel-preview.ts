import type { ExcelJob, ExcelResult } from "./excel-tables";
import { literal } from "./eml-text";

declare const __EXCEL_WORKER__: string;
const encoder = new TextEncoder();
const size = (text: string) => encoder.encode(text).byteLength;
const MAX_FILES = 4;
const MAX_BYTES = 384 * 1024;
export const NO_TABLES = "\n_No preview available for spreadsheet attachments. Check the original workbook._\n";
export const PENDING_TITLE = "Pending Excel table";
export function pendingTable(path: string): string {
  // Only called with the generated ASCII filename, never a raw attachment name.
  return "### " + PENDING_TITLE + "\n\n" + path.split("/").at(-1) + " · Preview unavailable.\n\n";
}
type Workbook = { label: string; path: string; data: ArrayBuffer };

function preview(job: ExcelJob, current: () => boolean, timeout: number): Promise<ExcelResult | null> {
  if (typeof Worker === "undefined" || typeof __EXCEL_WORKER__ !== "string" || !current()) return Promise.resolve(null);
  return new Promise(resolve => {
    let url = "", worker: Worker | undefined;
    let timer: number, cancel: number;
    const finish = (result: ExcelResult | null) => {
      window.clearTimeout(timer);
      window.clearInterval(cancel);
      worker?.terminate();
      if (url) URL.revokeObjectURL(url);
      resolve(result);
    };
    try {
      url = URL.createObjectURL(new Blob([__EXCEL_WORKER__], { type: "text/javascript" }));
      worker = new Worker(url);
      timer = window.setTimeout(() => finish(null), timeout);
      cancel = window.setInterval(() => { if (!current()) finish(null); }, 250);
      worker.onmessage = ({ data }: MessageEvent<ExcelResult | null>) => {
        finish(data && typeof data.markdown === "string" && size(data.markdown) <= job.budget ? data : null);
      };
      worker.onerror = event => { event.preventDefault(); finish(null); };
      worker.onmessageerror = () => finish(null);
      // Clone rather than transfer. The original bytes are still needed by the create-only exporter.
      worker.postMessage(job);
    } catch { finish(null); }
  });
}

export async function excelPreview(files: Workbook[], expected: number, budget: number, current: () => boolean, mode: "import" | "append" | "retry" = "import"): Promise<ExcelResult & { rendered?: string[] }> {
  const sheets = files.filter(f => /\.xls[xbm]?$/i.test(f.path));
  let remaining = Math.min(MAX_BYTES, budget);
  const title = mode === "retry" ? "\n" : "\n## Excel tables\n\nStored values · Expand a sheet to see the original row numbers and column letters.\n\n";
  const footer = "_Partial preview. See the original workbook for omitted data._\n";
  remaining -= size(title + footer);
  if (remaining < 1024) return { markdown: "", partial: true };
  const selected = sheets.slice(0, MAX_FILES);
  let partial = selected.length !== expected;
  const deadline = Date.now() + 12000;
  const output = [title];
  const rendered: string[] = [];
  let limited = partial;
  for (const [i, file] of selected.entries()) {
    if (!current()) return { markdown: "", partial: true };
    const heading = "### " + literal(file.label.slice(0, 100)) + "\n\n";
    const ext = file.path.endsWith(".xlsb") ? "xlsb" : file.path.endsWith(".xls") ? "xls" : "xlsx";
    const limit = Math.floor(remaining / (selected.length - i)) - size(heading);
    const timeout = Math.min(6000, deadline - Date.now());
    const result = timeout > 0 && limit > 256 && file.data.byteLength <= (ext === "xls" ? 4 : 8) * 1024 * 1024
      ? await preview({ data: file.data, ext, budget: limit }, current, timeout) : null;
    if (mode === "retry" && !result?.markdown) { partial = true; continue; }
    const message = result?.markdown ? heading + result.markdown : pendingTable(file.path);
    const length = size(message);
    if (length > remaining) {
      if (mode === "retry") { partial = true; continue; }
      partial = limited = true;
      break;
    }
    output.push(message);
    if (result?.markdown) rendered.push(file.path);
    remaining -= length;
    limited ||= !!result?.markdown && result.partial;
    partial ||= !result || result.partial;
  }
  // Do not reserve the section heading for an error. A later manual import can still add the tables.
  if (!rendered.length) return { markdown: mode === "import" ? NO_TABLES : "", partial: true };
  if (limited) output.push(footer);
  return { markdown: output.join(""), partial, rendered };
}
