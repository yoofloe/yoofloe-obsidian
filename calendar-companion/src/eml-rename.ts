import { MarkdownView, TFile, type App, type TFolder } from "obsidian";
import { availableEmailFolder, emailFolderTitle } from "./eml-files";
import { validTaskPath, type TaskPolicy } from "./agent-policy";
import { inputDigest } from "./question-input";

const parentOf = (path: string) => path.slice(0, path.lastIndexOf("/") + 1) + "Email files/";
const oldFolder = /^[a-f0-9]{24}$/;
const attachmentName = /^\d{3}(?:-[a-zA-Z0-9-]+)?\.(?:png|jpg|webp|gif|pdf|txt|csv|json|docx?|xlsx?|xlsb|pptx?)$/;

/** Context-menu discovery uses only the chosen note's indexed links. */
export function hasLegacyEmailFolder(app: App, file: TFile): boolean {
  const parent = parentOf(file.path);
  const cache = app.metadataCache.getFileCache(file);
  const legacy = ({ link }: { link: string }) => link.startsWith(parent) && oldFolder.test(link.slice(parent.length).split("/")[0]);
  return !!(cache?.embeds?.some(legacy) || cache?.links?.some(legacy));
}

export type RenameItem = { path: string; from: string; to: string; count: number; apply(): Promise<"ok" | "stale" | "review"> };
export type RenameSkip = { path: string; reason: string };
export type RenamePlan = { items: RenameItem[]; skipped: RenameSkip[]; watchLinks(): () => void };
type BatchContext = { planned: Set<string>; reason: string; from: string; blocked(dir: string): boolean | undefined };

