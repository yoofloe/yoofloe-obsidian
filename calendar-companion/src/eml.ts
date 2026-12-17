import { clean, literal } from "./eml-text";
import PostalMime, { type Address } from "postal-mime";
import { Parser } from "htmlparser2";
import { EmailMedia, intactTransfer, isExcelPart, type EmailAsset } from "./eml-media";
import { formatExisting, type MailFormat } from "./eml-format";
import type { ExcelIssue } from "./excel-failure";
import type { TablePage } from "./excel-pages";
import { NO_TABLES } from "./excel-preview";

const MAX_BODY = 4 * 1024 * 1024;
const MAX_NOTE = 2 * 1024 * 1024;
const blocks = new Set(["p", "div", "br", "li", "ul", "ol", "blockquote", "pre", "section", "article", "hr", "h1", "h2", "h3", "h4", "h5", "h6"]);
const ignored = new Set(["head", "style", "script", "iframe", "object", "svg", "template", "noscript", "title", "form", "canvas"]);

type Row = { cells: string[]; headings: number };
type Part = string | Row[] | { pre: string };
const MAX_LINES = 50000;

function plainParts(text: string): Part[] {
  const parts: Part[] = [];
  for (const match of text.matchAll(/[^\r\n]*(?:\r\n?|\n|$)/g)) {
    if (parts.length >= MAX_LINES || match[0].length > 128 * 1024) throw Error("Too much text");
    const line = match[0].replace(/[\r\n]+$/, "");
    parts.push(/\t| {2}/.test(line) ? { pre: line } : line);
  }
  return parts;
}

// A MIME reader can return a partial message when a copy stops halfway through a part.
// Check the outer closing delimiter without decoding the entire attachment payload again.
function completeMultipart(bytes: ArrayBuffer, contentType: string): boolean {
  if (!/^multipart\//i.test(contentType.trim())) return true;
  const match = /(?:^|;)\s*boundary\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;\s]+))/i.exec(contentType);
  const boundary = (match?.[1] ?? match?.[2])?.replace(/\\(.)/g, "$1");
  if (!boundary || boundary.length > 200) return false;
  const marker = new TextEncoder().encode("--" + boundary + "--"), data = new Uint8Array(bytes);
  for (let i = data.length - marker.length; i > 0; i--) {
    if (data[i] !== 45 || data[i - 1] !== 10 && data[i - 1] !== 13) continue;
    if (!marker.every((v, j) => data[i + j] === v)) continue;
    let end = i + marker.length;
    while (data[end] === 32 || data[end] === 9) end++;
    if (end === data.length || data[end] === 10 || data[end] === 13) return true;
  }
  return false;
}

