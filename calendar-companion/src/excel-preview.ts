import type { ExcelJob, ExcelResult } from "./excel-tables";
import { ExcelFailure, excelHint, isExcelCode, workbookLimit, type ExcelCode, type ExcelIssue } from "./excel-failure";
import { paginateTables, type TablePage } from "./excel-pages";
import { literal } from "./eml-text";

declare const __EXCEL_WORKER__: string;
const encoder = new TextEncoder();
const size = (text: string) => encoder.encode(text).byteLength;
export const MAX_FILES = 4;
const MAX_INLINE = 512 * 1024;
const MAX_OUTPUT = 16 * 1024 * 1024;
export const NO_TABLES = "\n_No preview available for spreadsheet attachments. Check the original workbook._\n";
export const PENDING_TITLE = "Pending Excel table";
export function pendingTable(path: string): string {
  return "### " + PENDING_TITLE + "\n\n" + path.split("/").at(-1) + " · Preview unavailable.\n\n";
}
export type Workbook = { label: string; path: string; data: ArrayBuffer | (() => Promise<ArrayBuffer>); size?: number };
type Preview = ExcelResult & { rendered: string[]; issues: ExcelIssue[]; pages: TablePage[] };
type Outcome = { value?: ExcelResult; code?: ExcelCode };

function reference(path: string): string {
  const name = path.split("/").at(-1) ?? "";
  return /^\d{3}(?:-[a-zA-Z0-9-]{1,36})?\.xls[xbm]?$/i.test(name) ? name : "Workbook";
}
function diagnostic(path: string, code: ExcelCode): string {
  return "_Excel · " + reference(path) + " · " + code + " · " + excelHint(code) + "_";
}
export function failureCode(text: string, path: string): ExcelCode | undefined {
  const start = "_Excel · " + reference(path) + " · ";
  const index = text.indexOf(start);
  if (index < 0 || index && text[index - 1] !== "\n") return;
  const code = text.slice(index + start.length, index + start.length + 20).split(" · ")[0];
  if (isExcelCode(code) && text.startsWith(diagnostic(path, code), index)) return code;
}
export function stripFailure(text: string, path: string): string {
  const code = failureCode(text, path);
  if (!code) return text;
  const row = diagnostic(path, code), i = text.indexOf(row), rest = text.slice(i + row.length);
  if (rest && !/^\r?\n/.test(rest)) return text;
  return text.slice(0, i) + rest.replace(/^\r?\n(?:\r?\n)?/, "");
}

function preview(job: ExcelJob, current: () => boolean, timeout: number): Promise<Outcome> {
  if (!current()) return Promise.resolve({ code: "cancelled" });
  if (typeof Worker === "undefined" || typeof __EXCEL_WORKER__ !== "string") return Promise.resolve({ code: "runtime" });
  return new Promise(resolve => {
    let url = "", worker: Worker | undefined;
    let timer: number, cancel: number, finished = false;
    const finish = (result: Outcome) => {
      if (finished) return;
      finished = true;
      window.clearTimeout(timer);
      window.clearInterval(cancel);
      worker?.terminate();
      if (url) URL.revokeObjectURL(url);
      resolve(result);
    };
    try {
      url = URL.createObjectURL(new Blob([__EXCEL_WORKER__], { type: "text/javascript" }));
      worker = new Worker(url);
      timer = window.setTimeout(() => finish({ code: "timeout" }), timeout);
      cancel = window.setInterval(() => { if (!current()) finish({ code: "cancelled" }); }, 200);
      worker.onmessage = ({ data }: MessageEvent<(ExcelResult & { code?: ExcelCode }) | null>) => {
        if (!data || !current()) { finish({ code: data ? "cancelled" : "worker" }); return; }
        const code = isExcelCode(data.code) ? data.code : undefined;
        if (typeof data.markdown !== "string" || !data.markdown) { finish({ code: code ?? "empty" }); return; }
        if (typeof data.partial !== "boolean") { finish({ code: "worker" }); return; }
        if (size(data.markdown) > job.budget) { finish({ code: "budget" }); return; }
        finish({ value: data, code: code ?? (data.partial ? "partial" : undefined) });
      };
      worker.onerror = event => { event.preventDefault(); finish({ code: "worker" }); };
      worker.onmessageerror = () => finish({ code: "worker" });
      // Retain original bytes for attachment export and verified local cleanup.
      worker.postMessage(job);
    } catch { finish({ code: "runtime" }); }
  });
}

