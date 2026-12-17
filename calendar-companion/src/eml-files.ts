import type { TFile, TFolder, Vault } from "obsidian";
import { vaultPath } from "./agent-policy";
import { binaryDigest } from "./generated-files";
import type { EmailAsset } from "./eml-media";

export const generatedEmailAsset = /^0(?:0[1-9]|[1-7]\d|80)(?:-[a-zA-Z0-9-]{1,36})?\.(png|jpg|webp|gif|pdf|txt|csv|json|docx?|xls[bxm]?|pptx?)$/;

type Verified = { file: TFile; path: string; mtime: number; size: number };
type FileHash = { size: number; mtime: number; hash: string };
export type AttachmentCache = WeakMap<TFile, FileHash>;
export type PartialMailFolder = { folder: TFolder; path: string };

function safeTitle(raw: string): string {
  const cleaned = raw.normalize("NFC").replace(/\s+/gu, " ").trim()
    .replace(/[\\/:*?"<>|[\]#^%\x60$\p{C}\ufffd]+/gu, "_").replace(/^[. ]+|[. ]+$/g, "");
  if (!cleaned || /^_+$/.test(cleaned)) return "";
  return /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\s*\.|$)/i.test(cleaned) ? "_" + cleaned : cleaned;
}

/** Untrusted mail subjects become one portable component, never a path. */
export function emailFolderTitle(subject: string, fallback: string): string {
  const title = safeTitle(subject) || safeTitle(fallback) || "Email";
  let name = "", length = 0;
  for (const char of title) {
    const code = char.codePointAt(0)!;
    length += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
    if (length > 160) break;
    name += char;
  }
  return name.replace(/[. ]+$/g, "");
}

export async function availableEmailFolder(vault: Vault, parent: string, title: string, planned?: Set<string>): Promise<string> {
  // A repeated subject must not merge two unrelated messages, even across case-insensitive devices.
  const children = vault.getFolderByPath(parent)?.children ?? [];
  const key = title.toLowerCase();
  let reserved: Set<string> | undefined;
  for (let i = 1; i <= 10000; i++) {
    const name = i === 1 ? title : title + " (" + i + ")";
    const path = vaultPath(parent + "/" + name, true);
    if (planned?.has(path.normalize("NFC").toLowerCase())) continue;
    if (i === 1 && !vault.getAbstractFileByPath(path) && !children.some(f => f.name.normalize("NFC").toLowerCase() === key)) {
      if (!await vault.adapter.exists(path, false)) return path;
    } else if (i > 1) {
      reserved ??= new Set(children.map(f => f.name.normalize("NFC").toLowerCase()));
      if (!reserved.has(name.toLowerCase()) && !vault.getAbstractFileByPath(path) && !await vault.adapter.exists(path, false)) return path;
    }
  }
  throw Error("No available email folder");
}

function identical(a: ArrayBuffer, b: ArrayBuffer): boolean {
  if (a.byteLength !== b.byteLength) return false;
  const left = new Uint8Array(a), right = new Uint8Array(b);
  for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) return false;
  return true;
}

