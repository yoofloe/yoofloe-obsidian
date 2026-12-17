import { MarkdownView, type App, type TFile } from "obsidian";
import { validTaskPath, type TaskPolicy } from "./agent-policy";
import { mailStamp } from "./eml-identity";
import { binaryDigest } from "./generated-files";
import { ExcelFailure, type ExcelIssue, workbookLimit } from "./excel-failure";
import { excelPreview, failureCode, MAX_FILES, NO_TABLES, pendingTable, PENDING_TITLE, stripFailure, type Workbook } from "./excel-preview";

const folder = (note: TFile) => note.path.slice(0, note.path.lastIndexOf("/") + 1) + "Email files/";
const generated = /^[^/[\]#^%|]+\/0(?:0[1-9]|[1-7]\d|80)(?:-[a-zA-Z0-9-]{1,36})?\.xls[bxm]?$/i;
const matches = (root: string, path: string) => path.startsWith(root) && generated.test(path.slice(root.length));
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const MAX_NOTE = 2 * 1024 * 1024;
const MAX_EML = 25 * 1024 * 1024;
const encoder = new TextEncoder();
const snapshot = (file: TFile) => ({ file, path: file.path, size: file.stat.size, mtime: file.stat.mtime });
type Snapshot = ReturnType<typeof snapshot>;

/** Match complete, unique generated lines, even when an editor trims the trailing newline. */
function marker(text: string, value: string, from: number) {
  const token = value.trim(), index = text.indexOf(token, from);
  if (index < 0 || text[index - 1] !== "\n" || text.indexOf(token, index + token.length) >= 0) return null;
  const rest = text.slice(index + token.length);
  if (rest && !/^\r?\n/.test(rest)) return null;
  return { index, rest: rest.replace(/^\r?\n(?:\r?\n)?/, "") };
}

function withoutReports(rest: string, paths: string[]) {
  // Only consecutive generated diagnostic lines directly following the marker are ours.
  const pending = new Map(paths.map(path => [nameOf(path), path]));
  while (pending.size) {
    const ref = pending.get(/^_Excel · ([\w.-]+) · /.exec(rest)?.[1] ?? "");
    if (!ref) break;
    rest = stripFailure(rest, ref);
    pending.delete(nameOf(ref));
  }
  return rest;
}

/** Menu discovery consults only the index for this note. */
export function hasExcelLinks(app: App, file: TFile): boolean {
  const cache = app.metadataCache.getFileCache(file);
  if (!cache?.headings?.some(h => h.level === 2 && h.heading === "Message") ||
      cache.headings.some(h => h.level === 2 && h.heading === "Excel tables") &&
      !cache.headings.some(h => h.level === 3 && h.heading === PENDING_TITLE)) return false;
  const root = folder(file);
  return !!cache.links?.some(ref => matches(root, ref.link));
}

/** Only an original beside this note can be offered as a fallback. Read its bytes after approval. */
function sibling(app: App, note: TFile, policy: TaskPolicy): Snapshot | null {
  const path = note.path.slice(0, -3) + ".eml";
  if (!validTaskPath(policy, path, true)) return null;
  const source = app.vault.getFileByPath(path) ?? note.parent?.children.find(f =>
    f.path.slice(0, -4) === path.slice(0, -4) && /\.eml$/i.test(f.path));
  const file = source && app.vault.getFileByPath(source.path);
  if (!file || source !== file || file.parent !== note.parent || file.path.slice(0, -4) !== path.slice(0, -4) ||
      !/\.eml$/i.test(file.path) || !file.stat.size || file.stat.size > MAX_EML) return null;
  return snapshot(file);
}

/** Match the exact exported basename and label, never a subject, title or extension alone. */
async function extract(app: App, source: Snapshot, digest: string, requested: string[], before: string, valid: () => boolean) {
  const bytes = await app.vault.readBinary(source.file).catch(() => { throw new ExcelFailure("unreadable"); });
  if (!valid() || bytes.byteLength !== source.size || await binaryDigest(bytes) !== digest || !valid()) throw new ExcelFailure("changed");
  const { emailPackage } = await import("./eml");
  if (!valid()) throw new ExcelFailure("changed");
  const result = await emailPackage(bytes, "Excel", false, false, valid);
  if (!valid()) throw new ExcelFailure("changed");
  const exports = new Map<string, ArrayBuffer>();
  for (const path of requested) {
    const key = "Excel/" + nameOf(path);
    const asset = result.assets.find(item => item.path === key);
    if (!asset || asset.data.byteLength > workbookLimit(path)) continue;
    const link = result.markdown.indexOf("\n[[" + key + "]]");
    if (link < 0) continue;
    const label = result.markdown.slice(result.markdown.lastIndexOf("\n", link - 1) + 1, link).trimEnd();
    const prefix = before.slice(0, before.indexOf("[[" + path + "]]")).trimEnd();
    if (label && prefix.endsWith("\n" + label)) exports.set(path, asset.data);
  }
  return exports;
}

export async function planExistingExcel(app: App, file: TFile, policy: TaskPolicy, live: () => boolean) {
  const vault = app.vault, { path, size, mtime } = snapshot(file), root = folder(file);
  const current = () => live() && app.vault === vault && file.path === path && vault.getFileByPath(path) === file;
  if (!current() || !validTaskPath(policy, path) || !size || size > MAX_NOTE) return null;
  const before = await vault.read(file);
  const stable = () => current() && file.stat.size === size && file.stat.mtime === mtime &&
    !app.workspace.getLeavesOfType("markdown").some(leaf => {
      const view = leaf.view;
      return view instanceof MarkdownView && view.file === file && view.getMode() === "source" && view.editor.getValue() !== before;
    });
  const start = /^## Message\r?$/m.exec(before);
  if (!stable() || !start) return null;
  const nl = before.includes("\r\n") ? "\r\n" : "\n";
  const local = (text: string) => nl === "\n" ? text : text.replace(/\r?\n/g, nl);
  const section = /^## Excel tables\r?$/m.exec(before)?.index ?? -1;
  const existing = section >= 0;
  const failure = marker(before, local(NO_TABLES), start.index);
  const retry = existing || !!failure;
  const links = new Set<string>();
  for (const [, ref] of before.slice(start.index, existing ? section : undefined).matchAll(/^\[\[([^\]\r\n]+)\]\]\r?$/gm)) {
    if (!matches(root, ref) || !validTaskPath(policy, ref, true)) continue;
    if (existing && !marker(before, local(pendingTable(ref)), section)) continue;
    links.add(ref);
    if (links.size > 80) return null;
  }
  // Old pending markers identify only the generated basename. Do not guess on ambiguous links.
  if (!links.size || new Set([...links].map(nameOf)).size !== links.size) return null;
  const books = [...links].map(ref => {
    const target = vault.getFileByPath(ref);
    const entry = target && target.path === ref ? snapshot(target) : null;
    const readable = !!entry && entry.size > 0 && entry.size <= workbookLimit(ref);
    return { ref, entry, readable, deferred: failureCode(before, ref) === "limit" };
  });
  const digest = mailStamp(before)?.source;
  const source = digest && books.some(book => !book.entry) ? sibling(app, file, policy) : null;
  if (!books.some(b => b.readable) && !source) return null;
  const priority = (book: typeof books[number]) => (book.readable ? 0 : !book.entry && source ? 2 : 4) + Number(!book.deferred);
  books.sort((a, b) => priority(a) - priority(b));
  const unchanged = (s: Snapshot) => vault.getFileByPath(s.path) === s.file && s.file.path === s.path &&
    s.file.stat.size === s.size && s.file.stat.mtime === s.mtime;
  const sameFiles = () => (!source || unchanged(source)) &&
    books.every(b => b.entry ? unchanged(b.entry) : !vault.getFileByPath(b.ref));
  const valid = () => stable() && sameFiles();
  const issues: ExcelIssue[] = [];
  const apply = async (progress?: (index: number, total: number) => void, batch = 0) => {
    issues.length = 0;
    const offset = batch * MAX_FILES;
    if (!Number.isSafeInteger(batch) || offset < 0 || offset >= books.length) return "stale";
    const selected = books.slice(offset, offset + MAX_FILES);
    // Keep unselected files as retry markers without opening any of them.
    const ordered = [...selected, ...books.slice(0, offset), ...books.slice(offset + MAX_FILES)];
    if (!valid() || await vault.read(file) !== before || !valid()) return "stale";
    let extracted: Promise<Map<string, ArrayBuffer>> | undefined;
    const inputs: Workbook[] = ordered.map(({ ref, entry }) => ({
      label: nameOf(ref), path: ref, size: entry?.size,
      data: async () => {
        if (!valid()) throw new ExcelFailure("changed");
        if (entry) {
          if (entry.size > workbookLimit(ref)) throw new ExcelFailure("size");
          const data = await vault.readBinary(entry.file).catch(() => { throw new ExcelFailure("unreadable"); });
          if (data.byteLength !== entry.size || !valid()) throw new ExcelFailure("changed");
          return data;
        }
        if (!source || !digest) throw new ExcelFailure("missing");
        extracted ??= extract(app, source, digest, selected.filter(b => !b.entry).map(b => b.ref), before, valid);
        const available = await extracted.catch(error => { throw error instanceof ExcelFailure ? error : new ExcelFailure("extraction"); });
        const data = available.get(ref);
        if (!data) throw new ExcelFailure("extraction");
        available.delete(ref);
        return data;
      },
    }));
    const space = MAX_NOTE - encoder.encode(before).byteLength - nl.length;
    const result = await excelPreview(inputs, links.size, space, valid, existing ? "retry" : "append", progress, selected.length);
    issues.push(...result.issues);
    if (!valid() || issues.some(i => i.code === "changed")) return "stale";
    if (!result.markdown || !result.rendered.length || issues.some(i => i.code === "cancelled")) return "unavailable";

    // Remove only markers generated for this attempt. Preserve all earlier tables and annotations.
    let original = before;
    if (existing) {
      for (const recovered of result.rendered) {
        const found = marker(original, local(pendingTable(recovered)), section);
        if (!found) return "stale";
        original = original.slice(0, found.index) + withoutReports(found.rest, [recovered]);
      }
    } else if (failure) {
      original = before.slice(0, failure.index) + withoutReports(failure.rest, [...links]);
    }
    const updated = original + nl + local(result.markdown);
    if (encoder.encode(updated).byteLength > MAX_NOTE) {
      issues.push({ path, code: "budget" });
      return "unavailable";
    }
    if (!valid()) return "stale";
    let attempted = false;
    try {
      const saved = await vault.process(file, data => {
        if (data !== before || !valid()) throw Error("The note changed.");
        attempted = true;
        return updated;
      });
      if (saved !== updated || !current() || await vault.read(file) !== updated || !current() || !sameFiles()) return "review";
      return result.partial ? "partial" : "ok";
    } catch { return attempted ? "review" : "stale"; }
  };
  return { path, names: [...books.map(b => b.ref), ...(source ? [source.path] : [])], usesEmail: !!source, retry, issues, apply };
}
