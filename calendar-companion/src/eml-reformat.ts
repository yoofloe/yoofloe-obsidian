import { MarkdownView, TFile, TFolder, type App, type Vault } from "obsidian";
import { validTaskPath, type TaskPolicy } from "./agent-policy";
import { formatExisting, type MailFormat } from "./eml-format";
import { mailStamp } from "./eml-identity";
import { inputDigest } from "./question-input";

const maxBytes = 2 * 1024 * 1024;
const encoder = new TextEncoder();
const layout = "<!-- yoofloe-layout:v1 -->";
const protectedSection = /^## (?:Attachments|Kept in the original email|Excel tables)\r?$/m;
type Pair = { before: string; after: string };
type Result = "ok" | "stale" | "backup" | "review";
export type FormatItem = {
  path: string;
  preview(): Promise<Pair | null>;
  apply(): Promise<Result>;
};
export type FormatPlan = { items: FormatItem[]; skipped: { path: string; reason: string }[] };

function saved(app: App, file: TFile, text: string): boolean {
  return !app.workspace.getLeavesOfType("markdown").some(leaf => {
    const view = leaf.view;
    return view instanceof MarkdownView && view.file === file && view.getMode() === "source" && view.editor.getValue() !== text;
  });
}

/** Legacy notes need the generated header, not just a user-written Message heading. */
function classic(text: string): boolean {
  const pos = text.search(/^## Message\r?$/m);
  if (pos < 0 || !/^# [^\r\n]+\r?\n/.test(text) || !/\r?\n\r?\n$/.test(text.slice(0, pos))) return false;
  // User headings, callouts and fenced blocks were never emitted inside the classic message.
  const body = text.slice(pos + "## Message".length, protectedSection.exec(text)?.index ?? text.length);
  if (/^(?!## Earlier message \d+\r?$|### Table \d+\r?$)(?:#{1,6} |>|\x60{3}|~{3})/m.test(body)) return false;
  const header = text.slice(0, pos).split(/\r?\n/);
  const stamp = !!mailStamp(text);
  let fields = 0;
  for (const line of header.slice(stamp ? 2 : 1)) {
    if (!line || /^> (?:\[!info\]- In the original email · |- )/.test(line)) continue;
    if (!/^\*\*(?:From|Date|To|Cc)\*\* · .+/.test(line)) return false;
    fields++;
  }
  return stamp || fields >= 2 || fields === 1 && (header.some(line => line.includes("&#64;")) ||
    /^## Attachments\r?$/m.test(text));
}

function intact(before: string, after: string): boolean {
  const sameTitle = before.split("\n", 1)[0].trimEnd() === after.split("\n", 1)[0].trimEnd();
  const stamp = mailStamp(before);
  const header = after.split(/\r?\n/, 3);
  if (!sameTitle || !/^## Message\r?$/m.test(after) || header[stamp ? 2 : 1] !== layout ||
      stamp && before.split(/\r?\n/, 2)[1] !== header[1]) return false;
  const suffix = (s: string) => s.slice(protectedSection.exec(s)?.index ?? s.length);
  const links = (s: string) => s.match(/!?\[\[[^\]\r\n]+\]\]/g)?.join("\n");
  return suffix(before) === suffix(after) && links(before) === links(after);
}

type Snapshot = { path: string; dir: string };
async function snapshot(config: string, path: string, digest: string): Promise<Snapshot> {
  // A note title must never influence the location or extension of the stored bytes.
  if (!/^\.[^\\/:*?"<>|\p{C}]+$/u.test(config) || /[. ]$/.test(config)) throw Error("Invalid configuration folder");
  const dir = config + "/plugins/yoofloe/email-format-backups";
  return { dir, path: dir + "/" + await inputDigest(path + "\n" + digest) + ".bak" };
}

function encodeBackup(text: string, digest: string, options: MailFormat): string {
  const flags = [options.signatures, options.replies, options.lists, options.hideLogos].map(Number).join("");
  return "yoofloe-layout:v1 " + flags + " " + digest + "\n" + text;
}

async function restoreText(vault: Vault, location: Snapshot, formatted: string): Promise<string | null> {
  const stat = await vault.adapter.stat(location.path);
  if (stat?.type !== "file" || stat.size > maxBytes + 128) return null;
  const copy = await vault.adapter.read(location.path);
  const info = /^yoofloe-layout:v1 ([01]{4}) ([a-f0-9]{64})\n/.exec(copy);
  if (!info) return null;
  const text = copy.slice(info[0].length);
  if (!classic(text) || await inputDigest(text) !== info[2] || !intact(text, formatted)) return null;
  // A copied or altered backup can never supply an arbitrary replacement note.
  const [signatures, replies, lists, hideLogos] = Array.from(info[1], value => value === "1");
  return formatExisting(text, { readable: true, signatures, replies, lists, hideLogos }) === formatted ? text : null;
}

async function saveBackup(vault: Vault, location: Snapshot, value: string, current: () => boolean): Promise<boolean> {
  const { adapter } = vault;
  if (!await adapter.exists(location.dir)) {
    if (!current()) return false;
    await adapter.mkdir(location.dir);
  }
  if (!await adapter.exists(location.path)) {
    if (!current()) return false;
    await adapter.write(location.path, value);
  }
  const stat = await adapter.stat(location.path);
  return current() && stat?.type === "file" && stat.size <= maxBytes + 128 && await adapter.read(location.path) === value;
}

function itemFor(app: App, file: TFile, current: () => boolean, location: Snapshot,
  from: string, to: string, options: MailFormat, restore: boolean): FormatItem {
  const vault = app.vault;
  // Keep only identities and fingerprints between preview and approval, even for large folders.
  const preview = async (): Promise<Pair | null> => {
    if (!current()) return null;
    const before = await vault.read(file);
    if (!current() || !saved(app, file, before) || await inputDigest(before) !== from) return null;
    const after = restore ? await restoreText(vault, location, before) : formatExisting(before, options);
    if (!after || await inputDigest(after) !== to || !current() || !saved(app, file, before)) return null;
    return { before, after };
  };
  const apply = async (): Promise<Result> => {
    const pair = await preview();
    if (!pair || !current()) return "stale";
    const { before, after } = pair;
    if (!restore) {
      const copy = encodeBackup(before, from, options);
      if (!await saveBackup(vault, location, copy, current).catch(() => false)) return "backup";
    }
    if (!current()) return "stale";
    let attempted = false;
    try {
      const result = await vault.process(file, text => {
        if (text !== before || !current() || !saved(app, file, text)) throw Error("Email changed");
        attempted = true;
        return after;
      });
      if (result !== after || app.vault !== vault || vault.getFileByPath(entry.path) !== file) return "review";
      return await vault.read(file) === after ? "ok" : "review";
    } catch { return attempted ? "review" : "stale"; }
  };
  const entry = { path: file.path, preview, apply };
  return entry;
}

export async function planEmailFormatting(app: App, target: TFile | TFolder, format: MailFormat, live: () => boolean,
  restore = false): Promise<FormatPlan> {
  const vault = app.vault, configDir = vault.configDir;
  const options = { ...format, readable: true };
  const plan: FormatPlan = { items: [], skipped: [] };
  const policy: TaskPolicy = { configDir, sourcePath: null, folder: "", readScope: "current", writeScope: "current", mode: "ask", excluded: [] };
  const folder = target instanceof TFolder ? target : target.parent;
  if (!folder || !folder.isRoot() && !validTaskPath(policy, folder.path, true)) return plan;
  const base = folder.path;
  const active = () => live() && app.vault === vault && vault.configDir === configDir && folder.path === base &&
    (folder.isRoot() ? vault.getRoot() : vault.getFolderByPath(base)) === folder;
  const files = target instanceof TFile ? [target] : [...folder.children];
  let scanned = 0;
  for (const file of files) {
    if (++scanned % 20 === 0) await new Promise<void>(resolve => window.setTimeout(resolve, 0));
    if (!active()) return { items: [], skipped: [] };
    if (!(file instanceof TFile) || file.extension !== "md" || file.parent !== folder || !validTaskPath(policy, file.path)) continue;
    const path = file.path, { size, mtime } = file.stat;
    const skip = (reason: string) => plan.skipped.push({ path, reason });
    const current = () => active() && file.path === path && file.parent === folder && vault.getFileByPath(path) === file &&
      file.stat.size === size && file.stat.mtime === mtime;
    try {
      if (target instanceof TFolder) {
        const cache = app.metadataCache.getFileCache(file);
        if (!cache) { skip("Wait for indexing."); continue; }
        if (!cache.headings?.some(h => h.level === 2 && h.heading === "Message")) continue;
      }
      if (!current() || !size || size > maxBytes) { skip("Changed, empty or over 2 MiB."); continue; }
      const before = await vault.read(file);
      if (!current() || !saved(app, file, before)) { skip("Save edits and scan again."); continue; }
      const formatted = before.split(/\r?\n/, 3)[mailStamp(before) ? 2 : 1] === layout;
      if (restore !== formatted) { skip(restore ? "No formatting to restore." : "Already formatted."); continue; }
      if (!restore && !classic(before)) { skip("Unrecognized header or custom formatting."); continue; }
      const from = await inputDigest(before);
      const backup = restore ? await snapshot(configDir, path, from) : null;
      const after = backup ? await restoreText(vault, backup, before) : formatExisting(before, options);
      if (!after || before === after) { skip(restore ? "No matching backup for this path and content." : "Nothing to change."); continue; }
      if (encoder.encode(after).byteLength > maxBytes || !restore && !intact(before, after)) {
        skip("Size limit, changed links or protected sections."); continue;
      }
      const to = await inputDigest(after);
      const location = backup ?? await snapshot(configDir, path, to);
      if (!current()) { skip("Wait for sync to finish."); continue; }
      plan.items.push(itemFor(app, file, current, location, from, to, options, restore));
    } catch { skip("Could not verify this note or its backup."); }
  }
  return active() ? plan : { items: [], skipped: [] };
}
