import { MarkdownView, TFile, type App, type TFolder } from "obsidian";
import { validTaskPath, type TaskPolicy } from "./agent-policy";
import { generatedEmailAsset } from "./eml-files";
import { pageLeaf } from "./excel-pages";
import { binaryDigest } from "./generated-files";
import { defaultFormat, formatExisting } from "./eml-format";
import { mailStamp, messageKey, stampMail } from "./eml-identity";
import { inputDigest } from "./question-input";

const MIB = 1024 * 1024;
type Copy = { file: TFile; path: string; hash: string; mtime: number; size: number };
export type ExportProof = { note: Copy; sourceHash: string; assets: Copy[]; partial: boolean; omittedLogos: number };
export type MailProof = ExportProof & { source: Copy };
type Reading = { file: TFile; path: string; mtime: number; size: number };
export function snapshot(file: TFile): Reading {
  return { file, path: file.path, size: file.stat.size, mtime: file.stat.mtime };
}
export function unchanged(app: App, item: Reading): boolean {
  return item.file.path === item.path && app.vault.getFileByPath(item.path) === item.file &&
    item.file.stat.mtime === item.mtime && item.file.stat.size === item.size;
}
export function policyFor(app: App): TaskPolicy {
  return { configDir: app.vault.configDir, sourcePath: null, folder: "", readScope: "current",
    writeScope: "current", mode: "ask", excluded: [] };
}
export function currentFolder(app: App, folder: TFolder, path: string) {
  return folder.path === path && (folder.isRoot() ? app.vault.getRoot() === folder :
    validTaskPath(policyFor(app), path, true) && app.vault.getFolderByPath(path) === folder);
}

function saved(app: App, file: TFile, text: string) {
  return !app.workspace.getLeavesOfType("markdown").some(leaf => {
    const view = leaf.view;
    return view instanceof MarkdownView && view.file === file && view.getMode() === "source" && view.editor.getValue() !== text;
  });
}
const refs = (text: string) => Array.from(text.matchAll(/\[\[([^\]\r\n|]+)(?:\|[^\]\r\n]*)?\]\]/g), m => m[1]);

// Compare logical exports, including the exact attachment targets and any Markdown continuation pages.
export async function exportKey(proof: ExportProof) {
  return inputDigest(JSON.stringify([proof.sourceHash, proof.note.path, proof.note.hash,
    proof.assets.map(a => [a.path, a.hash]).sort((a,b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)]));
}

type Expected = { text: string; originals: Map<string, ArrayBuffer> };
function mapOriginals(text: string, generated: string, assets: { path: string; data: ArrayBuffer }[]) {
  const links = refs(text);
  let i = 0;
  const byLink = new Map(assets.map(a => [a.path, a.data]));
  const found = new Set<string>(), originals = new Map<string, ArrayBuffer>();
  let valid = true;
  const redirected = generated.replace(/\[\[([^\]\r\n]+)\]\]/g, (_, key: string) => {
    const target = links[i++], data = byLink.get(key);
    if (!target || !data || key.slice(key.lastIndexOf(".")) !== target.slice(target.lastIndexOf("."))) {
      valid = false; return "";
    }
    const previous = originals.get(target);
    if (previous && previous !== data && !equal(previous, data)) valid = false;
    found.add(key);
    originals.set(target, data);
    return "[[" + target + "]]";
  });
  return valid && found.size === byLink.size && i === links.length && redirected.trimEnd() === text.trimEnd() ?
    originals : null;
}

function equal(a: ArrayBuffer, b: ArrayBuffer): boolean {
  if (a.byteLength !== b.byteLength) return false;
  const left = new Uint8Array(a), right = new Uint8Array(b);
  for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) return false;
  return true;
}

