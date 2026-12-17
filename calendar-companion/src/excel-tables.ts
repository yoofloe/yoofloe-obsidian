import { read, utils, type CellObject, type WorkSheet } from "xlsx";
import { checkWorkbook } from "./excel-guard";
import { ExcelFailure } from "./excel-failure";
import { literal } from "./eml-text";

export interface ExcelJob { data: ArrayBuffer; ext: "xls" | "xlsx" | "xlsb"; budget: number }
export interface ExcelResult { markdown: string; partial: boolean }
type RecordRow = { index: number; cells: Map<number, string> };
const encoder = new TextEncoder();
const size = (text: string) => encoder.encode(text).byteLength;
const width = (text: string) => [...text].reduce((n, c) => n + (c.charCodeAt(0) > 255 ? 2 : 1), 0);

// Never emit source HTML. Only breaks inserted by us can be active.
function display(value: string, limit: number): string {
  return value.split(/\r\n?|\n/).map(part => literal(part).replace(/\S+/gu, token => {
    if (token.length <= limit / 2) return token;
    const units = token.match(/&#\d+;|./gu) ?? [];
    let used = 0;
    return units.map(unit => {
      const length = unit.charCodeAt(0) > 255 ? 2 : 1;
      const wrap = used + length > limit;
      used = wrap ? length : used + length;
      return (wrap ? "<wbr>" : "") + unit;
    }).join("");
  })).join("<br>");
}

const line = (cells: string[]) => "> | " + cells.join(" | ") + " |\n";
const MAX_BLOCK = 192 * 1024;

// Split only between complete rows of Markdown, repeating coordinates after every split.
function render(rows: RecordRow[], title: string, open: boolean, add: (value: string) => void): void {
  const widths = new Map<number, number>();
  for (const row of rows) for (const [col, val] of row.cells)
    widths.set(col, Math.max(widths.get(col) ?? 6, width(val)));
  const cols = [...widths.keys()].sort((a, b) => a - b);
  const groups: number[][] = [];
  let group: number[] = [], used = 0;
  for (const c of cols) {
    const next = widths.get(c)!;
    if (group.length && (group.length >= 3 || used + next > 30)) {
      groups.push(group); group = []; used = 0;
    }
    group.push(c); used += next;
  }
  if (group.length) groups.push(group);
  const wide = cols.length > 12 && groups.length > 6;
  const caption = "> [!example]" + (open && groups.length <= 6 && rows.length <= 60 ? "+" : "-") +
    " " + literal(title) + " · " + rows.length + (rows.length === 1 ? " row" : " rows") +
    " · " + rows[0].index + "–" + rows.at(-1)!.index + (wide ? " · By column" : "") + "\n";
  let part = "", usedBytes = size(caption) + 1;
  const flush = () => {
    if (part) add(caption + part + "\n");
    part = ""; usedBytes = size(caption) + 1;
  };
  function block(header: string[], body: Iterable<[string, string[]]>) {
    const head = ">\n" + line(header) + line(header.map((_, i) => i || wide ? "---" : "---:"));
    const headSize = size(head);
    let first = true;
    for (const [label, fields] of body) {
      if (!fields.some(Boolean)) continue;
      const text = line([label, ...fields]), bytes = size(text);
      if (usedBytes + (first ? headSize : 0) + bytes > MAX_BLOCK) { flush(); first = true; }
      if (first) { part += head; usedBytes += headSize; first = false; }
      if (usedBytes + bytes > MAX_BLOCK) throw new ExcelFailure("budget");
      part += text;
      usedBytes += bytes;
    }
  }
  if (wide) {
    for (let start = 0; start < rows.length; start += 3) {
      const set = rows.slice(start, start + 3);
      const active = new Set<number>();
      for (const row of set) for (const c of row.cells.keys()) active.add(c);
      block(["Col", ...set.map(r => "Row " + r.index)], [...active].sort((a,b) => a-b).map(c =>
        [utils.encode_col(c), set.map(r => display(r.cells.get(c) ?? "", set.length === 3 ? 8 : 12))]));
    }
  } else for (const set of groups) {
    const limit = set.length === 3 ? 8 : set.length === 2 ? 11 : 18;
    block(["Row", ...set.map(c => utils.encode_col(c))], rows.map(r =>
      [String(r.index), set.map(c => display(r.cells.get(c) ?? "", limit))]));
  }
  flush();
}

function table(sheet: WorkSheet, name: string, open: boolean, available: number, add: (value: string) => void): void {
  const rows = new Map<number, RecordRow>();
  const rowInfo = sheet["!rows"], colInfo = sheet["!cols"];
  let characters = 0;
  for (const key of Object.keys(sheet)) {
    if (!/^[A-Z]{1,3}[1-9]\d{0,6}$/.test(key)) continue;
    const { r, c } = utils.decode_cell(key);
    const cell = sheet[key] as CellObject;
    if (rowInfo?.[r]?.hidden || colInfo?.[c]?.hidden || cell.t === "z" || cell.v == null) continue;
    // Ignore declared blank ranges entirely. Keep every stored display value, including late rows.
    const raw = cell.w ?? String(cell.v);
    if (!raw.trim()) continue;
    characters += raw.length;
    if (characters > available) throw new ExcelFailure("budget");
    const row = rows.get(r) ?? { index: r + 1, cells: new Map<number, string>() };
    row.cells.set(c, raw);
    rows.set(r, row);
  }
  const ordered = [...rows.values()].sort((a, b) => a.index - b.index);
  for (let i = 0; i < ordered.length; i += 128) {
    render(ordered.slice(i, i + 128), name, open && !i && ordered.length <= 128, add);
  }
}

/** Runs in a short-lived worker. A budget failure never publishes the prefix as a complete workbook. */
export function workbookTables(job: ExcelJob): ExcelResult {
  checkWorkbook(job.data, job.ext);
  const book = read(new Uint8Array(job.data), {
    type: "array", nodim: true, dense: false, cellStyles: true, cellText: true,
    cellFormula: false, cellHTML: false, bookVBA: false, bookDeps: false, bookFiles: false, sheetStubs: false,
  });
  const sections: string[] = [];
  let remaining = job.budget;
  for (const [index, name] of book.SheetNames.entries()) {
    if (book.Workbook?.Sheets?.[index]?.Hidden) continue;
    const sheet = book.Sheets[name];
    if (!sheet) throw new ExcelFailure("parse");
    if (sheet["!type"] && sheet["!type"] !== "sheet") continue;
    if (sheet["!fullref"]) throw new ExcelFailure("parse");
    table(sheet, name, !sections.length, remaining, value => {
      remaining -= size(value);
      if (remaining < 0) throw new ExcelFailure("budget");
      sections.push(value);
    });
  }
  return { markdown: sections.join(""), partial: false };
}
