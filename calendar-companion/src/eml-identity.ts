import { inputDigest } from "./question-input";
import { comparableLayout } from "./eml-format";

const marker = /^<!-- yoofloe-email:v1 ([a-f0-9]{64}) (-|[a-f0-9]{64}) -->\r?$/m;
export interface MailStamp { source: string; id: string }

export async function messageKey(messageId?: string): Promise<string> {
  const id = messageId?.trim().replace(/^<|>$/g, "").trim();
  return id ? inputDigest(id) : "-";
}

export function mailStamp(markdown: string): MailStamp | null {
  const match = marker.exec(markdown.split("\n", 2)[1] ?? "");
  return match ? { source: match[1], id: match[2] } : null;
}

export function stampMail(markdown: string, stamp: MailStamp): string {
  const index = markdown.indexOf("\n");
  return markdown.slice(0, index) + "\n<!-- yoofloe-email:v1 " + stamp.source + " " + stamp.id + " -->" + markdown.slice(index);
}

/** For possible matches only. Rendering differences must never be treated as proof of equality. */
export function comparableMail(markdown: string): string {
  return comparableLayout(markdown.split(/^## Excel tables\r?$/m, 1)[0]).replace(marker, "")
    .replace(/!?\[\[[^\]\r\n]*?Email files\/[^\]\r\n]+\]\]/g, "")
    .replace(/^> \[!info\]- In the original email[^\n]*(?:\n> - [^\n]*)*/gm, "")
    .replace(/^## (?:Attachments|Kept in the original email)\r?$\s*[\s\S]*/m, "")
    .normalize("NFC").replace(/\s+/g, " ").trim();
}

/** The absence of a subject, or a subject on its own, is never a match. */
export async function mailTextKey(markdown: string): Promise<string | undefined> {
  const normalized = comparableMail(markdown);
  const marker = " ## Message ";
  const at = normalized.indexOf(marker);
  if (at < 0) return;
  const body = normalized.slice(at + marker.length).trim();
  if (!body || body === "_No text body. See the original email._") return;
  return inputDigest(normalized);
}
