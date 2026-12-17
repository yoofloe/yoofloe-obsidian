import { MarkdownView, TFile, type App } from "obsidian";
import { availableEmailFolder, emailFolderTitle } from "./eml-files";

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

/** Only an explicitly selected, unshared legacy folder and its one note are eligible. */
export async function planEmailRename(app: App, file: TFile, live: () => boolean) {
  const vault = app.vault, path = file.path, parent = parentOf(path);
  const valid = () => live() && app.vault === vault && file.path === path && vault.getFileByPath(path) === file;
  if (!valid() || file.stat.size > 2 * 1024 * 1024) return null;
  const before = await vault.read(file);
  const header = /^# ([^\r\n]+)/.exec(before);
  if (!valid() || !header || !/^## Message\r?$/m.test(before)) return null;
  const paths = new Set(Array.from(before.matchAll(/\[\[([^\]\r\n]+)\]\]/g), m => m[1]).filter(x => x.startsWith(parent)));
  const first = paths.values().next().value;
  if (!first) return null;
  const hash = first.slice(parent.length).split("/")[0], from = parent + hash;
  if (!oldFolder.test(hash)) return null;
  const folder = vault.getFolderByPath(from);
  if (!folder || folder.children.length !== paths.size || !paths.size || paths.size > 80) return null;
  const children = [...folder.children];
  const unchanged = () => children.length === folder.children.length && children.every(item =>
    item instanceof TFile && item.parent === folder && attachmentName.test(item.name) &&
    paths.has(from + "/" + item.name) && vault.getFileByPath(item.path) === item);
  const shared = (directory: string) => Object.entries(app.metadataCache.resolvedLinks).some(([source, links]) =>
    source !== path && Object.keys(links).some(link => link.startsWith(directory + "/")));
  const unsaved = () => app.workspace.getLeavesOfType("markdown").some(leaf => {
    const view = leaf.view;
    return view instanceof MarkdownView && view.file === file && view.getMode() === "source" && view.editor.getValue() !== before;
  });
  const ready = () => valid() && folder.path === from && vault.getFolderByPath(from) === folder &&
    unchanged() && !shared(from) && !unsaved();
  if (!ready()) return null;
  const subject = header[1].replace(/&#(\d{1,3});/g, (_, code: string) => String.fromCharCode(Number(code)));
  const title = emailFolderTitle(subject === "Email" ? "" : subject, file.basename);
  const to = await availableEmailFolder(vault, parent.slice(0, -1), title);
  if (!valid() || [...paths].some(link => to.length + link.length - from.length > 500)) return null;
  const updated = before.replace(/\[\[([^\]\r\n]+)\]\]/g, (original, link: string) =>
    paths.has(link) ? "[[" + to + link.slice(from.length) + "]]" : original);
  return { from, to, count: children.length, apply: async () => {
    if (!ready() || await vault.adapter.exists(to, false) || await vault.read(file) !== before || !ready()) return "stale";
    try {
      // Only rewrite the reviewed links, independent of automatic link-update settings.
      await vault.rename(folder, to);
      if (!valid() || folder.path !== to || vault.getFolderByPath(to) !== folder || !unchanged() || unsaved()) throw Error();
      const saved = await vault.process(file, data => {
        if (data !== before || !valid() || folder.path !== to || !unchanged() || unsaved()) throw Error();
        return updated;
      });
      return saved === updated && valid() && await vault.read(file) === updated ? "ok" : "review";
    } catch {
      // Never undo a concurrently edited note or overwrite a folder that appeared during the operation.
      if (!valid() || folder.path !== to || await vault.adapter.exists(from, false)) return "review";
      const latest = await vault.read(file);
      const needsOriginal = latest.includes("[[" + from + "/") && !latest.includes("[[" + to + "/");
      if (needsOriginal && valid() && folder.path === to && unchanged() && !shared(to)) {
        await vault.rename(folder, from);
        return folder.path === from && vault.getFolderByPath(from) === folder ? "stale" : "review";
      }
      return "review";
    }
  } };
}
