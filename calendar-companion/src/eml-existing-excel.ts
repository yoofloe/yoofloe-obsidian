import { MarkdownView, type App, type TFile } from "obsidian";
import { validTaskPath, type TaskPolicy } from "./agent-policy";
import { mailStamp } from "./eml-identity";
import { binaryDigest } from "./generated-files";
import { inputDigest } from "./question-input";
import { verifyTablePages } from "./excel-pages";
import { literal } from "./eml-text";
import { emailFolderTitle } from "./eml-files";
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
  if (!cache?.headings?.some(h => h.level === 2 && h.heading === "Message")) return false;
  const root = folder(file);
  return !!cache.links?.some(ref => matches(root, ref.link));
}

/** Rebuild only a recognizable legacy export, after making a verified backup.
 * User annotations after the generated footer are outside the replacement. */
function oldPreview(text: string, start: number): number {
  if (start < 0 || !mailStamp(text) || !text.includes("\n## Attachments")) return -1;
  const tail = text.slice(start);
  const end = /^_Partial preview\. See the original workbook for omitted data\._\r?$/m.exec(tail);
  if (!end || !tail.startsWith("## Excel tables") || !tail.includes("\n> [!example]")) return -1;
  const rows = tail.slice(0, end.index).split(/\r?\n/);
  if (!rows.every(line => !line || line === "## Excel tables" ||
      line === "Stored values · Expand a sheet to see the original row numbers and column letters." ||
      line === "Large workbook preview. Only a limited range of values is shown." ||
      /^### [^\r\n]+$|^> \[!example\][+-] |^>$|^> \| .* \|$/.test(line))) return -1;
  return start + end.index + end[0].length;
}

function correspondingBooks(before: string, start: number, end: number, links: Set<string>) {
  const decode = (s: string) => s.replace(/&#(\d{1,3});/g, (_, n: string) => String.fromCharCode(Number(n)));
  const subject = emailFolderTitle(decode(before.split("\n", 1)[0].slice(2).trim()), "");
  const section = before.slice(start, end);
  const titles = Array.from(section.matchAll(/^### ([^\r\n]+)\r?$/gm), m => m[1]);
  if (titles.length !== links.size || new Set(titles).size !== titles.length ||
      before.indexOf("\n## Excel tables", start + 1) !== -1) return false;
  const labels = new Map<string, Set<string>>(), associations = new Map<string,string>();
  const head = before.slice(0, start).replaceAll("\r\n", "\n");
  for (const ref of links) {
    const marker = "\n[[" + ref + "]]";
    const pos = head.indexOf(marker);
    if (pos < 0 || head.indexOf(marker, pos + marker.length) !== -1) return false;
    const label = head.slice(head.lastIndexOf("\n", pos - 1) + 1, pos).trimEnd();
    const leaf = literal(nameOf(ref));
    const dir = ref.split("/").at(-2) ?? "";
    if (dir !== subject && !(dir.startsWith(subject) && /^ \(\d+\)$/.test(dir.slice(subject.length)))) return false;
    const name = decode(label), ext = /\.xls[bxm]?$/i.exec(name)?.[0];
    if (!ext) return false;
    const stem = name.slice(0, -ext.length).replace(/[^a-z0-9-]+/gi, "-").slice(0, 36).replace(/^-+|-+$/g, "");
    if (leaf !== label && leaf.slice(3) !== (stem ? "-" + stem : "") + ext.toLowerCase()) return false;
    const choices = new Set([leaf]);
    if (label) choices.add(label);
    labels.set(ref, choices);
  }
  for (const title of titles) {
    const matches = [...labels].filter(([, values]) => values.has(title));
    if (matches.length !== 1) return false;
    associations.set(title, nameOf(matches[0][0]));
    labels.delete(matches[0][0]);
  }
  return labels.size ? false : associations;
}

// Old notes do not carry a workbook digest. Verify all previously visible coordinates
// against the new output, including values that used to end at the 160-character cutoff.
function matchesPriorValues(prior: string, result: Awaited<ReturnType<typeof excelPreview>>, titles: Map<string,string>) {
  const cells = new Map<string, string>();
  const truncated = (old: string, value: string) => {
    if (!old.endsWith("…")) return false;
    const decode = (s: string) => s.replace(/&#(\d{1,3});/g, (_, n: string) => String.fromCharCode(Number(n)));
    const full = decode(value);
    return full.length > 160 && decode(old.slice(0, -1)) === full.slice(0, 160).replace(/[\ud800-\udbff]$/, "");
  };
  const pages = new Map(result.pages.map(p => [p.path, p.text]));
  let book = "", sheet = "", total = 0;
  function compare(text: string, old: boolean): boolean {
    let columns: string[] = [];
    for (const match of text.matchAll(/[^\n]+/g)) {
      const line = match[0].trimEnd();
      if (line.startsWith("### ")) {
        book = old ? titles.get(line.slice(4)) ?? "" : line.slice(4);
        sheet = "";
      } else if (line.startsWith("- [[")) {
        const page = pages.get(line.slice(4).split("|")[0]);
        if (old || !page || !compare(page, false)) return false;
      } else if (line.startsWith("> [!example]")) {
        sheet = line.replace(/^> \[!example\][+-] /, "").replace(/ · \d+ rows?(?: · .*)?$/, "");
        columns = [];
      } else if (line.startsWith("> | ")) {
        const row = line.slice(4,-2).split(" | ");
        if (row[0] === "Col" || row[0] === "Row") { columns = row; continue; }
        if (/^[-:]+$/.test(row[0])) continue;
        if (!book || !sheet || columns.length !== row.length) return false;
        for (let i = 1; i < row.length; i++) {
          if (!row[i]) continue;
          const coord = columns[0] === "Col" ? row[0] + columns[i].slice(4) : columns[i] + row[0];
          const key = JSON.stringify([book, sheet, coord]);
          const value = row[i].replaceAll("<wbr>", "").replaceAll("<br>", " ");
          if (old) {
            if (cells.has(key)) return false;
            cells.set(key,value);
            total++;
          } else {
            const previous = cells.get(key);
            if (previous !== undefined && (value === previous || truncated(previous, value))) cells.delete(key);
          }
        }
      }
    }
    return true;
  }
  return compare(prior, true) && total > 0 && compare(result.markdown, false) && !cells.size;
}

async function backupPreview(app: App, path: string, text: string, valid: () => boolean) {
  const { configDir, adapter } = app.vault;
  if (!/^\.[^\\/:*?"<>|\p{C}]+$/u.test(configDir) || /[. ]$/.test(configDir)) return false;
  const dir = configDir + "/plugins/yoofloe/email-table-backups";
  const name = dir + "/" + await inputDigest(path + "\n" + text) + ".bak";
  if (!valid()) return false;
  if (!await adapter.exists(dir) && valid()) await adapter.mkdir(dir);
  if (!await adapter.exists(name) && valid()) await adapter.write(name, text);
  return valid() && await adapter.read(name) === text;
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
  const end = oldPreview(before, section);
  const rebuild = end >= 0 && !before.includes("### " + PENDING_TITLE);
  const existing = section >= 0 && !rebuild;
  const failure = marker(before, local(NO_TABLES), start.index);
  const retry = existing || !!failure || rebuild;
  const links = new Set<string>();
  for (const [, ref] of before.slice(start.index, section >= 0 ? section : undefined).matchAll(/^\[\[([^\]\r\n]+)\]\]\r?$/gm)) {
    if (!matches(root, ref) || !validTaskPath(policy, ref, true)) continue;
    if (existing && !marker(before, local(pendingTable(ref)), section)) continue;
    links.add(ref);
    if (links.size > 80) return null;
  }
  // Old pending markers identify only the generated basename. Do not guess on ambiguous links.
  if (!links.size || new Set([...links].map(nameOf)).size !== links.size) return null;
  const titles = rebuild && correspondingBooks(before, section, end, links);
  if (rebuild && !titles) return null;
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
    const selected = rebuild ? books : books.slice(offset, offset + MAX_FILES);
    // Keep unselected files as retry markers without opening any of them.
    const ordered = rebuild ? books : [...selected, ...books.slice(0, offset), ...books.slice(offset + MAX_FILES)];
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
    const space = MAX_NOTE - encoder.encode(rebuild ? before.slice(0, section) + before.slice(end) : before).byteLength - nl.length;
    const result = await excelPreview(inputs, links.size, space, valid, rebuild ? "import" : existing ? "retry" : "append",
      progress, selected.length, path.slice(0, path.lastIndexOf("/") + 1));
    issues.push(...result.issues);
    if (!valid() || issues.some(i => i.code === "changed")) return "stale";
    if (!result.markdown || !result.rendered.length || rebuild && result.partial || issues.some(i => i.code === "cancelled")) return "unavailable";
    if (titles && !matchesPriorValues(before.slice(section, end), result, titles)) return "mismatch";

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
    const updated = rebuild ? before.slice(0, section) + local(result.markdown.trimStart()) + before.slice(end) :
      original + nl + local(result.markdown);
    if (encoder.encode(updated).byteLength > MAX_NOTE) {
      issues.push({ path, code: "budget" });
      return "unavailable";
    }
    if (!valid()) return "stale";
    if (rebuild && !await backupPreview(app, path, before, valid).catch(() => false)) return "backup";
    if (result.pages.length && !await verifyTablePages(vault, result.pages, valid, true).catch(() => false)) return "pages";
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
  return { path, names: [...books.map(b => b.ref), ...(source ? [source.path] : [])], usesEmail: !!source, retry, rebuild, issues, apply };
}
