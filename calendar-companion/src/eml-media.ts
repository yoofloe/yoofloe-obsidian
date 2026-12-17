import type { Attachment } from "postal-mime";
import { vaultPath } from "./agent-policy";

export interface EmailAsset { path: string; data: ArrayBuffer }
type Media = EmailAsset & { label: string; image: boolean; embedded: boolean };
const types = new Map([
  ["image/png", "png"], ["image/jpeg", "jpg"], ["image/gif", "gif"], ["image/webp", "webp"],
  ["application/pdf", "pdf"], ["text/plain", "txt"], ["text/csv", "csv"], ["application/json", "json"],
  ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", "docx"],
  ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "xlsx"],
  ["application/vnd.ms-excel.sheet.macroenabled.12", "xlsm"],
  ["application/vnd.ms-excel.sheet.binary.macroenabled.12", "xlsb"],
  ["application/vnd.openxmlformats-officedocument.presentationml.presentation", "pptx"],
  ["application/msword", "doc"], ["application/vnd.ms-excel", "xls"], ["application/vnd.ms-powerpoint", "ppt"]
]);
const extensions = new Set(types.values());
const office = new Map([["xlsx", "xl/workbook.xml"], ["xlsm", "xl/workbook.xml"], ["xlsb", "xl/workbook.bin"], ["docx", "word/document.xml"], ["pptx", "ppt/presentation.xml"]]);

export function isExcelPart(part: Attachment): boolean {
  return /^xls[xbm]?$/.test(types.get(part.mimeType) ?? "") || /\.xls[xbm]?$/i.test(part.filename?.trim() ?? "");
}

// Read ZIP directory names only. Do not inflate or execute any document or macro.
function officeContainer(data: Uint8Array, required: string): boolean {
  if (data.length < 52) return false;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (view.getUint32(0, true) !== 0x04034b50) return false;
  const decoder = new TextDecoder();
  for (let i = data.length - 22; i >= Math.max(0, data.length - 65557); i--) {
    if (view.getUint32(i, true) !== 0x06054b50 || i + 22 + view.getUint16(i + 20, true) !== data.length) continue;
    let pos = view.getUint32(i + 16, true), found = false;
    const entries = view.getUint16(i + 10, true);
    for (let j = 0; j < entries; j++) {
      if (pos + 46 > i || view.getUint32(pos, true) !== 0x02014b50 || (view.getUint16(pos + 8, true) & 1)) return false;
      const len = view.getUint16(pos + 28, true);
      if (len === required.length && decoder.decode(data.subarray(pos + 46, pos + 46 + len)) === required) found = true;
      pos += 46 + len + view.getUint16(pos + 30, true) + view.getUint16(pos + 32, true);
    }
    return pos === i && found;
  }
  return false;
}

function validBytes(data: Uint8Array, ext: string): boolean {
  const starts = (...bytes: number[]) => bytes.every((byte, i) => data[i] === byte);
  const ascii = (pos: number, length: number) => String.fromCharCode(...data.subarray(pos, pos + length));
  const required = office.get(ext);
  if (required) return officeContainer(data, required);
  switch (ext) {
    case "png": return starts(137, 80, 78, 71, 13, 10, 26, 10) && ascii(12, 4) === "IHDR" && ascii(data.length - 8, 4) === "IEND";
    case "jpg": return starts(255, 216, 255) && data.at(-2) === 255 && data.at(-1) === 217;
    case "gif": {
      // Some Outlook images pad the trailer with NULs. Preserve all original bytes.
      let end = data.length - 1;
      while (data[end] === 0 && data.length - 1 - end < 16) end--;
      return /^GIF8[79]a$/.test(ascii(0, 6)) && end >= 13 && data[end] === 59;
    }
    case "webp": return ascii(0, 4) === "RIFF" && ascii(8, 8).startsWith("WEBPVP8") &&
      new DataView(data.buffer, data.byteOffset).getUint32(4, true) + 8 === data.length;
    case "pdf": return ascii(0, 5) === "%PDF-" && /%%EOF\s*$/.test(ascii(Math.max(0, data.length - 1024), 1024));
    case "doc": case "xls": case "ppt": return data.length >= 512 && starts(208, 207, 17, 224, 161, 177, 26, 225);
    case "txt": case "csv": case "json": {
      try {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(data);
        return !!text.trim() && !text.includes("\0") && !/^\s*<(?:!doctype|html|script|svg|\?xml)/i.test(text);
      } catch { return false; }
    }
    default: return false;
  }
}