async function convert(file: Workbook, budget: number, current: () => boolean, deadline: number, manual: boolean): Promise<Outcome> {
  const cap = workbookLimit(file.path);
  if (budget < 256) return { code: "budget" };
  if (file.size && file.size > cap) return { code: "size" };
  if (deadline <= Date.now()) return { code: "timeout" };
  try {
    const data = typeof file.data === "function" ? await file.data() : file.data;
    if (!current()) return { code: "cancelled" };
    if (!data?.byteLength) return { code: "unreadable" };
    if (data.byteLength > cap) return { code: "size" };
    const ext = /\.xlsb$/i.test(file.path) ? "xlsb" : /\.xls$/i.test(file.path) ? "xls" : "xlsx";
    const timeout = Math.min(manual ? 45000 : 30000, deadline - Date.now());
    if (timeout <= 0) return { code: "timeout" };
    return await preview({ data, ext, budget }, current, timeout);
  } catch (error) { return { code: error instanceof ExcelFailure ? error.code : "unreadable" }; }
}

export async function excelPreview(files: Workbook[], expected: number, budget: number, current: () => boolean,
  mode: "import" | "append" | "retry" = "import", progress?: (index: number, total: number) => void,
  batchSize = MAX_FILES, pageRoot?: string): Promise<Preview> {
  const sheets = files.filter(f => /\.xls[xbm]?$/i.test(f.path)).slice(0, 80);
  const title = mode === "retry" ? "\n" : "\n## Excel tables\n\nStored values · Expand a sheet to see the original row numbers and column letters.\n\n";
  const pages: TablePage[] = [];
  const rendered: string[] = [], issues: ExcelIssue[] = [];
  const empty = (): Preview => {
    let markdown = mode === "import" && size(NO_TABLES) <= budget ? NO_TABLES : "";
    if (markdown) for (const { path, code } of issues) {
      const row = diagnostic(path, code) + "\n\n";
      if (size(markdown) + size(row) > budget) break;
      markdown += row;
    }
    return { markdown, partial: true, rendered: [], issues, pages: [] };
  };
  if (expected > sheets.length) issues.push({ path: "", code: "extraction" });
  // Reserve space for pending markers before allocating bytes to tables, so deferred files remain retryable.
  const reserve = mode === "retry" ? 0 : sheets.reduce((sum, f) =>
    sum + size(pendingTable(f.path)) + 280, 0);
  let remaining = Math.min(MAX_INLINE, budget) - size(title) - reserve, outputBytes = MAX_OUTPUT;
  if (remaining < 512) { issues.push({ path: "", code: "budget" }); return empty(); }
  const total = mode === "import" ? sheets.length : Math.min(batchSize, MAX_FILES, sheets.length);
  const deadline = Date.now() + 60000;
  const output = [title];
  for (const [i, file] of sheets.entries()) {
    if (!current()) { issues.push({ path: file.path, code: "cancelled" }); return empty(); }
    const heading = "### " + literal(file.label.slice(0, 100)) + "\n\n";
    const limit = Math.floor(remaining / Math.max(1, total - i)) - size(heading);
    if (i < total) progress?.(i + 1, total);
    const { value, code }: Outcome = i < total ? await convert(file, outputBytes, current, deadline, mode !== "import") : { code: "limit" };
    if (code) issues.push({ path: file.path, code });
    if (!current() || code === "cancelled" || code === "changed") return empty();
    if (!value || value.partial || code) {
      if (mode !== "retry") output.push(pendingTable(file.path) + diagnostic(file.path, code ?? "parse") + "\n\n");
      continue;
    }
    const length = size(value.markdown);
    outputBytes -= length;
    let content = heading + value.markdown;
    if (length > limit) {
      const split = pageRoot === undefined ? null :
        await paginateTables(pageRoot, file.path, file.label, value.markdown).catch(() => null);
      if (!current()) { issues.push({ path: file.path, code: "cancelled" }); return empty(); }
      if (!split || size(heading + split.index) > remaining || pages.length + split.pages.length > 160) {
        issues.push({ path: file.path, code: "budget" });
        if (mode !== "retry") output.push(pendingTable(file.path) + diagnostic(file.path, "budget") + "\n\n");
        continue;
      }
      pages.push(...split.pages);
      content = heading + split.index;
    }
    output.push(content);
    remaining -= size(content);
    rendered.push(file.path);
  }
  if (!rendered.length) return empty();
  const markdown = output.join("");
  if (size(markdown) > Math.min(MAX_INLINE, budget)) { issues.push({ path: "", code: "budget" }); return empty(); }
  return { markdown, partial: rendered.length < expected || issues.length > 0, rendered, issues, pages };
}
