import type { TFile, Vault } from "obsidian";
import { vaultPath } from "./agent-policy";
import { binaryDigest } from "./generated-files";
import type { EmailAsset } from "./eml-media";

type Verified = { file: TFile; path: string; mtime: number; size: number };

export async function mailAssetFolder(source: string, bytes: ArrayBuffer): Promise<string> {
  const parent = source.slice(0, source.lastIndexOf("/") + 1);
  // No subject, address, original filename or untrusted path component in the generated subfolder.
  return vaultPath(parent + "Email files/" + (await binaryDigest(bytes)).slice(0, 24), true);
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
  constructor(private readonly vault: Vault, private readonly current: () => boolean) {}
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
    for (const path of [dir.slice(0, dir.lastIndexOf("/")), dir]) {
      this.check();
      if (!this.vault.getFolderByPath(path)) await this.vault.createFolder(path);
    }
    for (const { path, data } of assets) {
      this.check();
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
  /** Local read-back cannot attest that a sync service has uploaded anything. Never use permanent deletion. */
  async trashAfterVerification(source: TFile, original: ArrayBuffer, note: TFile, to: string, markdown: string,
    assets: EmailAsset[]): Promise<void> {
    this.assertReady();
    if (this.verified.length !== assets.length) throw Error("Incomplete email export");
    for (const [index, item] of this.verified.entries()) {
      if (!identical(assets[index].data, await this.vault.readBinary(item.file))) throw Error("Attachment changed");
      this.check();
    }
    await this.verify(note, to, new TextEncoder().encode(markdown).buffer);
    await this.verify(source, source.path, original);
    this.assertReady();
    // The global deletion preference may be permanent. This feature promises local, recoverable trash.
    await this.vault.adapter.trashLocal(source.path);
  }
}
