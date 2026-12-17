import { ExcelFailure } from "./excel-failure";

const MIB = 1024 * 1024;
const invalid = (): never => { throw new ExcelFailure("invalid", "Unsupported or incomplete Excel container."); };
const unsupported = (): never => { throw new ExcelFailure("unsupported"); };

export type WorkbookEntry = { offset: number; packed: number; plain: number; deflate: boolean; crc: number };

/** Bound the input and declared expansion before parsing. No decompression or file extraction here. */
export function checkWorkbook(bytes: ArrayBuffer, ext: "xlsx" | "xlsb" | "xls"): void {
  const size = bytes.byteLength;
  if (size > 8 * MIB) throw new ExcelFailure("size", "Workbook exceeds the preview size limit.");
  if (ext === "xls") {
    if (size > 4 * MIB) throw new ExcelFailure("size", "Legacy workbook exceeds the preview size limit.");
    const view = new DataView(bytes);
    const u16 = (p: number) => view.getUint16(p, true);
    const u32 = (p: number) => view.getUint32(p, true);
    if (size < 1024 || u32(0) !== 0xe011cfd0 || u32(4) !== 0xe11ab1a1 || u16(28) !== 0xfffe ||
        u16(32) !== 6 || (u16(26) === 3 ? u16(30) !== 9 : u16(26) !== 4 || u16(30) !== 12)) invalid();
    const sector = 2 ** u16(30), count = size / sector - 1;
    if (size % sector || u32(44) > count || u32(48) >= count || u32(64) > count || u32(72) > count) invalid();
    return;
  }
  directoryEntries(bytes, ext, false);
}

/** Only the bounded streaming reader may process these larger entries. */
export function largeWorkbookEntries(bytes: ArrayBuffer): Map<string, WorkbookEntry> {
  if (bytes.byteLength > 20 * MIB) throw new ExcelFailure("size");
  return directoryEntries(bytes, "xlsx", true);
}

function directoryEntries(bytes: ArrayBuffer, ext: "xlsx" | "xlsb", large: boolean): Map<string, WorkbookEntry> {
  const size = bytes.byteLength, view = new DataView(bytes);
  const u16 = (p: number) => view.getUint16(p, true);
  const u32 = (p: number) => view.getUint32(p, true);
  if (size >= 8 && u32(0) === 0xe011cfd0 && u32(4) === 0xe11ab1a1)
    throw new ExcelFailure("protected");
  let end = size - 22;
  const min = Math.max(0, end - 65535);
  while (end >= min && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== size)) end--;
  if (end < min || u32(end + 4) !== 0 || u16(end + 8) !== u16(end + 10)) invalid();
  const count = u16(end + 10), directory = u32(end + 16);
  if (!count || directory + u32(end + 12) !== end) invalid();
  if (count > 512) unsupported();

  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const nameAt = (offset: number, length: number) => {
    try { return decoder.decode(new Uint8Array(bytes, offset, length)); }
    catch { return invalid(); }
  };
  const checkExtra = (p: number, length: number) => {
    const stop = p + length;
    while (p < stop) {
      // ZIP64 and AES metadata are outside the supported subset.
      if (p + 4 > stop) invalid();
      if (u16(p) === 1) unsupported();
      if (u16(p) === 0x9901) throw new ExcelFailure("protected");
      p += 4 + u16(p + 2);
    }
    if (p !== stop) invalid();
  };

  let pos = directory, expanded = 0, sheets = 0;
  const paths = new Map<string, WorkbookEntry>(), spans: { start: number; stop: number }[] = [];
  const suffix = ext === "xlsx" ? "xml" : "bin";
  for (let i = 0; i < count; i++) {
    if (pos + 46 > end || u32(pos) !== 0x02014b50) invalid();
    const flags = u16(pos + 8), method = u16(pos + 10), crc = u32(pos + 16);
    const packed = u32(pos + 20), plain = u32(pos + 24), start = u32(pos + 42);
    const length = u16(pos + 28), extra = u16(pos + 30);
    const next = pos + 46 + length + extra + u16(pos + 32);
    if (flags & 0x0041) throw new ExcelFailure("protected");
    if (flags & ~0x080e || method !== 0 && method !== 8 || u16(pos + 6) >= 45) unsupported();
    if (!length || length > 1024 || next > end || u16(pos + 34) || method === 0 && packed !== plain ||
        packed > size || !packed && plain || (u16(pos + 40) & 0xf000) === 0xa000) invalid();
    expanded += plain;
    if (plain > (large ? 48 : 8) * MIB || expanded > (large ? 96 : 32) * MIB)
      throw new ExcelFailure("expanded", "Workbook exceeds the expanded size limit.");

    const name = nameAt(pos + 46, length);
    const path = name.normalize("NFC").toLowerCase().replace(/\/$/, "");
    if (/[\\:\p{C}]|%(?:2f|5c|2e)/u.test(path) || path.split("/").some(part => !part || part === "." || part === "..") ||
        paths.has(path) || (name.endsWith("/") && plain)) invalid();
    if (/^xl\/(?:work|chart|dialog|macro)sheets\/[^/]+\.(?:xml|bin)$/.test(path) && ++sheets > 32)
      throw new ExcelFailure("sheets", "Workbook exceeds the sheet limit.");
    checkExtra(pos + 46 + length, extra);

    if (start + 30 > directory || u32(start) !== 0x04034b50 || u16(start + 4) !== u16(pos + 6) ||
        u16(start + 6) !== flags || u16(start + 8) !== method || u16(start + 26) !== length) invalid();
    const localExtra = u16(start + 28);
    let stop = start + 30 + length + localExtra + packed;
    if (stop > directory || nameAt(start + 30, length) !== name) invalid();
    paths.set(path, { offset: stop - packed, packed, plain, deflate: method === 8, crc });
    checkExtra(start + 30 + length, localExtra);
    const descriptor = (flags & 8) !== 0;
    for (const [offset, expected] of [[14, crc], [18, packed], [22, plain]]) {
      const actual = u32(start + offset);
      if (actual !== expected && !(descriptor && actual === 0)) invalid();
    }
    if (descriptor) {
      if (stop + 12 > directory) invalid();
      if (u32(stop) === 0x08074b50) stop += 4;
      if (stop + 12 > directory || u32(stop) !== crc || u32(stop + 4) !== packed || u32(stop + 8) !== plain) invalid();
      stop += 12;
    }
    spans.push({ start, stop });
    pos = next;
  }
  if (pos !== end || !sheets || !paths.has("xl/workbook." + suffix) || !paths.has("[content_types].xml")) invalid();
  // Local records may be listed out of order. Every byte must belong to exactly one record.
  let cursor = 0;
  for (const span of spans.sort((a, b) => a.start - b.start)) {
    if (span.start !== cursor) invalid();
    cursor = span.stop;
  }
  if (cursor !== directory) invalid();
  return paths;
}
