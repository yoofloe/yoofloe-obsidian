import { TFile, type App, type TFolder } from "obsidian";
import { inputDigest } from "./question-input";
import { currentFolder, exportKey, inspectExport, policyFor, snapshot, unchanged, type ExportProof } from "./eml-cleanup-proof";
import { validTaskPath } from "./agent-policy";

const HOME = "Yoofloe/Email checks";
const DAY = 24 * 60 * 60 * 1000;
const KEY = "yoofloe-email-verifier-v1";
const prefix = "# Yoofloe email copy check\n\n";
const receiptPath = (code: string) => HOME + "/Check-" + code.slice(0, 6) + ".md";
const token = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");
function localId(app: App) {
  const saved: unknown = app.loadLocalStorage(KEY);
  if (typeof saved === "string" && /^[a-f0-9]{32}$/.test(saved)) return saved;
  if (saved != null) throw Error("Device identity unavailable");
  const id = token();
  app.saveLocalStorage(KEY, id);
  if (app.loadLocalStorage(KEY) !== id) throw Error("Device identity unavailable");
  return id;
}

/** Only an explicit user action can publish a digest snapshot. No automatic peer writes or polling. */
export async function publishCopyCheck(app: App, folder: TFolder, live: () => boolean, progress: (n: number) => void) {
  const { vault } = app, base = folder.path, policy = policyFor(app);
  const current = () => live() && app.vault === vault && currentFolder(app, folder, base);
  if (!current() || !validTaskPath(policy, HOME, true)) throw Error("Invalid folder");
  const salt = token(), id = localId(app);
  const entries: string[] = [];
  const snapshots: ExportProof[] = [];
  const stable = () => current() && snapshots.every(p => unchanged(app, p.note) && p.assets.every(a => unchanged(app, a)));
  let checked = 0, skipped = 0;
  for (const note of [...folder.children]) {
    if (!current()) throw Error("Stopped");
    if (!(note instanceof TFile) || note.parent !== folder || note.extension !== "md" || !validTaskPath(policy, note.path)) continue;
    if (!app.metadataCache.getFileCache(note)?.headings?.some(h => h.level === 2 && h.heading === "Message")) continue;
    if (entries.length >= 1000) { skipped++; continue; }
    if (++checked % 8 === 0) { progress(checked); await new Promise<void>(r => window.setTimeout(r, 0)); }
    const proof = await inspectExport(app, note, current).catch(() => null);
    if (!proof || typeof proof === "string") { skipped++; continue; }
    entries.push(await inputDigest(salt + await exportKey(proof)));
    snapshots.push(proof);
  }
  if (!entries.length) return { count: 0, skipped, code: "", path: "" };
  // Metadata alone cannot exclude a same-size edit with an unchanged timestamp.
  for (const proof of snapshots) {
    if (!current()) throw Error("Stopped");
    const fresh = await inspectExport(app, proof.note.file, current);
    if (typeof fresh === "string" || await exportKey(fresh) !== await exportKey(proof)) throw Error("Export changed");
  }
  if (!stable()) throw Error("Export changed");
  const author = await inputDigest(salt + id);
  const text = prefix + JSON.stringify({ version: 1, time: Date.now(), salt, author, entries: entries.sort() }) + "\n";
  const code = (await inputDigest(text)).slice(0, 12);
  const path = receiptPath(code);
  if (!current() || !validTaskPath(policy, path)) throw Error("Stopped");
  for (const dir of ["Yoofloe", HOME]) {
    if (!current()) throw Error("Stopped");
    if (!vault.getFolderByPath(dir)) await vault.createFolder(dir);
  }
  if (!current() || vault.getAbstractFileByPath(path) || await vault.adapter.exists(path, false) || !stable()) throw Error("Check unavailable");
  const file = await vault.create(path, text);
  if (!current() || await vault.read(file) !== text || vault.getFileByPath(path) !== file || !stable()) throw Error("Check changed");
  return { count: entries.length, skipped, path, code: code.toUpperCase().match(/.{4}/g)!.join("-") };
}

/** A recent snapshot from another installation is evidence of matching files, never deletion authority. */
export async function readCopyCheck(app: App, input: string, live: () => boolean) {
  const { vault } = app, code = input.replace(/[\s-]/g, "").toLowerCase();
  if (!live() || !/^[a-f0-9]{12}$/.test(code)) throw Error("Invalid code");
  const path = receiptPath(code);
  if (!validTaskPath(policyFor(app), path)) throw Error("Invalid settings");
  const file = vault.getFileByPath(path);
  if (!file || file.path !== path || file.stat.size > 80000) throw Error("Check unavailable");
  const meta = snapshot(file);
  const raw = await vault.read(file);
  if (!live() || !raw.startsWith(prefix) || raw.length > 80000 || !(await inputDigest(raw)).startsWith(code))
    throw Error("Check mismatch");
  const data: unknown = JSON.parse(raw.slice(prefix.length));
  if (!data || typeof data !== "object" || !("version" in data) || data.version !== 1 ||
      !("time" in data) || typeof data.time !== "number" || !Number.isSafeInteger(data.time) ||
      !("salt" in data) || typeof data.salt !== "string" || !/^[a-f0-9]{32}$/.test(data.salt) ||
      !("author" in data) || typeof data.author !== "string" || !/^[a-f0-9]{64}$/.test(data.author) ||
      !("entries" in data) || !Array.isArray(data.entries) || !data.entries.length || data.entries.length > 1000 ||
      !data.entries.every(e => typeof e === "string" && /^[a-f0-9]{64}$/.test(e))) throw Error("Invalid copy check");
  const { time, salt } = data, id = localId(app);
  if (await inputDigest(salt + id) === data.author) throw Error("Same device");
  const entries = new Set<string>(data.entries);
  const valid = () => live() && app.vault === vault && Date.now() >= time && Date.now() - time < DAY &&
    unchanged(app, meta) && app.loadLocalStorage(KEY) === id;
  if (!valid()) throw Error("Copy check expired");
  return { valid, matches: async (key: string) => entries.has(await inputDigest(salt + key)) && valid(),
    recheck: async () => valid() && await vault.read(file) === raw && valid() };
}
