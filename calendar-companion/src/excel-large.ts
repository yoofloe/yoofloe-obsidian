import { CFB } from "xlsx";
import { ExcelFailure } from "./excel-failure";
import { checkWorkbook, largeWorkbookEntries, type WorkbookEntry } from "./excel-guard";

const MIB = 1024 * 1024;
const SHEET_PREFIX = 1536 * 1024;
const MAX_ROWS = 512;
const encoder = new TextEncoder();
const xml = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const rels = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const unsupported = (): never => { throw new ExcelFailure("unsupported"); };
const invalid = (): never => { throw new ExcelFailure("invalid"); };
const expanded = (): never => { throw new ExcelFailure("expanded"); };

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let i = 0; i < 8; i++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value;
});

/** Do not pass an unbounded inflate operation to the parser. Verify the entire member,
 * but keep only a bounded prefix. Do not fetch anything or extract to disk. */
async function xmlPrefix(bytes: ArrayBuffer, entry: WorkbookEntry, cap: number): Promise<string> {
  const packed = new Uint8Array(bytes, entry.offset, entry.packed);
  const prefix = new Uint8Array(Math.min(cap, entry.plain));
  const table = crcTable;
  let seen = 0, crc = -1;
  const consume = (chunk: Uint8Array) => {
    if (chunk.length > entry.plain - seen) invalid();
    if (seen < prefix.length) prefix.set(chunk.subarray(0, prefix.length - seen), seen);
    for (let i = 0; i < chunk.length; i++) crc = table[(crc ^ chunk[i]) & 255] ^ (crc >>> 8);
    seen += chunk.length;
  };
  if (!entry.deflate) consume(packed);
  else {
    if (typeof ReadableStream === "undefined") throw new ExcelFailure("runtime");
    let decompressor: DecompressionStream;
    try { decompressor = new DecompressionStream("deflate-raw"); }
    catch { throw new ExcelFailure("runtime"); }
    // A small compressed chunk also bounds overshoot on a falsely declared expansion.
    let position = 0;
    const input = new ReadableStream<Uint8Array<ArrayBuffer>>({
      pull(controller) {
        if (position === packed.length) { controller.close(); return; }
        const end = Math.min(position + 4096, packed.length);
        controller.enqueue(packed.subarray(position, end));
        position = end;
      },
    });
    const reader = input.pipeThrough(decompressor).getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        consume(value);
      }
    } catch {
      await reader.cancel().catch(() => undefined);
      invalid();
    } finally { reader.releaseLock(); }
  }
  if (seen !== entry.plain || (~crc >>> 0) !== entry.crc) invalid();
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(prefix, { stream: seen > cap }); }
  catch { return invalid(); }
  if (/<!|\0/.test(text)) unsupported();
  return text;
}

// Only the standard, unprefixed OOXML subset. Refuse ambiguous attributes or aliases.
function attributes(tag: string): Map<string, string> {
  if (tag.length > 16384) unsupported();
  const map = new Map<string, string>();
  const pattern = /\s+([\w:.-]+)\s*=\s*(?:"([^"<>]*)"|'([^'<>]*)')/gy;
  let end = 0;
  for (const match of tag.matchAll(pattern)) {
    if (map.has(match[1])) invalid();
    map.set(match[1], match[2] ?? match[3]);
    end = match.index + match[0].length;
  }
  if (!/^\s*\/?$/.test(tag.slice(end))) unsupported();
  return map;
}

function flag(value: string | undefined, fallback = false): boolean {
  if (value === undefined) return fallback;
  if (value === "1" || value === "true") return true;
  if (value === "0" || value === "false") return false;
  return unsupported();
}

