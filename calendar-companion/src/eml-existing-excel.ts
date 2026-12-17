import { MarkdownView, type App, type TFile } from "obsidian";
import { validTaskPath, type TaskPolicy } from "./agent-policy";
import { excelPreview, NO_TABLES, pendingTable, PENDING_TITLE } from "./excel-preview";

const folder = (note: TFile) => note.path.slice(0, note.path.lastIndexOf("/") + 1) + "Email files/";
const generated = /^[^/]+\/\d{3}(?:-[a-zA-Z0-9-]+)?\.xls[bxm]?$/i;
const matches = (root: string, path: string) => path.startsWith(root) && generated.test(path.slice(root.length));

/** Menu discovery consults only the index for this note. */
export function hasExcelLinks(app: App, file: TFile): boolean {
  const cache = app.metadataCache.getFileCache(file);
  if (!cache?.headings?.some(h => h.level === 2 && h.heading === "Message") ||
      cache.headings.some(h => h.level === 2 && h.heading === "Excel tables") &&
      !cache.headings.some(h => h.level === 3 && h.heading === PENDING_TITLE)) return false;
  const root = folder(file);
  return !!cache.links?.some(ref => matches(root, ref.link));
}

export async function planExistingExcel(app: App, file: TFile, policy: TaskPolicy, live: () => boolean) {
  const vault = app.vault, path = file.path, root = folder(file);
  const current = () => live() && app.vault === vault && file.path === path && vault.getFileByPath(path) === file;
  if (!current() || !validTaskPath(policy, path) || file.stat.size > 2 * 1024 * 1024) return null;
  const before = await vault.read(file);
  const stable = () => current() && !app.workspace.getLeavesOfType("markdown").some(leaf => {
    const view = leaf.view;
    return view instanceof MarkdownView && view.file === file && view.getMode() === "source" && view.editor.getValue() !== before;
  });
  if (!stable() || !/^## Message\r?$/m.test(before)) return null;
  const retry = /^## Excel tables\r?$/m.test(before);
  const links = [...new Set(Array.from(before.matchAll(/^\[\[([^\]\r\n]+)\]\]\r?$/gm), m => m[1])
    .filter(p => matches(root, p) && validTaskPath(policy, p, true) && (!retry || before.includes(pendingTable(p)))))];
  if (!links.length) return null;
  const snapshots = links.slice(0, 4).map(p => {
    const target = vault.getFileByPath(p);
    if (!target || target.path !== p || !target.stat.size || target.stat.size > 8 * 1024 * 1024) return null;
    const { mtime, size } = target.stat;
    return { file: target, path: p, mtime, size };
  });
  if (!retry && snapshots.some(s => s === null)) return null;
  const books = snapshots.filter(s => s !== null);
  if (!books.length) return null;
  const valid = () => stable() && books.every(b => vault.getFileByPath(b.path) === b.file && b.file.path === b.path &&
    b.file.stat.size === b.size && b.file.stat.mtime === b.mtime);
  const apply = async () => {
    if (!valid() || await vault.read(file) !== before) return "stale";
    const inputs = [];
    for (const book of books) {
      if (!valid()) return "stale";
      const data = await vault.readBinary(book.file);
      if (data.byteLength !== book.size || !valid()) return "stale";
      inputs.push({ label: book.file.name, path: book.path, data });
    }
    const space = 2 * 1024 * 1024 - new TextEncoder().encode(before).byteLength - 2;
    const result = await excelPreview(inputs, links.length, space, valid, retry ? "retry" : "append");
    if (!valid()) return "stale";
    if (!result.markdown) return "unavailable";
    let original = before.endsWith(NO_TABLES) ? before.slice(0, -NO_TABLES.length) : before;
    if (retry) for (const recovered of result.rendered ?? []) original = original.replace(pendingTable(recovered), "");
    const updated = original + "\n" + result.markdown;
    const saved = await vault.process(file, data => {
      if (data !== before || !valid()) throw Error("The note changed.");
      return updated;
    });
    if (saved !== updated || !current() || await vault.read(file) !== updated) return "review";
    return result.partial ? "partial" : "ok";
  };
  return { path, names: books.map(b => b.path), apply };
}
