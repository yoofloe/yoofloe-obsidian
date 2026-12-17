import type { App, TFile } from "obsidian";
import { validTaskPath, type TaskPolicy } from "./agent-policy";
import { generatedEmailAsset } from "./eml-files";
import { excelHint, workbookLimit, type ExcelIssue } from "./excel-failure";
import { failureCode, NO_TABLES, pendingTable } from "./excel-preview";
import { mailStamp } from "./eml-identity";
import { pageLeaf } from "./excel-pages";

export const syncHint = "For Excel originals, check the Email files folder and Sync → Selective sync → Sync all other types on both devices. This also syncs other file types. Review what you share first.";

export function retentionReasons(result: { skipped: number; previewPartial: boolean; omittedLogos: number; canTrash: boolean; excelIssues?: ExcelIssue[] },
  cleanup: boolean): string[] {
  const reasons = [];
  if (result.previewPartial) {
    const first = result.excelIssues?.[0];
    reasons.push(first ? excelHint(first.code) : "Excel preview incomplete");
  }
  if (result.skipped) reasons.push("Some attachments could not be saved");
  if (result.omittedLogos) reasons.push("Signature graphics excluded");
  if (cleanup && !result.canTrash && !reasons.length) reasons.push("Message or file verification incomplete");
  return reasons;
}

/** On demand only. Distinguish files present on disk from links and Markdown previews. */
export async function inspectEmailFiles(app: App, file: TFile, policy: TaskPolicy, live: () => boolean) {
  const vault = app.vault, path = file.path, { size, mtime } = file.stat;
  const current = () => live() && app.vault === vault && file.path === path && file.stat.size === size &&
    file.stat.mtime === mtime && vault.getFileByPath(path) === file;
  if (!current() || !validTaskPath(policy, path) || !size || size > 2 * 1024 * 1024) return null;
  const text = await vault.read(file);
  if (!current() || !text.startsWith("# ") || !/^## Message\r?$/m.test(text)) return null;
  const prefix = path.slice(0, path.lastIndexOf("/") + 1) + "Email files/";
  const pagePrefix = path.slice(0, path.lastIndexOf("/") + 1) + "Excel tables/";
  const pages = new Set<string>();
  const paths = new Set<string>();
  for (const [, ref] of text.matchAll(/\[\[([^\]\r\n|]+)(?:\|[^\]\r\n]*)?\]\]/g)) {
    if (pages.size < 160 && ref.startsWith(pagePrefix) && pageLeaf.test(ref.slice(pagePrefix.length)) &&
        validTaskPath(policy, ref)) pages.add(ref);
    if (!ref.startsWith(prefix) || !validTaskPath(policy, ref, true)) continue;
    const parts = ref.slice(prefix.length).split("/");
    if (paths.size < 80 && parts.length === 2 && generatedEmailAsset.test(parts[1])) paths.add(ref);
  }
  const lines: string[] = [path];
  const books = [...paths].filter(p => /\.xls[xbm]?$/.test(p));
  const pending = /^### Pending Excel table\r?$/m.test(text);
  const unavailable = text.includes(NO_TABLES.trim());
  const partial = pending || text.includes("_Partial preview.") || unavailable;
  const tables = /^## Excel tables\r?$/m.test(text);
  const skipped = /^## Kept in the original email\r?$/m.test(text);
  const logos = /^<!-- yoofloe-omitted-logos:\d+ -->\r?$/m.test(text);
  let missing = 0, unindexed = 0, ready = 0, absent = 0;
  const normalized = text.replaceAll("\r\n", "\n");
  const reports = new Set<string>();
  for (const ref of paths) {
    if (!current()) return null;
    const stat = await vault.adapter.stat(ref).catch(() => null);
    const available = stat?.type === "file" && stat.size > 0;
    const indexed = !!vault.getFileByPath(ref);
    if (!available) missing++;
    else if (!indexed) unindexed++;
    if (books.includes(ref)) {
      const oversized = stat && stat.size > workbookLimit(ref);
      const wanted = !tables || (pending ? normalized.includes(pendingTable(ref).trim()) : partial);
      if (wanted && available && indexed && !oversized) ready++;
      if (wanted && !available && !indexed) absent++;
      const status = !available ? "Missing or unreadable here" : !indexed ? "On disk, not indexed" :
        oversized ? "Over the preview limit" : "On this device";
      const code = failureCode(text, ref);
      if (code) reports.add(excelHint(code));
      if (oversized) reports.add(excelHint("size"));
      lines.push(status + " · " + ref);
    }
  }
  if (!current()) return null;
  lines.splice(1, 0, "Linked files on this device · " + (paths.size - missing) + " of " + paths.size,
    "Excel originals linked · " + books.length + " · Tables in note · " + (tables ? partial ? "Partial" : "Present" : "None"));
  if (pages.size) {
    let present = 0;
    for (const page of pages) {
      if (!current()) return null;
      const state = await vault.adapter.stat(page).catch(() => null);
      if (state?.type === "file" && state.size > 0) present++;
    }
    lines.splice(3, 0, "Table pages on this device · " + present + " of " + pages.size);
    if (present !== pages.size) lines.push("Wait for the Excel tables folder to sync before removing originals.");
  }
  const general = failureCode(text, "");
  if (general) reports.add(excelHint(general));
  if (unavailable && !reports.size) reports.add("The earlier conversion did not record a cause. Retry with the original on this device for a diagnosis.");
  if (reports.size) lines.push(...reports);
  if (missing || books.length) lines.push(syncHint);
  if (unindexed || books.length) lines.push("If a workbook on this device is hidden, check Files and links → Show all file types. This controls local visibility only.");
  if (!books.length && (tables || /\.xls[xbm]?\b/i.test(text))) lines.push("No workbook link in this note. To keep originals, enable attachment saving and convert the source email on the importing device.");
  if (partial || skipped || logos) lines.push(
    [partial ? pending || unavailable ? "Retry missing tables before cleanup." : "Earlier partial tables can be rebuilt with the original workbooks." : "",
      skipped ? "Some attachments were kept in the email. Cleanup blocked." : "",
      logos ? "Excluded signature graphics require separate approval." : ""].filter(Boolean).join(" "));
  const siblingPath = path.slice(0, -3) + ".eml";
  const sibling = absent > 0 && mailStamp(text) && (vault.getFileByPath(siblingPath) ||
    file.parent?.children.some(f => f.path.slice(0, -4) === path.slice(0, -3) && /\.eml$/i.test(f.path)));
  if (!tables || partial) {
    if (sibling) lines.push("An original email is available beside this note. Retry will verify its fingerprint before using any attachment.");
    else if (!ready && books.length) lines.push("Retry on the device with the workbook or the matching original email. A link alone cannot recover a missing workbook.");
  }
  return { lines, canAdd: (!tables || partial) && (ready > 0 || !!sibling), retry: partial };
}
