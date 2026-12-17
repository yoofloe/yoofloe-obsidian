/** Formatting runs on escaped exports only. Mail text stays inert in every presentation. */
export type MailFormat = { readable: boolean; signatures: boolean; replies: boolean; lists: boolean; hideLogos: boolean };
export function defaultFormat(): MailFormat {
  return { readable: true, signatures: true, replies: true, lists: true, hideLogos: false };
}

const layout = "<!-- yoofloe-layout:v1 -->";
const stamp = /^<!-- yoofloe-email:v1 [a-f0-9]{64} (?:-|[a-f0-9]{64}) -->$/;
const field = /^\*\*(From|Date|To|Cc)\*\* · (.+)$/;
const replyHeading = /^## Earlier message \d+$/;
const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const greeting = /^(?:dear\s+.{1,76}|hello(?:\s+.{1,76})?|hi(?:\s+.{1,76})?|dzień dobry|szanowni państwo|안녕하세요)[,.!]?$/iu;
const signOff = /^(?:(?:kind |best |warm )?regards|yours sincerely|sincerely|best wishes|pozdrawiam(?: serdecznie)?|z poważaniem|감사합니다|&#45;-)[,.!]?$/iu;
const contact = /^(?:e-?mail|mobile|phone|tel(?:ephone)?|fax|kom|telefon|연락처|전화|이메일)\.?\s*[:·]|&#64;[\w.-]+\.[a-z]{2,}\b/i;
const footerRisk = /^(?:[>#|*-]|please\b|could you\b|can you\b|kindly\b|proszę\b)|\?|\b(?:units?|pcs)\b|\[\[(?![^\]]*Email files\/)/i;
const digits = /(\d{5,20})([ \u00a0]{0,8}[-–—][ \u00a0]{0,8}\d{1,10}[ \u00a0]{1,8}(?:units?|pcs\.?|szt\.?|개))/giu;

function compactDate(value: string): string {
  // Format only unambiguous numeric offsets. Preserve the full original alongside this label.
  const parts = /^(?:[a-z]{3}, )?(\d\d?) ([a-z]{3}) (\d{4}) (\d\d:\d\d)(?::\d\d)? ([+-]\d\d)(\d\d)$/i.exec(value);
  if (!parts) return value;
  const month = monthNames.findIndex(name => name.toLowerCase() === parts[2].toLowerCase()) + 1;
  if (!month) return value;
  const zone = parts[5] === "+00" && parts[6] === "00" ? "UTC" : parts[5] + ":" + parts[6];
  return parts[3] + "-" + String(month).padStart(2, "0") + "-" + parts[1].padStart(2, "0") + " " + parts[4] + " " + zone;
}

function displayName(value: string): string {
  return value.split(" &#60;", 1)[0].split("/", 1)[0].trim() || value;
}

function fold(label: string, lines: string[], kind = "info"): string[] {
  return ["> [!" + kind + "]- " + label, ...lines.map(line => line ? "> " + line : ">")];
}

function addresses(line: string): string[] {
  // Outlook address names can themselves contain commas. Split after a closed address only.
  if (line.length > 16384) return [line];
  return line.replace(/&#62;, (?![-+]|\d+[.)]\s)/g, "&#62;,  \n").split("\n");
}

function header(lines: string[]): { lines: string[]; sender: string } {
  const visible: string[] = [], details: string[] = [];
  let sender = "", date = "";
  for (const line of lines) {
    const match = field.exec(line);
    if (!match) { visible.push(line); continue; }
    const value = match[2].trim();
    if (match[1] === "From" || match[1] === "Date") {
      details.push(line);
      if (match[1] === "From") sender = displayName(value);
      else date = compactDate(value);
    } else if (match[1] === "To") {
      visible.push(...addresses(line));
    } else {
      const cc = addresses(line);
      visible.push("", ...fold("Cc" + (cc.length > 1 ? " · " + cc.length : ""), cc));
    }
  }
  const title = [sender, date].filter(Boolean).join(" · ");
  if (title) {
    const label = sender ? "From" : "Date";
    visible.unshift("", ...(title.length <= 180 ? fold(label + " · " + title, details) : details), "");
  }
  return { lines: visible.filter((line, i) => line || i === 0 || visible[i - 1]), sender };
}

/** Split a whole row of repeated IDs and quantities, never fragments of a sentence or a number. */
function listItems(line: string): string[] | null {
  if (line.length > 1024 || !/^\d/.test(line)) return null;
  let end = 0;
  const items: string[] = [];
  for (const match of line.matchAll(digits)) {
    if (items.length && match.index === end || line.slice(end, match.index).trim()) return null;
    items.push("- **" + match[1] + "**" + match[2]);
    end = match.index + match[0].length;
  }
  return items.length > 1 && !line.slice(end).trim() ? items : null;
}

function signatureStart(rows: string[], sender: string): number {
  let hasContact = false;
  for (let i = rows.length - 1; i > 0 && i >= rows.length - 44; i--) {
    const text = rows[i].trim();
    if (!text) continue;
    if (text.length > 220 || footerRisk.test(text)) break;
    if (hasContact && (signOff.test(text) || sender.length >= 3 && sender === text)) {
      if (!rows.slice(0, i).some(line => line.trim())) return -1;
      let j = i - 1;
      while (j > 0 && !rows[j].trim()) j--;
      return j > 0 && signOff.test(rows[j].trim()) ? j : i;
    }
    if (contact.test(text)) hasContact = true;
  }
  return -1;
}

function readableBody(rows: string[], sender: string, options: MailFormat): string[] {
  const out: string[] = [];
  const space = () => { if (out.at(-1)) out.push(""); };
  const emit = (row: string) => {
    if (!row.trim()) { space(); return; }
    const items = options.lists && listItems(row);
    if (items) { space(); out.push(...items); space(); return; }
    out.push(row);
    if (row.length < 88 && greeting.test(row.trim())) space();
  };
  const body: string[] = [];
  let reply = "";
  const finish = () => {
    if (reply) {
      // The old exporter detects From + To as well. A route description is not necessarily a reply.
      const fields = body.slice(0, 12).map(row => row.trim()).filter(Boolean);
      const from = /^(?:from|od|보낸 사람)\s*:\s*(.+)$/i.exec(fields[0] ?? "");
      const date = fields.slice(1, 6).find(row => /^(?:sent|date|wysłano|보낸 날짜)\s*:/i.test(row));
      const subject = fields.slice(1, 6).some(row => /^(?:subject|temat|제목)\s*:/i.test(row));
      space();
      // From / To / Date also describe a shipment. Require a mail address or an explicit sent header.
      const sent = date && /^(?:sent|wysłano|보낸 날짜)\s*:/i.test(date);
      const recipient = fields.slice(1, 6).some(row => /^(?:to|do|받는 사람)\s*:/i.test(row));
      const quoted = from && (from[1].includes("&#64;") && (date || subject) || sent && (subject || recipient));
      if (options.replies && from && quoted) {
        const name = displayName(from[1]);
        const label = [reply.slice(3), name.length <= 78 ? name : "", date && date.length <= 96 ?
          compactDate(date.slice(date.indexOf(":") + 1).trim()) : ""].filter(Boolean).join(" · ");
        const folded = fold(label, body, "quote");
        for (const row of folded) out.push(row);
        space();
        return;
      }
      if (quoted) out.push(reply, "");
      for (const row of body) emit(row);
      return;
    }
    const start = options.signatures ? signatureStart(body, sender) : -1;
    const main = start < 0 ? body : body.slice(0, start);
    for (const row of main) emit(row);
    if (start >= 0) {
      space();
      out.push(...fold("Signature" + (sender && sender.length <= 78 ? " · " + sender : ""), body.slice(start), "note"));
    }
  };
  for (const row of rows) {
    if (replyHeading.test(row)) { finish(); body.length = 0; reply = row; }
    else body.push(row);
  }
  finish();
  if (out.at(-1) === "") out.pop();
  return out;
}

/** Preserve title, optional source fingerprint and the original attachment / workbook suffix. */
export function formatExisting(text: string, options: MailFormat): string {
  if (!options.readable || !text.startsWith("# ") || text.includes(layout)) return text;
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const boundary = /^(?:## (?:Attachments|Kept in the original email|Excel tables)|<!-- yoofloe-omitted-logos:\d+ -->)\r?$/m.exec(text)?.index ?? text.length;
  const lines = text.slice(0, boundary).split(newline);
  const titleLines = stamp.test(lines[1] ?? "") ? 2 : 1;
  const message = lines.indexOf("## Message");
  if (message <= titleLines || lines.length > 100000) return text;
  const metadata = lines.slice(titleLines, message);
  if (metadata.some(line => line && !field.test(line) && !/^> (?:\[!info\]- In the original email · |- )/.test(line))) return text;
  const formatted = header(metadata);
  const body = readableBody(lines.slice(message + 1), formatted.sender, options);
  const result = lines.slice(0, titleLines).concat(layout, formatted.lines, "## Message", "", body);
  return result.join(newline) + (boundary < text.length ? newline + newline + text.slice(boundary) : text.endsWith(newline) ? newline : "");
}

/** For possible duplicates only. Never authorize a skip from this comparison. */
export function comparableLayout(text: string): string {
  text = text.replace(/^<!-- yoofloe-omitted-logos:\d+ -->\r?$/m, "");
  if (!text.includes(layout)) return text;
  const lines = text.split(/\r?\n/), out: string[] = [];
  let inFold = false;
  for (let line of lines) {
    if (line === layout) continue;
    if (/^> \[!(?:info|quote|note)\]- (?:(?:From|Date) · |Cc(?: · |$)|Signature(?: · |$)|Earlier message \d+)/.test(line)) {
      const reply = /^> \[!quote\]- (Earlier message \d+)/.exec(line);
      if (reply) out.push("## " + reply[1]);
      inFold = true;
      continue;
    }
    if (inFold && line.startsWith(">")) line = line.slice(2);
    else inFold = false;
    out.push(line.replace(/^- \*\*(\d{5,20})\*\*/, "$1").replaceAll("<br>", " "));
  }
  return out.join("\n");
}