/** Tokenize HTML without a DOM, fetching neither links nor tracking pixels. Flatten layout tables. */
function htmlParts(html: string, media?: EmailMedia, readable = false): Part[] {
  const parts: Part[] = [];
  let hidden = 0, depth = 0, cellCount = 0, tableDepth = 0, line = "", cell = "", heading = false;
  let rows: Row[] = [], row: Row | null = null, inCell = false, pre = false;
  const space = () => {
    if (parts.length && parts.at(-1) !== "") parts.push("");
  };
  const flush = () => {
    if (inCell) {
      if (!readable) cell += " ";
      else if (cell && !cell.endsWith("\n")) cell += "\n";
      return;
    }
    if (line.length > 128 * 1024) throw Error("Paragraph too long");
    if (pre) parts.push({ pre: line });
    else if (line.trim()) parts.push(clean(line));
    line = "";
    if (parts.length > MAX_LINES) throw Error("Too many paragraphs");
  };
  const parser = new Parser({
    onopentag(name, attrs) {
      if (++depth > 160) throw Error("Too many nested elements");
      if (hidden || ignored.has(name) || "hidden" in attrs || /(?:display\s*:\s*none|visibility\s*:\s*hidden|mso-hide\s*:\s*all)/i.test(attrs.style ?? "")) {
        hidden++; return;
      }
      if (media && name === "img") {
        const token = media.imageToken((attrs.src ?? "").trim(), attrs.alt);
        if (inCell) cell += token;
        else line += token;
      } else if (name === "pre" && !inCell) { flush(); pre = true; }
      else if (name === "tr" && tableDepth > 1 && inCell) cell += readable ? "\n" : " / ";
      else if (name === "table") {
        flush();
        if (++tableDepth === 1) rows = [];
      } else if (tableDepth === 1 && name === "tr") {
        row = { cells: [], headings: 0 };
      } else if (tableDepth === 1 && row && (name === "td" || name === "th")) {
        if (++cellCount > 50000) throw Error("Too many cells");
        inCell = true; cell = ""; heading = name === "th";
      } else if (inCell && (name === "b" || name === "strong")) heading = true;
      else if (blocks.has(name) || name === "td" || name === "th") {
        if (readable && !inCell && !pre && name === "br" && !line.trim()) space();
        flush();
      }
    },
    ontext(text) {
      if (hidden) return;
      if (media) text = text.replace(/[\ue000\ue001]/g, "");
      if (inCell) cell += readable ? text.replace(/[\r\n]/g, " ") : text;
      else line += text;
    },
    onclosetag(name) {
      depth--;
      if (hidden) { hidden--; return; }
      if (name === "pre" && pre) { flush(); pre = false; }
      else if (name === "table" && tableDepth) {
        if (--tableDepth === 0 && rows.length) {
          flush();
          parts.push(rows); rows = []; row = null;
        }
      } else if (tableDepth === 1 && row && (name === "td" || name === "th")) {
        row.cells.push(readable ? cell.split("\n").map(clean).filter(Boolean).join("\n") : clean(cell));
        if (heading) row.headings++;
        inCell = false;
      } else if (tableDepth === 1 && name === "tr" && row) {
        if (row.cells.length) rows.push(row);
        row = null;
      } else if (blocks.has(name) || name === "td" || name === "th") {
        flush();
        if (readable && !inCell && !pre && (name === "p" || name === "hr" || name === "blockquote")) space();
      }
    }
  });
  parser.end(html);
  flush();
  return parts;
}

function render(parts: Part[]): string {
  const output: string[] = [];
  let size = 0, tables = 0, replies = 0;
  function put(text: string) {
    size += text.length + 1;
    if (size > MAX_NOTE) throw Error("Note too large");
    output.push(text);
  }
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (typeof part === "string") {
      if (!part.trim()) { if (output.at(-1)) put(""); continue; }
      if (/^(from|od|보낸 사람)\s*:/i.test(part) && parts.slice(i + 1, i + 5).some(p =>
        typeof p === "string" && /^(sent|date|to|wysłano|do|보낸 날짜|받는 사람)\s*:/i.test(p))) {
        put("\n## Earlier message " + ++replies + "\n");
      }
      put(literal(part) + "  ");
      continue;
    }
    if (!Array.isArray(part)) {
      // Preserve aligned text without allowing a source line to start a Markdown code block.
      for (const line of part.pre.split(/\r\n?|\n/)) {
        const words = line.replace(/\t/g, "    ").split(/( {2,}|^ )/);
        put(words.map(word => /^ +$/.test(word) ? "\u00a0".repeat(word.length) : literal(word)).join("") + "  ");
      }
      continue;
    }
    const cols = part.reduce((width, r) => Math.max(width, r.cells.length), 0);
    // Layout tables with prose or unequal rows must not be padded into a huge sparse grid.
    if (cols === 1 || cols > 100 || part.some(r => r.cells.length !== cols || r.cells.some(v => v.length > 400))) {
      for (const r of part) for (const value of r.cells) {
        if (value) for (const line of value.split("\n")) put(literal(line) + "  ");
      }
      continue;
    }
    const header = part.length > 1 && part[0].headings === cols;
    put("\n### Table " + ++tables + "\n");
    const width = cols <= 4 ? cols : 3;
    for (let start = 0; start < cols; start += width) {
      const end = Math.min(start + width, cols);
      const wide = cols > width;
      if (wide) put("**Columns " + (start + 1) + "–" + end + " of " + cols + "**\n");
      const cellText = (value: string) => value.split("\n").map(literal).join("<br>");
      const labels = part[0].cells.slice(start, end).map((v, n) => header && v ? cellText(v) : "Col " + (start + n + 1));
      put("| " + (wide ? "Row | " : "") + labels.join(" | ") + " |");
      put("|" + " --- |".repeat(labels.length + Number(wide)));
      for (let j = Number(header); j < part.length; j++) {
        const cells = part[j].cells.slice(start, end).map(cellText);
        put("| " + (wide ? (j + 1 - Number(header)) + " | " : "") + cells.join(" | ") + " |");
      }
      put("");
    }
  }
  return output.join("\n").trim();
}

