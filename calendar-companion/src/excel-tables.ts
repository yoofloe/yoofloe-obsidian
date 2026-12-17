import { read, utils, type CellObject, type WorkSheet } from "xlsx";
import { checkWorkbook } from "./excel-guard";
import { literal } from "./eml-text";

export interface ExcelJob { data: ArrayBuffer; ext: "xls" | "xlsx" | "xlsb"; budget: number }
export interface ExcelResult { markdown: string; partial: boolean }
type RecordRow = { index: number; cells: Map<number, string> };
const MAX_ROWS = 128, MAX_COLS = 80, MAX_SHEETS = 16, MAX_VALUE = 160;
const encoder = new TextEncoder();
const size = (text: string) => encoder.encode(text).byteLength;
const width = (text: string) => [...text].reduce((n, c) => n + (c.charCodeAt(0) > 255 ? 2 : 1), 0);

// Optional HTML break opportunities keep long identifiers copyable without forcing horizontal scrolling.
function display(value: string, limit: number): string {
  const escaped = literal(value);
  if (width(value) <= limit) return escaped;
  return escaped.replace(/\S+/gu, token => {
    const units = token.match(/&#\d+;|./gu) ?? [];
    let used = 0;
    return units.map(unit => {
      const length = unit.charCodeAt(0) > 255 ? 2 : 1;
      const wrap = used + length > limit;
      used = wrap ? length : used + length;
      return (wrap ? "<wbr>" : "") + unit;
    }).join("");
  });
}
const line = (cells: string[]) => "> | " + cells.join(" | ") + " |\n";

// For broad reports present a few records at a time, keeping each original column letter alongside its values.
function wideTable(rows: RecordRow[], columns: number[], budget: number): { text: string; shown: number } {
  const blocks: string[] = [];
  let shown = 0;
  for (let start = 0; start < rows.length; start += 3) {
    const subset = rows.slice(start, start + 3);
    let block = ">\n" + line(["Col", ...subset.map(row => "Row " + row.index)]) +
      line(["---", ...subset.map(() => "---")]);
    for (const c of columns) {
      const fields = subset.map(row => display(row.cells.get(c) ?? "", subset.length === 3 ? 8 : 12));
      if (fields.some(Boolean)) block += line([utils.encode_col(c), ...fields]);
    }
    const length = size(block);
    if (length > budget) break;
    blocks.push(block);
    shown += subset.length;
    budget -= length;
  }
  return { text: blocks.join(""), shown };
}

// Use Excel coordinates, including when a sheet starts below row 1 or contains sparse columns.
function table(sheet: WorkSheet, name: string, budget: number, open: boolean, scanRows: number): ExcelResult {
  const values = new Map<number, RecordRow>(), widths = new Map<number, number>();
  let partial = !!sheet["!fullref"];
  const rowInfo = sheet["!rows"], colInfo = sheet["!cols"];
  for (const key of Object.keys(sheet)) {
    if (!/^[A-Z]{1,3}[1-9]\d{0,6}$/.test(key)) continue;
    const { r, c } = utils.decode_cell(key);
    const cell = sheet[key] as CellObject;
    if (rowInfo?.[r]?.hidden || colInfo?.[c]?.hidden || cell.t === "z" || cell.v == null) continue;
    if (r >= scanRows || c >= 16384 || !values.has(r) && values.size >= MAX_ROWS) { partial = true; continue; }
    // Only the stored display value. Never use formula text, cell HTML, comments or link targets.
    const raw = cell.w ?? String(cell.v);
    if (!raw.trim()) continue;
    let value = raw;
    if (raw.length > MAX_VALUE) {
      value = raw.slice(0, MAX_VALUE).replace(/[\ud800-\udbff]$/, "") + "…";
      partial = true;
    }
    const row = values.get(r) ?? { index: r + 1, cells: new Map<number, string>() };
    row.cells.set(c, value);
    values.set(r, row);
    widths.set(c, Math.max(widths.get(c) ?? 6, width(value)));
  }
  const columns = [...widths.keys()].sort((a, b) => a - b);
  if (columns.length > MAX_COLS) { columns.length = MAX_COLS; partial = true; }
  const rows = [...values.values()].sort((a, b) => a.index - b.index);
  if (!columns.length) return { markdown: "", partial };

  // Each block fits up to three short data columns or a single long one.
  const groups: number[][] = [];
  let group: number[] = [], used = 0;
  for (const col of columns) {
    const next = widths.get(col)!;
    if (group.length && (group.length >= 3 || used + next > 30)) {
      groups.push(group); group = []; used = 0;
    }
    group.push(col); used += next;
  }
  groups.push(group);
  const title = literal(name.slice(0, 100));
  const lead = "> [!example]" + (open && groups.length <= 6 && rows.length <= 60 ? "+" : "-") + " " + title;
  if (columns.length > 12 && groups.length > 6) {
    const wide = wideTable(rows, columns, budget - size(lead) - 100);
    if (wide.shown) {
      partial ||= wide.shown < rows.length;
      const caption = lead + " · " + wide.shown + " rows · By column" + (partial ? " · Partial" : "");
      return { markdown: caption + "\n" + wide.text + "\n", partial };
    }
  }
  const blocks = groups.map(cols => ({
    header: ">\n" + line(["Row", ...cols.map(c => utils.encode_col(c))]) + line(["---:", ...cols.map(() => "---")]),
    body: "",
  }));
  let remaining = budget - size(lead) - 100 - blocks.reduce((sum, block) => sum + size(block.header), 0);
  let shown = 0;
  for (const row of rows) {
    const next = groups.map(cols => {
      const limit = cols.length === 3 ? 8 : cols.length === 2 ? 11 : 18;
      const fields = cols.map(c => display(row.cells.get(c) ?? "", limit));
      return fields.some(Boolean) ? line([String(row.index), ...fields]) : "";
    });
    const length = size(next.join(""));
    if (!length) continue;
    if (remaining < length) { partial = true; break; }
    remaining -= length;
    shown++;
    for (const [i, text] of next.entries()) blocks[i].body += text;
  }
  if (!shown) return { markdown: "", partial: true };
  const rendered = blocks.filter(block => block.body).map(block => block.header + block.body);
  const caption = lead + " · " + shown + (shown === 1 ? " row" : " rows") + (partial ? " · Partial" : "");
  return { markdown: caption + "\n" + rendered.join("") + "\n", partial };
}

/** Runs in a short-lived worker with no vault handles or user account data. */
export function workbookTables(job: ExcelJob): ExcelResult {
  checkWorkbook(job.data, job.ext);
  const normal = readTables(job, MAX_ROWS);
  if (normal.markdown || !normal.partial) return normal;
  // Some templates have no visible values in the opening rows. A single deeper pass
  // still caps the output at 128 populated rows, and never enables source cleanup.
  return { ...readTables(job, 512), partial: true };
}

function readTables(job: ExcelJob, scanRows: number): ExcelResult {
  const book = read(new Uint8Array(job.data), {
    type: "array", sheetRows: scanRows, sheets: Array.from({ length: MAX_SHEETS }, (_, i) => i),
    dense: false, cellStyles: true, cellText: true, cellFormula: false, cellHTML: false,
    bookVBA: false, bookDeps: false, bookFiles: false, sheetStubs: false,
  });
  const selected = book.SheetNames.slice(0, MAX_SHEETS).filter((_, i) => !book.Workbook?.Sheets?.[i]?.Hidden);
  let partial = book.SheetNames.length > MAX_SHEETS;
  let remaining = Math.min(job.budget, 384 * 1024);
  const sections: string[] = [];
  for (const [index, name] of selected.entries()) {
    const sheet = book.Sheets[name];
    if (!sheet || sheet["!type"] && sheet["!type"] !== "sheet") { partial = true; continue; }
    const allow = Math.floor(remaining / (selected.length - index));
    const result = table(sheet, name, allow, !sections.length, scanRows);
    partial ||= result.partial;
    if (!result.markdown) continue;
    const cost = size(result.markdown);
    if (cost > remaining) { partial = true; break; }
    sections.push(result.markdown);
    remaining -= cost;
  }
  return { markdown: sections.join(""), partial: partial || !sections.length };
}