/** All writes are create-only. A partially completed import may reuse only byte-identical assets. */
export class EmailFiles {
  private readonly aliases = new Map<string, string>();
  linkedMarkdown(markdown: string): string {
    return this.aliases.size ? markdown.replace(/\[\[([^\]\r\n]+)\]\]/g, (original, path: string) =>
      this.aliases.has(path) ? "[[" + this.aliases.get(path) + "]]" : original) : markdown;
  }
  private verified: Verified[] = [];
  private pendingKey = "";
  private retry?: TFolder;
  constructor(private readonly vault: Vault, private readonly current: () => boolean,
    private readonly pending: Map<string, PartialMailFolder>) {}
  async directory(source: string, subject: string, sourceHash: string): Promise<string> {
    this.check();
    const parent = source.slice(0, source.lastIndexOf("/") + 1) + "Email files";
    const title = emailFolderTitle(subject, source.slice(source.lastIndexOf("/") + 1, -4));
    // Keep recovery state outside the folder name. Only a retry of the same bytes may reuse a partial folder.
    this.pendingKey = source + "\n" + sourceHash;
    this.check();
    const previous = this.pending.get(this.pendingKey);
    if (previous && previous.folder.path === previous.path && previous.path.slice(0, previous.path.lastIndexOf("/")) === parent &&
        this.vault.getFolderByPath(previous.path) === previous.folder) {
      this.retry = previous.folder;
      return previous.path;
    }
    return availableEmailFolder(this.vault, parent, title);
  }
  committed(): void { this.pending.delete(this.pendingKey); }
  private check(): void {
    if (!this.current()) throw Error("Email import interrupted");
  }
  private matches({ file, path, size, mtime }: Verified): boolean {
    return file.path === path && file.stat.size === size && file.stat.mtime === mtime &&
      this.vault.getFileByPath(path) === file;
  }
  private async verify(file: TFile, path: string, bytes: ArrayBuffer): Promise<void> {
    this.check();
    const item = { file, path, size: bytes.byteLength, mtime: file.stat.mtime };
    if (!this.matches(item) || !identical(bytes, await this.vault.readBinary(file)) || !this.matches(item))
      throw Error("Saved file did not match");
    this.check();
    this.verified.push(item);
  }

  /** Search only generated assets under this email folder. A hash hit is always checked byte for byte. */
  async reuse<T extends { directory: string; assets: EmailAsset[]; markdown: string }>(result: T, cache: AttachmentCache): Promise<number> {
    const { directory, assets } = result;
    if (!assets.length) return 0;
    const key = (path: string, size: number) => path.slice(path.lastIndexOf(".")) + ":" + size;
    const buckets = new Map<string, { file: TFile; path: string }[]>();
    for (const asset of assets) buckets.set(key(asset.path, asset.data.byteLength), []);
    const root = directory.slice(0, directory.lastIndexOf("/"));
    for (const dir of this.vault.getFolderByPath(root)?.children ?? []) {
      if (!("children" in dir) || dir.path === directory || dir.name.startsWith(".") || /[[\]#^%|\x60$\p{C}]/u.test(dir.name)) continue;
      const folder = this.vault.getFolderByPath(dir.path);
      if (!folder || folder.parent?.path !== root) continue;
      for (const item of folder.children) {
        if (!generatedEmailAsset.test(item.name) || item.path.length > 500) continue;
        const file = this.vault.getFileByPath(item.path);
        if (file && file === item && file.parent === folder && file.stat.size) buckets.get(key(file.path, file.stat.size))?.push({ file, path: file.path });
      }
    }
    const pendingExcel = result.markdown.includes("### Pending Excel table") ||
      result.markdown.includes("_No preview available for spreadsheet attachments.");
    const first = new Map<string, EmailAsset>(), keep: EmailAsset[] = [];
    const aliases = this.aliases;
    let remaining = 96 * 1024 * 1024;
    for (const asset of assets) {
      this.check();
      const bucket = key(asset.path, asset.data.byteLength);
      if (pendingExcel && /\.xls[bxm]?$/.test(asset.path)) { keep.push(asset); continue; }
      const digest = await binaryDigest(asset.data);
      const id = bucket + ":" + digest;
      const prior = first.get(id);
      if (prior && identical(asset.data, prior.data)) {
        aliases.set(asset.path, prior.path);
        continue;
      }
      const original = asset.path;
      const candidates = buckets.get(bucket) ?? [];
      for (const { file, path } of candidates) {
        this.check();
        const { size, mtime } = file.stat;
        if (file.path !== path || size !== asset.data.byteLength || this.vault.getFileByPath(path) !== file || file.parent?.parent?.path !== root) continue;
        const known = cache.get(file);
        if (known && known.size === size && known.mtime === mtime && known.hash !== digest) continue;
        if (remaining < size) break;
        remaining -= size;
        let bytes;
        try { bytes = await this.vault.readBinary(file); }
        catch { continue; }
        this.check();
        if (file.path !== path || this.vault.getFileByPath(path) !== file || file.stat.mtime !== mtime || file.stat.size !== size) continue;
        const hash = await binaryDigest(bytes);
        cache.set(file, { size, mtime, hash });
        if (hash !== digest || !identical(bytes, asset.data)) continue;
        const verified = { file, path, size, mtime };
        if (!this.matches(verified)) continue;
        this.verified.push(verified);
        aliases.set(original, path);
        break;
      }
      const selected = aliases.get(original) ?? original;
      const entry = { path: selected, data: asset.data };
      first.set(id, entry);
      keep.push(entry);
    }
    if (aliases.size) {
      result.markdown = this.linkedMarkdown(result.markdown);
      result.assets = keep;
    }
    this.assertReady();
    return aliases.size;
  }
  async save(dir: string, assets: EmailAsset[]): Promise<void> {
    const reused = new Set(this.verified.map(item => item.path));
    assets = assets.filter(item => !reused.has(item.path));
    if (!assets.length) return;
    this.check();
    const paths = new Set<string>();
    for (const { path, data } of assets) {
      vaultPath(path, true);
      if (!data.byteLength || !path.startsWith(dir + "/") || path.lastIndexOf("/") !== dir.length ||
          paths.has(path.toLowerCase())) throw Error("Invalid email attachment");
      paths.add(path.toLowerCase());
    }
    const parent = dir.slice(0, dir.lastIndexOf("/"));
    if (!this.vault.getFolderByPath(parent)) await this.vault.createFolder(parent);
    this.check();
    const folder = this.retry ?? await this.vault.createFolder(dir);
    if (this.vault.getFolderByPath(dir) !== folder) throw Error("Attachment folder changed");
    if (this.pending.size >= 32) this.pending.delete(this.pending.keys().next().value!);
    this.pending.set(this.pendingKey, { folder, path: dir });
    for (const { path, data } of assets) {
      this.check();
      if (this.vault.getFolderByPath(dir) !== folder) throw Error("Attachment folder changed");
      let file = this.vault.getFileByPath(path);
      if (!file) {
        if (await this.vault.adapter.exists(path)) throw Error("Attachment conflict");
        this.check();
        file = await this.vault.createBinary(path, data);
      }
      await this.verify(file, path, data);
    }
  }
  assertReady(): void {
    this.check();
    if (!this.verified.every(item => this.matches(item))) throw Error("An attachment changed");
  }
  allPresent(assets: EmailAsset[]): boolean {
    return this.verified.length === assets.length && this.verified.every(item => this.matches(item));
  }
  /** Local read-back cannot attest that a sync service has uploaded anything. */
  async cleanupAfterVerification(source: TFile, original: ArrayBuffer, note: TFile, to: string, markdown: string,
    assets: EmailAsset[], action: "trash" | "delete", authorized: () => boolean): Promise<void> {
    const path = source.path;
    this.assertReady();
    if (this.verified.length !== assets.length) throw Error("Incomplete email export");
    const expected = new Map(assets.map(asset => [asset.path, asset.data]));
    for (const item of this.verified) {
      const bytes = expected.get(item.path);
      if (!bytes || !identical(bytes, await this.vault.readBinary(item.file))) throw Error("Attachment changed");
      this.check();
    }
    await this.verify(note, to, new TextEncoder().encode(markdown).buffer);
    await this.verify(source, path, original);
    this.assertReady();
    if (!/\.eml$/i.test(path) || !authorized()) throw Error("Email cleanup is no longer authorized");
    // Both actions use the exact verified file path and the explicit import setting.
    // Neither operation can delete a folder or change the global trash preference.
    if (action === "delete") await this.vault.adapter.remove(path);
    else if (action === "trash") await this.vault.adapter.trashLocal(path);
    else throw Error("Unknown cleanup option");
    if (await this.vault.adapter.exists(path)) throw Error("Email cleanup was not confirmed");
  }
}