/** Only an explicitly selected, unshared legacy folder and its one note are eligible. */
export async function planEmailRename(app: App, file: TFile, live: () => boolean, batch?: BatchContext): Promise<RenameItem | null> {
  const vault = app.vault, path = file.path, parent = parentOf(path);
  const sameNote = () => app.vault === vault && file.path === path && vault.getFileByPath(path) === file;
  const valid = () => live() && sameNote();
  const skip = (reason: string) => { if (batch) batch.reason = reason; return null; };
  if (!valid() || file.stat.size > 2 * 1024 * 1024) return skip("Note unavailable or too large.");
  const before = await vault.read(file);
  const header = /^# ([^\r\n]+)/.exec(before);
  if (!valid() || !header || !/^## Message\r?$/m.test(before)) return null;
  const paths = new Set(Array.from(before.matchAll(/\[\[([^\]\r\n]+)\]\]/g), m => m[1]).filter(x => x.startsWith(parent)));
  const first = paths.values().next().value;
  if (!first) return null;
  const hash = first.slice(parent.length).split("/")[0], from = parent + hash;
  if (!oldFolder.test(hash) || batch && batch.from !== from) return null;
  const folder = vault.getFolderByPath(from);
  if (!folder || folder.children.length !== paths.size || !paths.size || paths.size > 80) return skip("Attachments missing or unexpected files present. Check sync.");
  const children = [...folder.children];
  const unchanged = () => children.length === folder.children.length && children.every(item =>
    item instanceof TFile && item.parent === folder && attachmentName.test(item.name) &&
    paths.has(from + "/" + item.name) && vault.getFileByPath(item.path) === item);
  const shared = (directory: string) => [app.metadataCache.resolvedLinks, app.metadataCache.unresolvedLinks].some(index =>
    index && Object.entries(index).some(([source, links]) =>
      source !== path && Object.keys(links).some(link => link.startsWith(directory + "/"))));
  const unsaved = (text: string) => app.workspace.getLeavesOfType("markdown").some(leaf => {
    const view = leaf.view;
    return view instanceof MarkdownView && view.file === file && view.getMode() === "source" && view.editor.getValue() !== text;
  });
  const ready = () => valid() && folder.path === from && vault.getFolderByPath(from) === folder &&
    unchanged();
  if (!ready()) return skip("The attachment folder changed. Check sync.");
  if (unsaved(before)) return skip("Save your edits first.");
  if (!batch && shared(from)) return null;
  const subject = header[1].replace(/&#(\d{1,3});/g, (_, code: string) => String.fromCharCode(Number(code)));
  const title = emailFolderTitle(subject === "Email" ? "" : subject, file.basename);
  const to = await availableEmailFolder(vault, parent.slice(0, -1), title, batch?.planned);
  if (!valid() || [...paths].some(link => to.length + link.length - from.length > 500)) return skip("The destination path is too long.");
  // Retain a digest, not a second copy of every message in a large preview.
  const signature = await inputDigest(before);
  const blocked = new Set<string>();
  const otherLinks = () => batch?.blocked(from) ?? (blocked.has(from) || shared(from));
  const destinationUsed = () => batch?.blocked(to) || blocked.has(to) || shared(to);
  const moved = (text: string) => valid() && folder.path === to && vault.getFolderByPath(to) === folder &&
    unchanged() && !unsaved(text) && !otherLinks();
  const apply: RenameItem["apply"] = async () => {
    if (!ready() || file.stat.size > 2 * 1024 * 1024) return "stale";
    const text = await vault.read(file);
    if (await inputDigest(text) !== signature || await vault.adapter.exists(to, false) ||
        !ready() || otherLinks() || unsaved(text)) return "stale";
    const updated = text.replace(/\[\[([^\]\r\n]+)\]\]/g, (original, link: string) =>
      paths.has(link) ? "[[" + to + link.slice(from.length) + "]]" : original);
    try {
      // Only rewrite the reviewed links, independent of automatic link-update settings.
      await vault.rename(folder, to);
      if (!moved(text)) throw Error();
      const saved = await vault.process(file, data => {
        if (data !== text || !moved(text)) throw Error();
        return updated;
      });
      if (saved !== updated || !sameNote() || await vault.read(file) !== updated || folder.path !== to || !unchanged()) return "review";
      if (otherLinks()) throw Error("Another note now uses the old path.");
      return "ok";
    } catch {
      // Never undo a concurrently edited note or overwrite a folder that appeared during the operation.
      // Disposal stops new work. It can still finish restoring this exact in-flight move in the same vault.
      if (!sameNote() || folder.path !== to || vault.getFolderByPath(to) !== folder ||
          await vault.adapter.exists(from, false) || !sameNote()) return "review";
      let latest = await vault.read(file);
      // A reference can appear after process accepts the edit but before the write settles.
      // Undo only the exact text we just wrote. Never replace a concurrent user's edit.
      if (latest === updated && otherLinks()) {
        const safeToRestore = () => sameNote() && folder.path === to && vault.getFolderByPath(to) === folder &&
          !vault.getAbstractFileByPath(from) && unchanged() && !destinationUsed() && !unsaved(updated);
        if (!safeToRestore()) return "review";
        latest = await vault.process(file, data => {
          if (data !== updated || !safeToRestore()) throw Error();
          return text;
        });
        if (latest !== text || await vault.read(file) !== text) return "review";
      }
      const needsOriginal = latest.includes("[[" + from + "/") && !latest.includes("[[" + to + "/");
      if (needsOriginal && sameNote() && (live() || latest === text && !unsaved(text)) &&
          folder.path === to && vault.getFolderByPath(to) === folder && !vault.getAbstractFileByPath(from) &&
          unchanged() && !destinationUsed()) {
        await vault.rename(folder, from);
        return folder.path === from && vault.getFolderByPath(from) === folder ? "stale" : "review";
      }
      return "review";
    }
  };
  return { path, from, to, count: children.length, apply: async () => {
    if (batch || !app.metadataCache.on) return apply();
    const stop = watchSharedFolders(app, [{ from, to, path }], blocked);
    try { return await apply(); }
    finally { stop(); }
  } };
}

function pathPolicy(app: App): TaskPolicy {
  return { configDir: app.vault.configDir, sourcePath: null, folder: "", readScope: "current", writeScope: "current", mode: "ask", excluded: [] };
}

export function isLegacyEmailDirectory(path: string): boolean {
  return /(?:^|\/)Email files\/[a-f0-9]{24}$/.test(path);
}

/** Only inspect folder names already in Obsidian's index. No note or attachment I/O. */
export function legacyDirectories(app: App, scope?: TFolder): string[] {
  const policy = pathPolicy(app);
  const own = scope?.isRoot() ? "" : scope?.path;
  return app.vault.getAllFolders(false).filter(folder => {
    if (!isLegacyEmailDirectory(folder.path) || !validTaskPath(policy, folder.path, true)) return false;
    const parent = folder.path.slice(0, folder.path.lastIndexOf("/"));
    return own === undefined || parent === own || parent === (own ? own + "/" : "") + "Email files";
  }).map(folder => folder.path);
}