function worksheets(workbook: string, relations: string) {
  const ids = new Map<string, string>();
  const declared = new Set<string>();
  for (const [, tag] of relations.matchAll(/<Relationship\b([^<>]*)>/g)) {
    const attr = attributes(tag);
    const id = attr.get("Id"), target = attr.get("Target") ?? "";
    if (!id || declared.has(id)) return invalid();
    declared.add(id);
    if (!attr.get("Type")?.endsWith("/worksheet")) continue;
    if (attr.get("TargetMode") === "External" || !/^(?:\/xl\/)?worksheets\/[A-Za-z0-9._-]+\.xml$/.test(target)) unsupported();
    ids.set(id, target.startsWith("/") ? target.slice(1) : "xl/" + target);
  }
  const members = /<sheets\s*>([\s\S]*?)<\/sheets>/.exec(workbook)?.[1];
  if (!members) return unsupported();
  const sheets: { name: string; path: string }[] = [];
  const used = new Set<string>(), names = new Set<string>();
  let count = 0, end = 0;
  for (const match of members.matchAll(/<sheet\b([^<>]*)\/>/g)) {
    if (members.slice(end, match.index).trim()) unsupported();
    end = match.index + match[0].length;
    const attrs = attributes(match[1]), state = attrs.get("state") ?? "visible";
    if (++count > 32) throw new ExcelFailure("sheets");
    const name = attrs.get("name"), path = ids.get(attrs.get("r:id") ?? "");
    if (!name || name.length > 512 || name.includes('"') || names.has(name.toLowerCase())) return unsupported();
    names.add(name.toLowerCase());
    // Two aliases, one of which might be hidden, cannot safely share one sheet member.
    if (path && used.has(path.toLowerCase())) invalid();
    if (path) used.add(path.toLowerCase());
    if (state === "hidden" || state === "veryHidden" || count > 16) continue;
    if (state !== "visible" || !path) return unsupported();
    sheets.push({ name, path });
  }
  if (members.slice(end).trim()) unsupported();
  if (!sheets.length) throw new ExcelFailure("empty");
  const props = /<workbookPr\b([^<>]*)>/.exec(workbook);
  const date1904 = !!props && flag(attributes(props[1]).get("date1904"));
  return { sheets, date1904 };
}

function number(value: string | undefined, limit: number): number {
  if (!value || !/^\d{1,8}$/.test(value) || +value > limit) return unsupported();
  return +value;
}

function reducedSheet(text: string, cut: boolean, strings: Map<number, number>): string {
  const start = /<sheetData\s*(\/?)>/.exec(text);
  if (!start) return cut ? expanded() : unsupported();
  const data = start.index + start[0].length;
  const end = start[1] ? data : text.indexOf("</sheetData>", data);
  if (end < 0 && !cut) invalid();
  const header = text.slice(0, start.index);
  if (!/<worksheet\b/.test(header) || /<\w+:(?:cols?|sheetFormatPr)\b/.test(header)) unsupported();
  const format = /<sheetFormatPr\b([^<>]*)>/.exec(header);
  const zeroHeight = !!format && flag(attributes(format[1]).get("zeroHeight"));
  const hidden = new Uint8Array(16385);
  let last = 0;
  for (const [, tag] of header.matchAll(/<col\b([^<>]*)>/g)) {
    const attrs = attributes(tag);
    const left = number(attrs.get("min"), 16384), right = number(attrs.get("max"), 16384);
    if (left <= last || right < left) unsupported();
    if (flag(attrs.get("hidden")) || Number(attrs.get("width")) === 0) hidden.fill(1, left, right + 1);
    last = right;
  }
  const rows: string[] = [];
  const body = text.slice(data, end < 0 ? text.length : end);
  let prior = 0, offset = 0;
  const rowPattern = /\s*<row\b([^<>]*?)(?:\/>|>([\s\S]*?)<\/row>)/gy;
  for (const row of body.matchAll(rowPattern)) {
    offset = row.index + row[0].length;
    const attrs = attributes(row[1]), r = number(attrs.get("r"), 1048576);
    if (r <= prior) invalid();
    prior = r;
    if (r > MAX_ROWS) break;
    if (!row[2] || flag(attrs.get("hidden"), zeroHeight) || Number(attrs.get("ht")) === 0) continue;
    const cells: string[] = [];
    let priorCol = 0, used = 0;
    for (const cell of row[2].matchAll(/\s*<c\b([^<>]*?)(?:\/>|>([\s\S]*?)<\/c>)/gy)) {
      used = cell.index + cell[0].length;
      const attr = attributes(cell[1]);
      const ref = /^([A-Z]{1,3})(\d+)$/.exec(attr.get("r") ?? "");
      if (!ref || Number(ref[2]) !== r) return unsupported();
      let col = 0;
      for (const letter of ref[1]) col = col * 26 + letter.charCodeAt(0) - 64;
      if (col <= priorCol || col > 16384) invalid();
      priorCol = col;
      if (!cell[2] || hidden[col]) continue;
      const type = attr.get("t") ?? "n", style = attr.get("s");
      if (!/^(?:s|n|str|inlineStr|b|e|d)$/.test(type)) unsupported();
      // Keep only cached values or inline strings. Never copy formulas, hyperlinks or macros.
      let value = type === "inlineStr" ? /<is>[\s\S]*?<\/is>/.exec(cell[2])?.[0] : /<v>[^<>]*<\/v>/.exec(cell[2])?.[0];
      if (!value) continue;
      if (type === "s") {
        const index = number(value.slice(3, -4), 16777215);
        if (!strings.has(index)) strings.set(index, strings.size);
        value = "<v>" + strings.get(index) + "</v>";
      }
      const formatId = style === undefined ? "" : ' s="' + number(style, 65535) + '"';
      cells.push('<c r="' + ref[0] + '" t="' + type + '"' + formatId + '>' + value + '</c>');
    }
    if (row[2].slice(used).trim()) unsupported();
    if (cells.length) rows.push('<row r="' + r + '">' + cells.join("") + "</row>");
  }
  if (prior <= MAX_ROWS && body.slice(offset).trim() && end >= 0) unsupported();
  if (!prior && end < 0) expanded();
  return '<worksheet xmlns="' + xml + '"><sheetData>' + rows.join("") + '</sheetData></worksheet>';
}

