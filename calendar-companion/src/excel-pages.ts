import type { TFile, Vault } from "obsidian";
import { inputDigest } from "./question-input";
import { vaultPath } from "./agent-policy";
import { literal } from "./eml-text";

export type TablePage = { path: string; text: string };
export const pageLeaf = /^\d{3}(?:-[a-zA-Z0-9-]{1,36})?-\d{3}-[a-f0-9]{32}\.md$/;
const encoder = new TextEncoder();
const PAGE_BYTES = 256 * 1024;
const MAX_PAGES = 160;

export async function paginateTables(root: string, file: string, label: string, markdown: string) {
  if (/[[\]#^%|\x60$\p{C}]/u.test(root)) return null;
  const stem = file.split("/").at(-1)?.replace(/\.xls[bxm]?$/i, "") ?? "";
  if (!/^\d{3}(?:-[a-zA-Z0-9-]{1,36})?$/.test(stem)) return null;
  const chunks: string[] = [];
  let block = "", bytes = 0;
  for (const section of markdown.split(/(?=^> \[!example\])/m)) {
    if (!section.trim()) continue;
    const length = encoder.encode(section).byteLength;
    if (length > PAGE_BYTES) return null;
    if (bytes + length > PAGE_BYTES) { chunks.push(block); block = ""; bytes = 0; }
    block += section;
    bytes += length;
  }
  if (!chunks.length && !block) return null;
  if (block) chunks.push(block);
  if (chunks.length > MAX_PAGES) return null;
  const pages: TablePage[] = [], links: string[] = [];
  for (const [i, body] of chunks.entries()) {
    const title = "Part " + (i + 1) + " of " + chunks.length;
    const text = "# " + literal(label) + " · " + title + "\n\n" + body;
    const path = vaultPath(root + "Excel tables/" + stem + "-" + String(i + 1).padStart(3, "0") + "-" +
      (await inputDigest(text)).slice(0, 32) + ".md");
    pages.push({ path, text });
    links.push("- [[" + path + "|" + title + "]]");
  }
  return { pages, index: "All visible values · " + pages.length + " linked pages\n\n" + links.join("\n") + "\n\n" };
}

/** Never replace user files. Existing pages are reusable only on exact readback. */
export async function verifyTablePages(vault: Vault, pages: TablePage[], current: () => boolean, create: boolean,
  keep?: (page: { file: TFile; path: string; mtime: number; size: number }) => void) {
  const saved: { file: TFile; path: string; mtime: number; size: number }[] = [];
  const stable = () => current() && saved.every(s => s.file.path === s.path &&
    vault.getFileByPath(s.path) === s.file && s.file.stat.size === s.size && s.file.stat.mtime === s.mtime);
  for (const { path, text } of pages) {
    if (!current()) return false;
    const dir = path.slice(0, path.lastIndexOf("/"));
    if (!pageLeaf.test(path.slice(dir.length + 1)) || dir.split("/").at(-1) !== "Excel tables") return false;
    let file = vault.getFileByPath(path);
    if (!file && create) {
      if (!vault.getFolderByPath(dir)) await vault.createFolder(dir);
      if (!current() || !vault.getFolderByPath(dir) || await vault.adapter.exists(path, false) || !current()) return false;
      file = await vault.create(path, text);
    }
    if (!file || file.stat.size !== encoder.encode(text).byteLength || !current()) return false;
    saved.push({ file, path, size: file.stat.size, mtime: file.stat.mtime });
    if (await vault.read(file) !== text) return false;
  }
  if (!stable()) return false;
  for (const item of saved) keep?.(item);
  return true;
}