// Rebuild the link guard once at approval. Changes during a run can only add blocks.
// Outside this short-lived subscription, a single operation rechecks the full link index.
function watchSharedFolders(app: App, items: Pick<RenameItem, "from" | "to" | "path">[], blocked: Set<string>): () => void {
  const cache = app.metadataCache;
  const targets = new Map<string, string>();
  for (const { from, to, path } of items) { targets.set(from, path); targets.set(to, path); }
  const track = (source: string, link: string) => {
    const dir = link.slice(0, link.lastIndexOf("/"));
    const owner = targets.get(dir);
    if (owner && owner !== source) blocked.add(dir);
  };
  const resolved = (source: string) => {
    for (const link of Object.keys(cache.resolvedLinks[source] ?? {})) track(source, link);
    for (const link of Object.keys(cache.unresolvedLinks?.[source] ?? {})) track(source, link);
  };
  for (const source of new Set([...Object.keys(cache.resolvedLinks), ...Object.keys(cache.unresolvedLinks ?? {})])) resolved(source);
  const resolvedFile = cache.on("resolve", file => resolved(file.path));
  const changed = cache.on("changed", (file, _text, data) => {
    for (const ref of [...data.links ?? [], ...data.embeds ?? []]) {
      track(file.path, ref.link);
      const target = cache.getFirstLinkpathDest(ref.link, file.path);
      if (target) track(file.path, target.path);
    }
  });
  return () => { cache.offref(changed); cache.offref(resolvedFile); };
}

export async function planEmailBatch(app: App, live: () => boolean, scope?: TFolder): Promise<RenamePlan> {
  const vault = app.vault, policy = pathPolicy(app), cache = app.metadataCache;
  const current = () => live() && app.vault === vault;
  let blocked: Set<string> | undefined;
  const plan: RenamePlan = { items: [], skipped: [], watchLinks: () => {
    if (!current() || !cache.on || blocked) return () => {};
    const pending = new Set<string>();
    const stop = watchSharedFolders(app, plan.items, pending);
    blocked = pending;
    return () => { blocked = undefined; stop(); };
  } };
  if (!current()) return plan;
  const directories = new Set(legacyDirectories(app, scope));
  if (!directories.size) return plan;

  const owners = new Map<string, Set<string>>();
  const link = (source: string, target: string) => {
    const dir = target.slice(0, target.lastIndexOf("/"));
    if (!directories.has(dir)) return;
    let sources = owners.get(dir);
    if (!sources) owners.set(dir, sources = new Set());
    sources.add(source);
  };
  // Build one reverse index, including references from outside the chosen folder.
  for (const index of [cache.resolvedLinks, cache.unresolvedLinks ?? {}])
    for (const [source, links] of Object.entries(index))
      for (const target of Object.keys(links)) link(source, target);

  const parents = new Set(Array.from(directories, dir => dir.slice(0, -24)));
  const notes = new Map<string, TFile>();
  for (const note of vault.getMarkdownFiles()) {
    if (!parents.has(parentOf(note.path)) || !validTaskPath(policy, note.path)) continue;
    const data = cache.getFileCache(note);
    if (!data) continue;
    for (const ref of [...data.links ?? [], ...data.embeds ?? []]) {
      const dir = ref.link.slice(0, ref.link.lastIndexOf("/"));
      if (!directories.has(dir) || !ref.link.startsWith(parentOf(note.path))) continue;
      link(note.path, ref.link);
      notes.set(dir, note);
    }
  }

  const planned = new Set<string>();
  const entries = Array.from(directories).sort((a, b) => (notes.get(a)?.path ?? a).localeCompare(notes.get(b)?.path ?? b));
  for (const [i, from] of entries.entries()) {
    if (i && i % 20 === 0) await new Promise<void>(resolve => window.setTimeout(resolve, 0));
    if (!current()) break;
    const note = notes.get(from);
    if (!note || (owners.get(from)?.size ?? 0) > 1) {
      plan.skipped.push({ path: from, reason: !note ? "No matching indexed note. Wait for sync." : "Referenced by multiple notes." });
      continue;
    }
    const context: BatchContext = { planned, from, reason: "Not a complete email export.", blocked: dir => blocked?.has(dir) };
    try {
      const item = await planEmailRename(app, note, live, context);
      if (item) {
        planned.add(item.to.normalize("NFC").toLowerCase());
        plan.items.push(item);
      } else plan.skipped.push({ path: note.path, reason: context.reason });
    } catch { plan.skipped.push({ path: note.path, reason: "Could not verify the note or destination." }); }
  }
  return plan;
}