function extract(part: Attachment, dir: string, index: number): Media | null {
  const name = part.filename?.trim() ?? "";
  if (name.startsWith(".") || /[\\/:]|\p{Cc}|\p{Cf}|\ufffd/u.test(name) || name.length > 255) return null;
  const declared = types.get(part.mimeType), suffix = name.split(".").at(-1)?.toLowerCase().replace(/^jpeg$/, "jpg");
  const ext = declared ?? (part.mimeType === "application/octet-stream" ? suffix : undefined);
  if (!ext || !extensions.has(ext) || (name.includes(".") && suffix !== ext)) return null;
  if (typeof part.content === "string" || !part.content.byteLength || part.content.byteLength > 20 * 1024 * 1024) return null;
  const data = ArrayBuffer.isView(part.content) ? new Uint8Array(part.content).buffer : part.content;
  if (!validBytes(new Uint8Array(data), ext)) return null;
  const stem = name.replace(/\.[^.]+$/, "").replace(/[^a-z0-9-]+/gi, "-").slice(0, 36).replace(/^-+|-+$/g, "");
  const short = String(index + 1).padStart(3, "0") + (stem ? "-" + stem : "") + "." + ext;
  const path = dir + "/" + short;
  if (path.length > 500) return null;
  return { path, data, image: ["png", "jpg", "gif", "webp"].includes(ext), label: name || short, embedded: false };
}

const contentId = (value: string) => value.trim().replace(/^<|>$/g, "").trim().toLowerCase();

// PostalMime deliberately salvages malformed messages. Allow viewing those, but do
// not treat successful decoding as proof that the original can safely be trashed.
export function intactTransfer(bytes: ArrayBuffer, extracted: number): boolean {
  const raw = new Uint8Array(bytes), decoder = new TextDecoder();
  const boundaries: string[] = [];
  let readingHeaders = true, headers = "", encoding = "", assets = 0, content = false;
  let digits = 0, padding = 0, softBreak = false, lines = 0;
  const finished = () => content && !softBreak && (encoding !== "base64" || digits > 0 && (digits + padding) % 4 === 0);
  for (let start = 0; start < raw.length;) {
    let end = raw.indexOf(10, start);
    if (end < 0) end = raw.length;
    const row = raw.subarray(start, raw[end - 1] === 13 ? end - 1 : end);
    start = end + 1;
    if (++lines > 600000) return false;
    if (row[0] === 45 && row[1] === 45 && boundaries.length && row.length < 512) {
      const line = decoder.decode(row).trimEnd(), marker = boundaries.at(-1)!;
      if (line === marker || line === marker + "--") {
        if (readingHeaders || !finished()) return false;
        if (line !== marker) boundaries.pop();
        else readingHeaders = true;
        continue;
      }
    }
    if (readingHeaders) {
      if (row.length) {
        if (headers.length + row.length > 512 * 1024) return false;
        headers += decoder.decode(row) + "\n";
        continue;
      }
      const block = headers.replace(/\n[ \t]+/g, " ");
      const type = /^content-type:\s*([^\n;]+)/im.exec(block)?.[1]?.trim().toLowerCase() || "text/plain";
      encoding = /^content-transfer-encoding:[ \t]*([^\n]+)/im.exec(block)?.[1]?.trim().toLowerCase() || "7bit";
      if (!/^(?:7bit|8bit|binary|base64|quoted-printable)$/.test(encoding) ||
          /^(?:multipart\/(?:encrypted|signed)|application\/(?:x-)?(?:pkcs7|pgp)|message\/)/.test(type)) return false;
      content = type.startsWith("multipart/");
      if (content) {
        const boundary = /;\s*boundary\s*=\s*(?:"([^"]+)"|([^;\s]+))/i.exec(block);
        const id = boundary?.[1] || boundary?.[2];
        if (!id || id.length > 200 || boundaries.length >= 32) return false;
        boundaries.push("--" + id);
      } else if (!/^text\/(plain|html)$/.test(type) || /^content-disposition:[ \t]*attachment/im.test(block) ||
                 /;\s*(?:file)?name\*?\s*=/i.test(block)) assets++;
      digits = padding = 0;
      softBreak = readingHeaders = false;
      headers = "";
      continue;
    }
    if (!row.length) continue;
    content = true;
    if (encoding === "base64") {
      for (const byte of row) {
        if (byte === 32 || byte === 9) continue;
        if (byte === 61) { if (++padding > 2) return false; continue; }
        if (padding || !(byte >= 65 && byte <= 90 || byte >= 97 && byte <= 122 ||
            byte >= 48 && byte <= 57 || byte === 43 || byte === 47)) return false;
        digits++;
      }
    } else if (encoding === "quoted-printable") {
      const line = decoder.decode(row);
      if (/=(?![a-f0-9]{2}|$)/i.test(line)) return false;
      softBreak = line.endsWith("=");
    }
  }
  return !readingHeaders && !boundaries.length && assets === extracted && finished();
}

