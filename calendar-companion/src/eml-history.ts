import { TFile, type App, type TFolder } from "obsidian";
import { validTaskPath, type TaskPolicy } from "./agent-policy";
import { mailTextKey, mailStamp, messageKey } from "./eml-identity";
import { binaryDigest } from "./generated-files";

type HistoryGroup = { kind: "exact" | "review"; reason: string; paths: string[] };
export type MailHistory = { groups: HistoryGroup[]; checked: number; skipped: number };
type Evidence = { source?: string; id?: string; text?: string };
type Entry = Evidence & { file: TFile; path: string; raw: boolean; size: number; mtime: number };

const MAX_NOTE = 2 * 1024 * 1024;
const MAX_EML = 25 * 1024 * 1024;

function collectGroups(entries: Entry[]): HistoryGroup[] {
  const groups: HistoryGroup[] = [], reported = new Set<string>();
  const index = (key: keyof Evidence) => {
    const buckets = new Map<string, Entry[]>();
    for (const entry of entries) {
      const value = entry[key];
      if (!value || value === "-") continue;
      const list = buckets.get(value);
      if (list) list.push(entry);
      else buckets.set(value, [entry]);
    }
    return buckets.values();
  };
  const report = (rows: Entry[], kind: HistoryGroup["kind"], reason: string) => {
    if (rows.length < 2) return;
    const paths = rows.map(row => row.path).sort();
    const key = paths.join("\n");
    if (reported.has(key)) return;
    reported.add(key);
    groups.push({ kind, reason, paths });
  };

  // Only original bytes can establish an exact match. Note markers are editable.
  for (const rows of index("source")) {
    if (rows.length > 1) report(rows.filter(r => r.raw), "exact", "Identical email files (SHA-256).");
  }
  for (const [key, reason] of [
    ["source", "Matching recorded source. Review the saved notes."],
    ["id", "Matching Message-ID. Compare the messages and attachments."],
    ["text", "Matching message text and details. Check the original attachments."],
  ] as const) {
    for (const rows of index(key)) {
      if (rows.length < 2) continue;
      // A saved .eml and its sibling .md normally represent one import.
      const originals = new Set(rows.filter(r => r.raw).map(r => r.path.slice(0, -4)));
      report(rows.filter(r => r.raw || !originals.has(r.path.slice(0, -3))), "review", reason);
    }
  }
  return groups;
}

/** One requested folder only. Retain digests, never full messages, between serial reads. */
export async function scanMailHistory(app: App, folder: TFolder, live: () => boolean): Promise<MailHistory> {
  const vault = app.vault, parent = folder.path, root = folder.isRoot();
  const current = () => live() && app.vault === vault && folder.path === parent &&
    (root ? vault.getRoot() : vault.getFolderByPath(parent)) === folder;
  const policy: TaskPolicy = { configDir: vault.configDir, sourcePath: null, folder: "", readScope: "current",
    writeScope: "current", mode: "ask", excluded: [] };
  const report: MailHistory = { groups: [], checked: 0, skipped: 0 };
  if (!current() || !root && !validTaskPath(policy, parent, true)) return report;

  const entries: Entry[] = [];
  const parsed = new Map<string, Evidence>();
  const stable = (item: Entry) => item.file.parent === folder && item.file.path === item.path &&
    vault.getFileByPath(item.path) === item.file && item.file.stat.size === item.size && item.file.stat.mtime === item.mtime;
  let visited = 0;
  for (const file of [...folder.children]) {
    if (++visited % 20 === 0) await new Promise<void>(resolve => window.setTimeout(resolve, 0));
    if (!current()) return report;
    if (!(file instanceof TFile) || file.parent !== folder || !/\.(?:eml|md)$/i.test(file.path)) continue;
    const raw = /\.eml$/i.test(file.path), path = file.path, { size, mtime } = file.stat;
    const item: Entry = { file, path, raw, size, mtime };
    try {
      if (!validTaskPath(policy, path, raw) || !stable(item)) { report.skipped++; continue; }
      if (!raw) {
        const cache = app.metadataCache.getFileCache(file);
        if (!cache) { report.skipped++; continue; }
        if (!cache.headings?.some(h => h.level === 2 && h.heading === "Message")) continue;
      }
      if (!size || size > (raw ? MAX_EML : MAX_NOTE)) { report.skipped++; continue; }

      if (raw) {
        const bytes = await vault.readBinary(file);
        if (!current()) return report;
        if (bytes.byteLength !== size || !stable(item)) { report.skipped++; continue; }
        const source = await binaryDigest(bytes);
        let keys = parsed.get(source);
        if (!keys) {
          const { emailPackage } = await import("./eml");
          if (!current()) return report;
          const mail = await emailPackage(bytes, undefined, false);
          keys = { source, id: await messageKey(mail.messageId), text: await mailTextKey(mail.markdown) };
          parsed.set(source, keys);
        }
        Object.assign(item, keys);
      } else {
        const text = await vault.read(file);
        if (!current()) return report;
        if (text.length > MAX_NOTE || !stable(item)) { report.skipped++; continue; }
        if (!/^# [^\r\n]+/.test(text) || !/^## Message\r?$/m.test(text)) continue;
        const stamp = mailStamp(text);
        if (!stamp && !/^# [^\r\n]+\r?\n<!-- yoofloe-layout:v1 -->\r?\n/.test(text) &&
            !/^# [^\r\n]+(?:\r?\n){3}## Message\r?$/m.test(text) && !/^\*\*(?:From|Date|To|Cc)\*\* · /m.test(text) &&
            !/^> \[!info\]- In the original email |^## Attachments\r?$/m.test(text)) continue;
        if (stamp) Object.assign(item, stamp);
        item.text = await mailTextKey(text);
      }
      entries.push(item);
    } catch { report.skipped++; }
  }
  if (!current()) return report;
  const valid = entries.filter(stable);
  report.skipped += entries.length - valid.length;
  report.checked = valid.length;
  report.groups = collectGroups(valid);
  return report;
}
