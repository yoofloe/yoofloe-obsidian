import type { TFile, TFolder, Vault } from "obsidian";
import { vaultPath } from "./agent-policy";
import { binaryDigest } from "./generated-files";
import type { EmailAsset } from "./eml-media";

type Verified = { file: TFile; path: string; mtime: number; size: number };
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
  private verified: Verified[] = [];
  private pendingKey = "";
  private retry?: TFolder;
  constructor(private readonly vault: Vault, private readonly current: () => boolean,
    private readonly pending: Map<string, PartialMailFolder>) {}
  async directory(source: string, subject: string, bytes: ArrayBuffer): Promise<string> {
    this.check();
    const parent = source.slice(0, source.lastIndexOf("/") + 1) + "Email files";
    const title = emailFolderTitle(subject, source.slice(source.lastIndexOf("/") + 1, -4));
    // Keep recovery state outside the folder name. Only a retry of the same bytes may reuse a partial folder.
    this.pendingKey = source + "\n" + await binaryDigest(bytes);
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
  async save(dir: string, assets: EmailAsset[]): Promise<void> {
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
  /** Local read-back cannot attest that a sync service has uploaded anything. */
  async cleanupAfterVerification(source: TFile, original: ArrayBuffer, note: TFile, to: string, markdown: string,
    assets: EmailAsset[], action: "trash" | "delete", authorized: () => boolean): Promise<void> {
    const path = source.path;
    this.assertReady();
    if (this.verified.length !== assets.length) throw Error("Incomplete email export");
    for (const [index, item] of this.verified.entries()) {
      if (!identical(assets[index].data, await this.vault.readBinary(item.file))) throw Error("Attachment changed");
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