/** Re-index selected shared strings without falling back to a different cell's label. */
function reducedStrings(text: string, indices: Map<number, number>, cut: boolean): string {
  const header = /<sst\b[^<>]*>/.exec(text);
  if (!header) return invalid();
  const strings: string[] = [];
  let i = 0, found = 0;
  const items = text.slice(header.index + header[0].length);
  for (const match of items.matchAll(/\s*<si>([\s\S]*?)<\/si>/gy)) {
    const index = indices.get(i++);
    if (index === undefined) continue;
    const value = match[1];
    if (!value.trim() || !/<(?:t|r)\b/.test(value)) unsupported();
    strings[index] = "<si>" + value + "</si>";
    if (++found === indices.size) break;
  }
  if (found !== indices.size) return cut ? expanded() : unsupported();
  return '<sst xmlns="' + xml + '">' + strings.join("") + "</sst>";
}

interface ZipWriter {
  utils: { cfb_new(): object; cfb_add(zip: object, path: string, data: Uint8Array): void };
  write(zip: object, options: { fileType: "zip"; type: "array"; compression: false }): Uint8Array;
}

/** Build only a small, isolated, display-only OOXML package for the normal parser.
 * This path is always a partial preview, even when the visible rows happen to fit. */
export async function prepareLargeWorkbook(bytes: ArrayBuffer): Promise<ArrayBuffer> {
  const entries = largeWorkbookEntries(bytes);
  const read = async (path: string, cap: number, prefix = false) => {
    const entry = entries.get(path.toLowerCase());
    if (!entry) return invalid();
    if (entry.plain > cap && !prefix) expanded();
    return { text: await xmlPrefix(bytes, entry, cap), cut: entry.plain > cap };
  };
  const manifest = await read("[Content_Types].xml", 256 * 1024);
  if (!manifest.text.includes("/xl/workbook.xml")) unsupported();
  const book = await read("xl/workbook.xml", 512 * 1024);
  const relations = await read("xl/_rels/workbook.xml.rels", 256 * 1024);
  const { sheets, date1904 } = worksheets(book.text, relations.text);
  const writer = CFB as ZipWriter, zip = writer.utils.cfb_new();
  let total = 0;
  const add = (path: string, text: string) => {
    const data = encoder.encode(text);
    total += data.length;
    if (total > 7 * MIB) expanded();
    writer.utils.cfb_add(zip, path, data);
  };
  const types = ['<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'];
  const type = (path: string, kind: string) => types.push('<Override PartName="/' + path +
    '" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.' + kind + '+xml"/>');
  const workbook = ['<workbook xmlns="' + xml + '" xmlns:r="' + rels + '"><workbookPr date1904="' +
    Number(date1904) + '"/><sheets>'];
  const links = ['<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'];
  type("xl/workbook.xml", "sheet.main");
  const strings = new Map<number, number>();
  for (const [i, sheet] of sheets.entries()) {
    const id = i + 1, target = 'worksheets/sheet' + id + '.xml';
    const input = await read(sheet.path, SHEET_PREFIX, true);
    add("xl/" + target, reducedSheet(input.text, input.cut, strings));
    type("xl/" + target, "worksheet");
    workbook.push('<sheet name="' + sheet.name + '" sheetId="' + id + '" r:id="rId' + id + '"/>');
    links.push('<Relationship Id="rId' + id + '" Type="' + rels + '/worksheet" Target="' + target + '"/>');
  }
  if (strings.size) {
    const part = await read("xl/sharedStrings.xml", 2 * MIB, true);
    add("xl/sharedStrings.xml", reducedStrings(part.text, strings, part.cut));
    type("xl/sharedStrings.xml", "sharedStrings");
  }
  if (entries.has("xl/styles.xml")) {
    add("xl/styles.xml", (await read("xl/styles.xml", 2 * MIB)).text);
    type("xl/styles.xml", "styles");
  }
  add("xl/workbook.xml", workbook.join("") + "</sheets></workbook>");
  add("xl/_rels/workbook.xml.rels", links.join("") + "</Relationships>");
  add("[Content_Types].xml", types.join("") + "</Types>");
  const data = new Uint8Array(writer.write(zip, { fileType: "zip", type: "array", compression: false }));
  checkWorkbook(data.buffer, "xlsx");
  return data.buffer;
}