export class EmailMedia {
  readonly saved: Media[] = [];
  readonly missing: string[] = [];
  private readonly byId = new Map<string, number>();
  private references = 0;
  incomplete = false;

  constructor(parts: Attachment[], dir: string) {
    vaultPath(dir, true);
    // A valid vault folder can still be ambiguous in an Obsidian wikilink.
    // Keep the text readable, with no broken embeds and no cleanup of missing assets.
    const linkable = !/[[\]#^%|\x60$\p{C}]/u.test(dir);
    let bytes = 0;
    for (const [i, part] of parts.entries()) {
      const file = linkable && i < 80 ? extract(part, dir, i) : null;
      if (!file || (bytes += file.data.byteLength) > 24 * 1024 * 1024) {
        this.missing.push((part.filename || part.mimeType || "Attachment").slice(0, 256));
        continue;
      }
      const cid = contentId(part.contentId || "");
      if (file.image && cid) {
        const duplicate = this.byId.has(cid);
        if (duplicate) this.incomplete = true;
        this.byId.set(cid, duplicate ? -1 : this.saved.length);
      }
      this.saved.push(file);
    }
  }

  // Reserve two private characters only in HTML text. Raw input cannot create an embed.
  imageToken(src: string): string {
    if (!/^cid:/i.test(src)) {
      if (/^data:/i.test(src)) this.incomplete = true;
      return "";
    }
    let id = src.slice(4);
    try { id = decodeURIComponent(id); } catch { this.incomplete = true; return ""; }
    const index = this.byId.get(contentId(id));
    if (index === undefined || index < 0 || ++this.references > 256) { this.incomplete = true; return ""; }
    return "\ue000" + index + "\ue001";
  }
  embed(body: string): string {
    return body.replace(/\ue000(\d+)\ue001/g, (_, id: string) => {
      const file = this.saved[Number(id)];
      file.embedded = true;
      return "![[" + file.path + "]]";
    });
  }
  append(lines: string[], literal: (s: string) => string): void {
    const gallery = this.saved.filter(file => !file.embedded);
    if (gallery.length) lines.push("", "## Attachments", "");
    for (const file of gallery) {
      const preview = file.image || file.path.endsWith(".pdf");
      lines.push(literal(file.label) + "  ", (preview ? "!" : "") + "[[" + file.path + "]]", "");
    }
    if (this.missing.length) {
      lines.push("", "## Kept in the original email", "");
      for (const name of this.missing) lines.push("- " + literal(name));
    }
  }
}
