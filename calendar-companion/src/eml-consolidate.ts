import { MarkdownView, TFile, TFolder, type App, type Vault } from "obsidian";
import { validTaskPath, type TaskPolicy } from "./agent-policy";
import { generatedEmailAsset as generated } from "./eml-files";
import { mailStamp } from "./eml-identity";
import { binaryDigest } from "./generated-files";
import { inputDigest } from "./question-input";

type Outcome = "ok" | "stale" | "review";
export interface ConsolidationItem {
  note: string;
  from: string;
  to: string;
  count: number;
  bytes: number;
  apply(): Promise<Outcome>;
}
type Owner = { note: TFile; path: string; digest?: string };
type Asset = { file: TFile; path: string; bytes: number; mtime: number; owner: Owner; count: number };

const maxNote = 2 * 1024 * 1024;

function currentAsset(vault: Vault, asset: Asset): boolean {
  const { file, path, owner } = asset;
  return file.path === path && file.stat.size === asset.bytes && file.stat.mtime === asset.mtime &&
    vault.getFileByPath(path) === file && owner.note.path === owner.path && vault.getFileByPath(owner.path) === owner.note;
}

function savedEditor(app: App, file: TFile, text: string): boolean {
  return !app.workspace.getLeavesOfType("markdown").some(leaf => {
    const view = leaf.view;
    return view instanceof MarkdownView && view.file === file && view.getMode() === "source" && view.editor.getValue() !== text;
  });
}

