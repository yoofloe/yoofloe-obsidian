import type { App, TFile } from "obsidian";
import { mailTextKey, mailStamp, type MailStamp } from "./eml-identity";
import { validTaskPath, type TaskPolicy } from "./agent-policy";

export interface MailMatch { path: string; exact: boolean; reason: string }
interface IndexedNote {
  stamp: MailStamp | null;
  body?: string;
  size: number;
  mtime: number;
}
const MAX_NOTE = 2 * 1024 * 1024;

/** Cache digests only. Never rely on cached data for an automatic skip. */
export class EmailMatches {
  private notes = new WeakMap<TFile, IndexedNote>();
  private modified = new WeakSet<TFile>();
  private handled = new WeakMap<TFile, { path: string; mtime: number; size: number; note: TFile; noteTime: number }>();
  constructor(private readonly app: App, private readonly policy: TaskPolicy) {}
  invalidate(note: TFile): void {
    this.notes.delete(note);
    this.modified.add(note);
  }
  remember(source: TFile, note: TFile): void {
    this.handled.set(source, { path: source.path, mtime: source.stat.mtime, size: source.stat.size, note, noteTime: note.stat.mtime });
  }
  alreadyHandled(file: TFile): boolean {
    const known = this.handled.get(file);
    return !!known && known.path === file.path && known.mtime === file.stat.mtime && known.size === file.stat.size &&
      this.app.vault.getFileByPath(known.note.path) === known.note && known.note.stat.mtime === known.noteTime;
  }
  private async index(note: TFile, refresh: boolean): Promise<IndexedNote | null> {
    const { mtime, size } = note.stat;
    const known = this.notes.get(note);
    if (!refresh && known && known.size === size && known.mtime === mtime) return known;
    if (size > MAX_NOTE) return null;
    const text = await this.app.vault.read(note);
    if (!/^## Message\r?$/m.test(text)) return null;
    const result = { stamp: mailStamp(text), body: await mailTextKey(text), mtime, size };
    this.notes.set(note, result);
    this.modified.delete(note);
    return result;
  }

  async find(source: TFile, stamp: MailStamp, proposed: string, destination: string,
    allowExact: boolean, current: () => boolean, refresh: boolean, classic?: () => Promise<string | null>): Promise<MailMatch | null> {
    const vault = this.app.vault, parent = source.parent;
    if (!parent || !current()) throw Error("The folder changed.");
    const collision = vault.getAbstractFileByPath(destination) || await vault.adapter.exists(destination);
    let match: MailMatch | null = collision ? { path: destination, exact: false, reason: "A note with this name already exists." } : null;
    const body = await mailTextKey(proposed);
    for (const child of [...parent.children]) {
      if (!current()) throw Error("The email changed.");
      if (!/\.md$/i.test(child.name) || !validTaskPath(this.policy, child.path)) continue;
      const note = vault.getFileByPath(child.path);
      if (!note || note.parent !== parent || note !== child) continue;
      // Avoid reading unrelated notes. A just-created note can be indexed before the metadata cache updates.
      const meta = this.app.metadataCache?.getFileCache(note);
      if (note.path !== destination && !this.notes.has(note) && !this.modified.has(note) && meta &&
          !meta.headings?.some(h => h.level === 2 && h.heading === "Message")) continue;
      if (note.stat.size > MAX_NOTE && meta?.headings?.some(h => h.level === 2 && h.heading === "Message")) {
        match ??= { path: note.path, exact: false, reason: "An earlier import is too large to compare." };
        continue;
      }
      let saved;
      try { saved = await this.index(note, refresh); }
      catch { match ??= { path: note.path, exact: false, reason: "An earlier import could not be verified." }; continue; }
      if (!saved) continue;
      const sameSource = saved.stamp?.source === stamp.source;
      const sameId = stamp.id !== "-" && saved.stamp?.id === stamp.id;
      if (!sameSource && !sameId && (!body || saved.body !== body)) continue;
      const path = note.path;
      const existing = await vault.read(note);
      if (!current() || note.path !== path || vault.getFileByPath(path) !== note) throw Error("The saved note changed.");
      if (allowExact && sameSource && (existing === proposed ||
          classic && !existing.includes("<!-- yoofloe-layout:v1 -->") && existing === await classic() &&
          current() && vault.getFileByPath(path) === note && existing === await vault.read(note))) {
        return { path, exact: true, reason: "Same email and verified export already saved." };
      }
      match = { path, exact: false, reason: sameSource ? "The original matches but the saved note, files or import options differ." :
        sameId ? "Same message ID, different or unverified source." : "Matching email text. The original bytes could not be confirmed." };
    }
    return match;
  }
  async created(note: TFile, text: string, stamp: MailStamp): Promise<void> {
    if (!note.stat) return;
    this.notes.set(note, { stamp, body: await mailTextKey(text), mtime: note.stat.mtime, size: note.stat.size });
  }
}