/** Recreate the non-spreadsheet part from the exact source. No workbook parsing or vault writes. */
async function expectedBody(bytes: ArrayBuffer, text: string, sourceHash: string, logos: number, live: () => boolean): Promise<Expected | null> {
  const { emailPackage } = await import("./eml");
  const readable = text.split("\n", 3)[2] === "<!-- yoofloe-layout:v1 -->";
  const options = { ...defaultFormat(), hideLogos: !!logos, readable };
  for (const useLayout of readable ? [true, false] : [false]) {
    if (!live()) return null;
    const mail = await emailPackage(bytes, "Export", true, false, live, { ...options, readable: useLayout });
    if (!mail.verifiedContent || mail.omittedLogos !== logos) return null;
    const stamp = { source: sourceHash, id: await messageKey(mail.messageId) };
    // A manually reformatted legacy note may have been produced from the older HTML layout.
    const expected = text.split(/^## Excel tables$/m, 1)[0];
    const opt = { ...options, signatures: text.includes("> [!note]- Signature"),
      replies: text.includes("> [!quote]- Earlier message"), lists: /^- \*\*\d{5,20}\*\*/m.test(text) };
    const generated = stampMail(formatExisting(mail.unformatted, opt), stamp);
    const originals = mapOriginals(expected, generated, mail.assets);
    if (originals) return { text: expected, originals };
  }
  return null;
}

export async function inspectExport(app: App, note: TFile, live: () => boolean, source?: TFile): Promise<ExportProof | string> {
  const vault = app.vault, policy = policyFor(app), meta = snapshot(note);
  const current = () => live() && app.vault === vault && unchanged(app, meta);
  if (!current() || !validTaskPath(policy, meta.path) || !meta.size || meta.size > 2 * MIB) return "Note unavailable or too large.";
  const raw = await vault.read(note);
  const text = raw.replaceAll("\r\n", "\n");
  const stamp = mailStamp(text);
  if (!stamp || !text.startsWith("# ") || !/^## Message$/m.test(text)) return "No verified source fingerprint.";
  if (!current() || !saved(app, note, raw)) return "Save the note and scan again.";
  if (/^## Kept in the original email$/m.test(text)) return "An attachment was not exported.";
  if (/^### Pending Excel table$|^_No preview available for spreadsheet attachments\./m.test(text))
    return "Retry missing Excel tables first.";
  const partial = /^_Partial preview\.|^> \[!example\].* · Partial$/m.test(text);
  const omittedLogos = Number(/^<!-- yoofloe-omitted-logos:(\d+) -->$/m.exec(text)?.[1] ?? 0);
  const root = meta.path.slice(0, meta.path.lastIndexOf("/") + 1);
  const base = root + "Email files/", pageBase = root + "Excel tables/";
  const [message, tables] = text.split(/^## Excel tables$/m);
  const exported = new Set(refs(message)), pages = new Set(refs(tables ?? ""));
  if (exported.size > 80 || pages.size > 160 || text.split(/^## Excel tables$/m).length > 2) return "Unrecognized export structure.";
  if (tables !== undefined && (!Array.from(exported).some(p => /\.xls[xbm]?$/.test(p)) ||
    !pages.size && !/^> \| (?:[A-Z]+|\d+) \|/m.test(tables))) return "Spreadsheet data could not be verified.";
  if (partial && !tables) return "No saved spreadsheet data.";
  let expected: Expected | null = null;
  if (source) {
    if (source.stat.size > 25 * MIB || !source.stat.size) return "Email unavailable or too large.";
    const bytes = await vault.readBinary(source);
    if (!current() || bytes.byteLength !== source.stat.size || await binaryDigest(bytes) !== stamp.source) return "Different email or source changed.";
    expected = await expectedBody(bytes, text, stamp.source, omittedLogos, current);
    if (!expected) return "Body, attachment links or message integrity could not be verified.";
  }
  const assets: Copy[] = [];
  let total = 0;
  for (const path of [...exported, ...pages]) {
    if (!current() || !validTaskPath(policy, path, true)) return "Invalid attachment path or note changed.";
    const page = pages.has(path);
    const parts = path.slice(base.length).split("/");
    if (page ? !path.startsWith(pageBase) || !pageLeaf.test(path.slice(pageBase.length)) :
      !path.startsWith(base) || parts.length !== 2 || !generatedEmailAsset.test(parts[1])) return "Unrecognized attachment link.";
    const file = vault.getFileByPath(path);
    if (!file || file.path !== path || !file.stat.size || file.stat.size > (page ? 270 * 1024 : 20 * MIB) ||
        (total += file.stat.size) > 48 * MIB) return "Linked files missing or too large. Check sync.";
    const item = snapshot(file);
    const bytes = await vault.readBinary(file);
    if (bytes.byteLength !== item.size || !current() || !unchanged(app, item)) return "A file changed during the scan.";
    const hash = await binaryDigest(bytes);
    if (page) {
      if (!path.endsWith("-" + hash.slice(0, 32) + ".md") ||
          !saved(app, file, new TextDecoder().decode(bytes))) return "A table page has changed.";
    } else if (expected) {
      const original = expected.originals.get(path);
      if (!original || !equal(original, bytes)) return "An attachment does not match the email.";
    }
    assets.push({ ...item, hash });
  }
  const hash = await inputDigest(raw);
  if (!current() || !saved(app, note, raw) || !assets.every(a => unchanged(app, a))) return "Save changes and scan again.";
  return { sourceHash: stamp.source, note: { ...meta, hash }, assets, partial, omittedLogos };
}

export async function verifyMailExport(app: App, source: TFile, live: () => boolean): Promise<MailProof | string> {
  const item = snapshot(source), path = item.path.slice(0, -4) + ".md";
  if (!live() || !/\.eml$/i.test(item.path) || !validTaskPath(policyFor(app), path) || !unchanged(app, item))
    return "Source changed or outside the selected folder.";
  const note = app.vault.getFileByPath(path);
  if (!(note instanceof TFile) || note.parent !== source.parent || note.path !== path) return "No matching Markdown note beside the email.";
  const proof = await inspectExport(app, note, () => live() && unchanged(app, item), source);
  if (typeof proof === "string") return proof;
  return { ...proof, source: { ...item, hash: proof.sourceHash } };
}