function address(item: Address): string {
  if (item.group) return item.name + " (" + item.group.map(address).join(", ") + ")";
  return item.name && item.address ? item.name + " <" + item.address + ">" : item.address || item.name;
}

interface EmailPackage {
  markdown: string;
  unformatted: string;
  messageId?: string;
  directory: string;
  previewPartial: boolean;
  excelIssues: ExcelIssue[];
  pages: TablePage[];
  assets: EmailAsset[];
  skipped: number;
  canTrash: boolean;
  verifiedContent: boolean;
  omittedLogos: number;
}

export async function emailMarkdown(bytes: ArrayBuffer): Promise<string> {
  return (await convert(bytes)).markdown;
}

type AssetDirectory = string | ((subject: string) => Promise<string>);
export function emailPackage(bytes: ArrayBuffer, assetDir: AssetDirectory | undefined, assessCleanup = true,
  excel = false, current: () => boolean = () => true, format?: MailFormat, pageRoot?: string): Promise<EmailPackage> {
  return convert(bytes, assetDir, assessCleanup, excel, current, format, pageRoot);
}

async function convert(bytes: ArrayBuffer, assetDir?: AssetDirectory, assessCleanup = false,
  excel = false, current: () => boolean = () => true, format?: MailFormat, pageRoot?: string): Promise<EmailPackage> {
  if (bytes.byteLength > 25 * 1024 * 1024) throw Error("Message too large");
  const mail = await PostalMime.parse(bytes, { forceRfc822Attachments: true, maxPartCount: 512, maxNestingDepth: 32, maxHeadersSize: 512 * 1024 });
  if (!completeMultipart(bytes, mail.headers.find(h => h.key === "content-type")?.value ?? "")) throw Error("Incomplete multipart message");
  if (!mail.headers.some(h => /^(from|sender|to|subject|date|message-id)$/i.test(h.key))) throw Error("Missing message headers");
  const lines = ["# " + (literal(mail.subject ?? "") || "Email"), ""];
  const field = (label: string, value?: string) => { if (value) lines.push("**" + label + "** · " + literal(value) + "  "); };
  const sender = mail.from ?? mail.sender;
  field("From", sender && address(sender));
  field("Date", mail.headers.find(h => h.key === "date")?.value ?? mail.date);
  field("To", mail.to?.map(address).join(", "));
  field("Cc", mail.cc?.map(address).join(", "));
  // Resolve the folder from the decoded subject in this same MIME pass, only for mail with files.
  const directory = typeof assetDir === "function" ? mail.attachments.length ? await assetDir(mail.subject ?? "") : "" : assetDir ?? "";
  const media = assetDir === undefined ? undefined : new EmailMedia(mail.attachments, directory || "Email files");
  const files = mail.attachments.filter(a => a.disposition !== "inline" && !a.related);
  const inline = mail.attachments.length - files.length;
  if (!media && (files.length || inline)) {
    lines.push("", "> [!info]- In the original email · " + files.length + " attachments · " + inline + " inline files");
    for (const f of files) lines.push("> - " + literal(f.filename || f.mimeType || "Attachment"));
  }
  let body = "", textPresent = false;
  if (mail.html && mail.html.length <= MAX_BODY) {
    try {
      const parts = htmlParts(mail.html, media, format?.readable);
      body = render(parts);
      const hasText = (part: string) => !!part.replace(/\ue000\d+\ue001/g, "").trim();
      textPresent = parts.some(p => typeof p === "string" ? hasText(p) :
        Array.isArray(p) ? p.some(row => row.cells.some(hasText)) : hasText(p.pre));
      if (media) body = media.embed(body);
    } catch { body = ""; }
  }
  if (!textPresent && mail.html && media) media.incomplete = true;
  if ((!body || media && !textPresent) && mail.text?.trim() && mail.text.length <= MAX_BODY) {
    // Some HTML alternatives contain only a logo. Keep the actual plain text as well.
    const plain = render(plainParts(mail.text));
    body = body ? plain + "\n\n" + body : plain;
    textPresent = !!mail.text.trim();
  }
  if (!body && (mail.html?.trim() || mail.text?.trim())) throw Error("No readable body");
  const intactMedia = media && !media.incomplete && !media.missing.length;
  if (media && format?.hideLogos) body = media.applyLogoFilter(body);
  lines.push("", "## Message", "", body || "_No text body. See the original email._", "");
  const omittedLogos = media?.omittedLogos ?? 0;
  if (omittedLogos) lines.push("<!-- yoofloe-omitted-logos:" + omittedLogos + " -->", "");
  media?.append(lines, literal);
  const unformatted = lines.join("\n");
  let markdown = unformatted;
  if (format?.readable) markdown = formatExisting(markdown, format);
  const remaining = MAX_NOTE - new TextEncoder().encode(markdown).byteLength;
  if (remaining < 0) throw Error("Note too large");
  let previewPartial = false;
  let excelIssues: ExcelIssue[] = [];
  let pages: TablePage[] = [];
  const books = excel ? mail.attachments.filter(isExcelPart) : [];
  if (books.length) {
    try {
      const { excelPreview } = await import("./excel-preview");
      // Text-only imports use the same validated bytes, without creating files or emitting their paths.
      const inputs = media ?? new EmailMedia(books, "Excel");
      // Leave space for the source stamp that the importer appends after rendering.
      const preview = await excelPreview(inputs.saved, books.length, remaining - 180, current, "import", undefined, undefined, pageRoot);
      previewPartial = preview.partial || preview.rendered.length !== books.length || !preview.markdown;
      pages = preview.pages;
      excelIssues = preview.issues;
      markdown += preview.markdown || NO_TABLES;
    } catch {
      previewPartial = true;
      markdown += NO_TABLES;
      excelIssues = [{ path: "", code: "parse" }];
    }
    // Never persist an unmarked failure as an apparently complete export.
    if (new TextEncoder().encode(markdown).byteLength > MAX_NOTE) throw Error("Note too large");
  }
  // Count original parts before any byte-identical assets are shared. An intentional
  // logo omission cannot excuse any pre-existing MIME or CID failure.
  const verifiedContent = assessCleanup && !!intactMedia && !!media && textPresent &&
    media.saved.length + omittedLogos === mail.attachments.length &&
    ![mail.text, mail.html, markdown].some(s => s && (s.length > MAX_BODY || s.includes("\ufffd") ||
      s.includes("\0") || s.includes("-----BEGIN PGP MESSAGE-----"))) && intactTransfer(bytes, mail.attachments.length);
  const canTrash = verifiedContent && !omittedLogos && !previewPartial;
  return { markdown, unformatted, verifiedContent, pages, messageId: mail.messageId, directory, previewPartial, assets: media?.saved.map(({ path, data }) => ({ path, data })) ?? [],
    skipped: media?.missing.length ?? 0, canTrash, omittedLogos, excelIssues };
}