function exactReferences(text: string, asset: Asset): boolean {
  // Do not rewrite aliases, arbitrary text, custom links or an Excel retry marker.
  const message = /^## Message\r?$/m.exec(text);
  if (!/^# [^\r\n]+/.test(text) || !message || text.indexOf(asset.path) < message.index) return false;
  // Older exports have no stamp. Require their generated header layout as well as an indexed link.
  if (!mailStamp(text) && !/^# [^\r\n]+\r?\n<!-- yoofloe-layout:v1 -->\r?\n/.test(text) &&
      !/^# [^\r\n]+\r?\n\r?\n(?:\*\*(?:From|Date|To|Cc)\*\* · [^\r\n]*\r?\n)*\r?\n$/.test(text.slice(0, message.index))) return false;
  if (/\.xls[bxm]?$/.test(asset.path) && /^### Pending Excel table\r?$/m.test(text)) return false;
  const marker = "[[" + asset.path + "]]";
  return text.split(marker).length === asset.count + 1 && text.split(asset.path).length === asset.count + 1;
}

async function verifiedText(app: App, asset: Asset): Promise<string | null> {
  const { owner } = asset;
  if (owner.note.stat.size > maxNote) return null;
  const text = await app.vault.read(owner.note);
  if (!exactReferences(text, asset) || !savedEditor(app, owner.note, text)) return null;
  const digest = await inputDigest(text);
  owner.digest ??= digest;
  return owner.digest === digest ? text : null;
}

function sameBytes(a: ArrayBuffer, b: ArrayBuffer): boolean {
  if (a.byteLength !== b.byteLength) return false;
  const x = new Uint8Array(a), y = new Uint8Array(b);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}

async function verifyPair(vault: Vault, source: Asset, keep: Asset, digest: string, current: () => boolean) {
  if (!current()) return false;
  const left = await vault.readBinary(source.file);
  if (!current() || left.byteLength !== source.bytes || await binaryDigest(left) !== digest || !current()) return false;
  const right = await vault.readBinary(keep.file);
  return current() && sameBytes(left, right);
}

function referencedElsewhere(app: App, source: Asset): boolean {
  const { resolvedLinks, unresolvedLinks } = app.metadataCache;
  for (const path in resolvedLinks) if (path !== source.owner.path && resolvedLinks[path][source.path]) return true;
  for (const path in unresolvedLinks) if (unresolvedLinks[path][source.path] || unresolvedLinks[path][source.file.name]) return true;
  return false;
}

/** One explicitly approved file pair. A failed operation always retains the matching file. */
function proposal(app: App, vault: Vault, source: Asset, keep: Asset, digest: string, live: () => boolean,
  indexed: () => boolean): ConsolidationItem {
  const owner = source.owner, note = owner.note, cache = app.metadataCache;
  let changed = false;
  const current = () => live() && currentAsset(vault, source) && currentAsset(vault, keep);
  const ready = () => current() && !changed;
  const isolated = () => ready() && indexed() && !referencedElsewhere(app, source);
  const apply = async (): Promise<Outcome> => {
    if (!isolated() || cache.resolvedLinks[owner.path]?.[source.path] !== source.count) return "stale";
    // A changed note can acquire a reference before resolvedLinks catches up.
    const watch = cache.on("changed", (file, _text, data) => {
      if (file === note) return;
      for (const ref of [...data.links ?? [], ...data.embeds ?? [], ...data.frontmatterLinks ?? []]) {
        if (ref.link === source.path || ref.link === source.file.name || cache.getFirstLinkpathDest(ref.link, file.path) === source.file)
          changed = true;
      }
    });
    let started = false, moving = false;
    let before: string | null = null, after = "";
    try {
      if (!await verifyPair(vault, source, keep, digest, current)) return "stale";
      before = await verifiedText(app, source);
      if (!before || !current() || !await verifiedText(app, keep) || !ready()) return "stale";
      after = before.split("[[" + source.path + "]]").join("[[" + keep.path + "]]");
      if (new TextEncoder().encode(after).byteLength > maxNote) return "stale";
      const next = await inputDigest(after);
      if (!ready()) return "stale";
      started = true;
      const saved = await vault.process(note, text => {
        if (text !== before || !isolated() || !savedEditor(app, note, text)) throw Error("Note changed");
        return after;
      });
      if (saved !== after || !ready() || !await verifyPair(vault, source, keep, digest, current) ||
          await vault.read(note) !== after || !savedEditor(app, note, after) || !isolated()) throw Error("Copy changed");
      moving = true;
      await vault.adapter.trashLocal(source.path);
      if (await vault.adapter.exists(source.path) || !live() || !currentAsset(vault, keep)) return "review";
      // Further approved items in this note may build only on our own verified write.
      owner.digest = next;
      if (keep.owner === owner) keep.count += source.count;
      return "ok";
    } catch {
      if (!started) return "stale";
      // Never undo after an ambiguous trash result. Revert only our exact edit if the original still matches.
      if (moving || !before || !live() || !currentAsset(vault, source)) return "review";
      const original = before;
      try {
        if (await binaryDigest(await vault.readBinary(source.file)) !== digest || !live() || !currentAsset(vault, source)) return "review";
        const text = await vault.read(note);
        if (text === original) return "stale";
        if (text !== after || !savedEditor(app, note, text)) return "review";
        await vault.process(note, value => {
          if (value !== after || !live() || !currentAsset(vault, source) || !savedEditor(app, note, value)) throw Error();
          return original;
        });
        return await vault.read(note) === original ? "stale" : "review";
      } catch { return "review"; }
    } finally { cache.offref(watch); }
  };
  return { note: owner.path, from: source.path, to: keep.path, count: source.count, bytes: source.bytes, apply };
}

/** Read-only, on-demand review scoped to a single email folder. Never retain attachment bytes in the plan. */
export async function planConsolidation(app: App, folder: TFolder, live: () => boolean) {
  const vault = app.vault, base = folder.path, root = (folder.isRoot() ? "" : base + "/") + "Email files";
  const policy: TaskPolicy = { configDir: vault.configDir, sourcePath: null, folder: "", readScope: "current", writeScope: "current", mode: "ask", excluded: [] };
  const result = { items: [] as ConsolidationItem[], skipped: 0, waitingForIndex: false };
  if (!live() || !validTaskPath(policy, root, true)) return result;
  const assets = vault.getFolderByPath(root);
  if (!assets || assets.parent !== folder) return result;
  const valid = () => live() && app.vault === vault && folder.path === base &&
    (folder.isRoot() ? vault.getRoot() : vault.getFolderByPath(base)) === folder && vault.getFolderByPath(root) === assets;
  if (!valid()) return result;

  const refs = new Map<string, { owner: Owner; count: number }>();
  const blocked = new Set<string>();
  const notes = new Set<TFile>();
  // An import can start sharing a file before resolvedLinks catches up. Reject a changed
  // folder inventory, even if the new link is still absent from the metadata cache.
  const indexed = () => {
    let seen = 0;
    for (const file of folder.children) {
      if (!(file instanceof TFile) || file.extension !== "md" || !validTaskPath(policy, file.path)) continue;
      if (!notes.has(file) || !app.metadataCache.getFileCache(file)) return false;
      seen++;
    }
    return seen === notes.size;
  };
  for (const file of folder.children) {
    if (!(file instanceof TFile) || file.extension !== "md" || !validTaskPath(policy, file.path)) continue;
    const cache = app.metadataCache.getFileCache(file);
    if (!cache) { result.waitingForIndex = true; return result; }
    notes.add(file);
    const owner = { note: file, path: file.path };
    for (const { link } of [...cache.links ?? [], ...cache.embeds ?? []]) {
      if (!link.startsWith(root + "/")) continue;
      const entry = refs.get(link);
      if (entry && entry.owner !== owner) blocked.add(link);
      else if (entry) entry.count++;
      else refs.set(link, { owner, count: 1 });
    }
  }
  const { resolvedLinks, unresolvedLinks } = app.metadataCache;
  for (const source in resolvedLinks) {
    for (const path in resolvedLinks[source]) {
      const ref = refs.get(path);
      if (ref && ref.owner.path !== source) blocked.add(path);
    }
  }
  for (const source in unresolvedLinks) {
    for (const path in unresolvedLinks[source]) if (refs.has(path) || generated.test(path)) blocked.add(path);
  }
  const groups = new Map<string, Asset[]>();
  for (const dir of assets.children) {
    if (!(dir instanceof TFolder) || dir.parent !== assets || !validTaskPath(policy, dir.path, true) ||
        /[[\]#^%|\x60$\p{C}]/u.test(dir.path)) continue;
    for (const file of dir.children) {
      if (!(file instanceof TFile) || file.parent !== dir || !generated.test(file.name)) continue;
      const { path, stat } = file, ref = refs.get(path);
      if (!ref || blocked.has(path) || blocked.has(file.name) || !validTaskPath(policy, path, true) ||
          !stat.size || stat.size > 20 * 1024 * 1024 ||
          app.metadataCache.resolvedLinks[ref.owner.path]?.[path] !== ref.count) { result.skipped++; continue; }
      const key = file.extension + "/" + stat.size;
      const group = groups.get(key) ?? [];
      group.push({ file, path, bytes: stat.size, mtime: stat.mtime, ...ref });
      groups.set(key, group);
    }
  }
  let processed = 0;
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
    const keepByDigest = new Map<string, Asset>();
    for (const asset of group) {
      if (!valid()) return result;
      if (++processed % 20 === 0) await new Promise<void>(resolve => window.setTimeout(resolve, 0));
      try {
        if (!valid() || !currentAsset(vault, asset)) { result.skipped++; continue; }
        const data = await vault.readBinary(asset.file);
        if (!valid() || data.byteLength !== asset.bytes) { result.skipped++; continue; }
        const digest = await binaryDigest(data);
        if (!valid() || !currentAsset(vault, asset)) { result.skipped++; continue; }
        const keeper = keepByDigest.get(digest);
        if (!keeper) { keepByDigest.set(digest, asset); continue; }
        if (!currentAsset(vault, keeper) || !sameBytes(data, await vault.readBinary(keeper.file)) ||
            !valid() || !await verifiedText(app, asset) || !valid() || !await verifiedText(app, keeper) || !valid()) {
          result.skipped++; continue;
        }
        result.items.push(proposal(app, vault, asset, keeper, digest, valid, indexed));
      } catch { result.skipped++; }
    }
  }
  return result;
}
