import { allowedPath, validTaskPath, closedObject, safeOutbound, textField, vaultPath, type TaskPolicy } from "./agent-policy";
import { inputDigest } from "./question-input";
import { safeNoteMarkdown } from "./note-context";
import { noteTerms, rankNote } from "./note-workspace";
import { agentTools } from "./agent-protocol";
import { generatedPath, generatedExtension, readGeneratedFiles, type GeneratedFile } from "./generated-files";
import { sourceList, withSources, type WebSource } from "./research";
import { selectionText, type SelectionReference } from "./selection-reference";
import { InputIssue } from "./input-issue";
import { VaultReviewInterrupted, type ReviewVaultChanges, type VaultChange } from "./vault-change-review";
export interface AgentFile { identity: object; path: string; title: string; size: number }
export interface ReadCoverage { path: string; selection: boolean; read: number; total: number }
export interface JournalOp { kind: "edit" | "create" | "rename" | "trash" | "folder" | "asset"; path: string; target?: string; backup?: string; beforeHash: string; afterHash: string; previousHash: string; status: "pending" | "done" | "undone" }
export interface WorkJournal { id: string; createdAt: number; status: "running" | "complete" | "interrupted" | "undone"; operations: JournalOp[] }
export const MAX_JOURNAL_OPERATIONS = 200;
const RECOVERY_BACKUP_PATH = /^Yoofloe AI\/Backups\/[0-9a-f-]{36}\.md$/;
export function validateJournal(value: unknown): asserts value is WorkJournal {
  closedObject(value, ["id", "createdAt", "status", "operations"]);
  if (!/^[0-9a-f-]{36}$/.test(textField(value.id)) || !Number.isFinite(value.createdAt) || !["running", "complete", "interrupted", "undone"].includes(textField(value.status)) || !Array.isArray(value.operations) || value.operations.length > MAX_JOURNAL_OPERATIONS) throw Error("Invalid recovery record.");
  for (const op of value.operations as unknown[]) {
    if (!op || typeof op !== "object" || Array.isArray(op)) throw Error("Invalid recovery action.");
    const item = op as Record<string, unknown>;
    if (Object.keys(item).some(key => !["kind", "path", "target", "backup", "beforeHash", "afterHash", "previousHash", "status"].includes(key))) throw Error("Invalid recovery fields.");
    const kind = textField(item.kind); if (!["edit", "create", "rename", "trash", "folder", "asset"].includes(kind) || !["pending", "done", "undone"].includes(textField(item.status))) throw Error("Invalid recovery action.");
    if (kind === "asset") generatedPath(textField(item.path)); else vaultPath(textField(item.path), kind === "folder");
    if (kind === "rename") vaultPath(textField(item.target));
    if (item.backup !== undefined && !RECOVERY_BACKUP_PATH.test(textField(item.backup))) throw Error("Invalid recovery backup.");
    for (const key of ["beforeHash", "afterHash", "previousHash"]) if (!/^(?:[a-f0-9]{64})?$/.test(textField(item[key]))) throw Error("Invalid recovery digest.");
    if (["edit", "trash"].includes(kind) && !item.backup) throw Error("Missing original backup.");
  }
}
export interface AgentHost {
  files(folder?: string): AgentFile[]; file?(path: string): AgentFile | undefined; read(file: AgentFile): Promise<string | null>; replace(file: AgentFile, expected: string, text: string): Promise<void>;
  isCurrentNote?(file: AgentFile): boolean;
  create(path: string, text: string): Promise<AgentFile>; rename(file: AgentFile, path: string, expected?: string, verifyBeforeMove?: () => void): Promise<void>; folder(path: string): Promise<boolean>;
  missingFolders?(path: string): string[];
  renderProperties(expected: string, values: Record<string, unknown>): string; affected(path: string): string[];
  trash(file: AgentFile, expected?: string): Promise<void>; backup(path: string, text: string): Promise<string>; readBackup(path: string): Promise<string>;
  persist(journal: WorkJournal): Promise<void>;
  createAsset?(file: GeneratedFile, path: string): Promise<void>; assetHash?(path: string): Promise<string | null>; trashAsset?(path: string, hash: string): Promise<void>;
}
export function agentFileAt(host: AgentHost, path: string): AgentFile | undefined {
  return host.file ? host.file(path) : host.files().find(file => file.path === path);
}

interface Ref {
  file: AgentFile;
  version?: string;
  complete?: boolean;
  range?: { from: number; to: number };
  allowedRange?: { from: number; to: number };
  next?: { from: number; to: number };
  coverage?: { from: number; to: number }[];
  total?: number;
  provided?: SelectionReference;
}
const encoder = new TextEncoder();
const limitBytes = 32768;
function preserveLineBreaks(markdown: string, previous: string): string {
  if (!markdown) return markdown;
  let end = previous.length;
  while (end > 0 && " \t\r\n".includes(previous.charAt(end - 1))) end--;
  const trailing = previous.slice(end);
  const firstBreak = trailing.search(/\r?\n/);
  return firstBreak === -1 ? markdown : markdown + trailing.slice(firstBreak);
}
function list(value: unknown, maximum = 16): unknown[] { if (!Array.isArray(value) || !value.length || value.length > maximum) throw Error("Choose a bounded set of notes."); return value; }
/** The model only requests typed work. Scope, source versions and recovery are enforced locally. */
export class VaultAgent {
  private currentJournal: WorkJournal = { id: crypto.randomUUID(), createdAt: Date.now(), status: "running", operations: [] };
  readonly journals: WorkJournal[] = [this.currentJournal];
  get journal(): WorkJournal { return this.currentJournal; }
  get operations(): JournalOp[] { return this.journals.flatMap(journal => journal.operations); }
  get readCoverage(): ReadCoverage[] {
    return [...this.refs.values()].flatMap(ref => ref.total !== undefined ? [{
      path: ref.file.path, selection: !!ref.allowedRange,
      read: ref.coverage?.reduce((sum, part) => sum + part.to - part.from, 0) ?? 0, total: ref.total,
    }] : []).slice(-24);
  }
  readonly sent: { title: string; path: string; bytes: number }[] = [];
  readonly pendingTrash: { reference: string; title: string; path: string; version: string }[] = [];
  private refs = new Map<string, Ref>();
  private createdNotes = new Map<object, string>();
  private editedNotes = new Set<object>();
  private next = 2;
  private sources: WebSource[] = [];
  private generated = new Map<string, GeneratedFile>();
  private savedImages = new Set<string>();
  research(sources: WebSource[], files: GeneratedFile[]): void { this.sources = sourceList(sources); for (const file of readGeneratedFiles(files)) this.generated.set(file.id, file); }
  private markdown(value: string, original = "", inline = false, append = false): string {
    const images = new Set(this.savedImages);
    for (const match of original.matchAll(/!\[\[([^\]\n|#]+)\]\]/g)) {
      try { const path = generatedPath(match[1]); if (["png", "jpg", "jpeg", "webp"].includes(generatedExtension(path)) && validTaskPath(this.policy, path, true)) images.add(path); } catch { /* Preserve only safe existing local image paths. */ }
    }
    const sources = inline ? [] : this.sources.filter(source => !append || !original.includes(source.url));
    return safeNoteMarkdown(withSources(value, sources), images);
  }
  constructor(readonly host: AgentHost, readonly policy: TaskPolicy, private readonly current: () => boolean, private readonly reviewChanges?: ReviewVaultChanges) {
    const source = policy.sourcePath ? agentFileAt(host, policy.sourcePath) : undefined;
    // Folder and vault access work independently of the conversation's optional attachment.
    if (policy.readScope !== "current" && policy.sourcePath && (!source || !allowedPath(policy, source.path, "read"))) {
      this.policy = { ...policy, sourcePath: null, selection: undefined, selectionVersion: undefined };
    } else if (source) this.refs.set("N1", { file: source, allowedRange: policy.readScope === "current" ? policy.selection : undefined });
  }
  private guard() { if (!this.current()) throw Error("This task stopped or the vault changed. No further file action is allowed."); }
  private async review(changes: VaultChange[]): Promise<void> {
    this.guard();
    const decision = await this.reviewChanges?.(changes);
    this.guard();
    if (decision !== "approve") throw new VaultReviewInterrupted(decision === "superseded" ? "superseded" : "declined");
  }
  private async verifyReviewedNote(ref: Ref, before: string, action: "edit" | "organize"): Promise<void> {
    this.guard();
    const text = await this.host.read(ref.file);
    this.guard();
    if (text !== before || !this.allowedRef(ref, action)) throw new VaultReviewInterrupted("stale");
  }
  private async createFolders(folders: string[]): Promise<string[]> {
    if (!folders.length) return [];
    if (folders.some(path => !allowedPath(this.policy, path, "create", true))) throw Error("A parent folder is outside the permitted output folder.");
    await this.reserveOperations(folders.length);
    const created = [];
    for (const path of folders) {
      this.guard();
      const op: JournalOp = { kind: "folder", path, beforeHash: "", afterHash: "", previousHash: "", status: "pending" };
      this.journal.operations.push(op);
      await this.host.persist(this.journal);
      this.guard();
      if (await this.host.folder(path)) { op.status = "done"; created.push(path); }
      else this.journal.operations.pop();
      await this.host.persist(this.journal);
    }
    return created;
  }
  private async reserveOperations(count: number): Promise<void> {
    this.guard(); if (count < 1 || count > MAX_JOURNAL_OPERATIONS) throw Error("This action exceeds one recovery segment.");
    if (this.journal.operations.length + count <= MAX_JOURNAL_OPERATIONS) return;
    this.journal.status = this.journal.operations.some(op => op.status === "pending") ? "interrupted" : "complete";
    await this.host.persist(this.journal); this.guard();
    this.currentJournal = { id: crypto.randomUUID(), createdAt: Math.max(Date.now(), this.journal.createdAt + 1), status: "running", operations: [] }; this.journals.push(this.currentJournal);
    await this.host.persist(this.currentJournal); this.guard();
  }
  private ref(reference: unknown): Ref { const r = this.refs.get(textField(reference)); if (!r) throw Error("Read a reference returned by this task's search first."); return r; }
  private allowedRef(ref: Ref, action: "read" | "edit" | "organize"): boolean {
    if (action === "read" && ref.provided) return validTaskPath(this.policy, ref.file.path);
    if (ref.provided?.quote && action !== "read") return false;
    if (allowedPath(this.policy, ref.file.path, action)) return true;
    if (this.policy.writeScope !== "new" || this.createdNotes.get(ref.file.identity) !== ref.file.path || !allowedPath(this.policy, ref.file.path, "create")) return false;
    return action !== "organize" || this.policy.mode === "organize" || this.policy.mode === "all";
  }
  hasUneditedWritableNote(): boolean {
    const ref = this.refs.get("N1");
    if (!ref || this.editedNotes.has(ref.file.identity) || !this.allowedRef(ref, "read") || !this.allowedRef(ref, "edit")) return false;
    return this.host.isCurrentNote ? this.host.isCurrentNote(ref.file) : agentFileAt(this.host, ref.file.path)?.identity === ref.file.identity;
  }
  private reference(file: AgentFile): string {
    for (const [id, ref] of this.refs) if (!ref.provided && ref.file.identity === file.identity && ref.file.path === file.path) return id;
    const id = `N${this.next++}`; this.refs.set(id, { file }); return id;
  }
  private async read(ref: Ref): Promise<string> {
    this.guard(); if (!this.allowedRef(ref, "read")) throw Error("This note is outside the permitted data scope.");
    const text = await this.host.read(ref.file); this.guard();
    if (text === null) {
      if (ref.provided) throw new InputIssue("referenceMissing");
      if (ref.file.path === this.policy.sourcePath) throw new InputIssue("sourceMissing");
      throw Error("The note was renamed, deleted or replaced.");
    }
    return text;
  }
  async addReference(reference: SelectionReference) {
    this.guard();
    if (!validTaskPath(this.policy, reference.path)) throw new InputIssue("referenceExcluded");
    const file = agentFileAt(this.host, reference.path);
    if (!file) throw new InputIssue("referenceMissing");
    const id = `S${this.next++}`;
    const range = reference.quote ? { from: 0, to: reference.quote.length } : { from: reference.from, to: reference.to };
    const ref: Ref = { file, provided: { ...reference }, allowedRange: range };
    this.refs.set(id, ref);
    try {
      const excerpt = await this.excerpt(ref);
      if (!this.allowedRef({ file }, "read")) return excerpt;
      const note = this.reference(file);
      return this.refs.get(note)?.allowedRange ? excerpt : { ...excerpt, note_reference: note };
    }
    catch (error) {
      this.refs.delete(id);
      if (error instanceof InputIssue && error.kind === "credential") throw new InputIssue("referenceCredential");
      throw error;
    }
  }
  private async excerpt(ref: Ref, fromLine = 1, throughLine = 0, cursor?: number, expectedVersion?: string, initialNote = false) {
    const document = await this.read(ref), version = await inputDigest(document), original = ref.provided?.quote ?? document;
    if (ref.provided) await selectionText(ref.provided, document, version);
    this.guard();
    if (expectedVersion && version !== expectedVersion) throw Error("The note changed. Read its current version before continuing.");
    if (ref.version !== version) { ref.coverage = []; ref.next = undefined; }
    if (!Number.isInteger(fromLine) || !Number.isInteger(throughLine) || fromLine < 1 || throughLine < 0) throw Error("Use positive line numbers, or zero through_line for a bounded first excerpt.");
    let from = 0, to = original.length;
    if (ref.allowedRange) {
      if (!ref.provided && this.policy.selectionVersion && version !== this.policy.selectionVersion) throw Error("The selected note changed. Select the text again before starting this task.");
      ({ from, to } = ref.allowedRange);
      if (from < 0 || to < from || to > original.length) throw Error("The original selection is no longer available.");
    }
    if (fromLine !== 1 || throughLine !== 0) {
      const lines = original.split("\n"), start = Math.min(fromLine - 1, lines.length), end = throughLine ? Math.min(throughLine, lines.length) : lines.length;
      if (end < start) throw Error("The line range is reversed.");
      from = Math.max(from, lines.slice(0, start).reduce((n, line) => n + line.length + 1, 0));
      to = Math.min(to, lines.slice(0, end).reduce((n, line) => n + line.length + 1, 0));
      if (from > to) throw Error("The requested lines are outside this reference.");
    }
    if (cursor !== undefined) {
      if (!Number.isSafeInteger(cursor) || cursor !== ref.next?.from || cursor < from || cursor >= to) throw Error("Use the next_cursor returned by the last read.");
      from = cursor;
      to = ref.next.to;
    }
    const rangeEnd = to;
    const maximum = initialNote && rangeEnd - from > limitBytes ? 8 * 1024 : limitBytes;
    const candidate = original.slice(from, Math.min(rangeEnd, from + maximum + 1));
    const encoded = encoder.encodeInto(candidate, new Uint8Array(maximum));
    to = from + encoded.read;
    const text = original.slice(from, to);
    // Catch credentials spanning a page boundary without inspecting outside the
    // deliberately selected passage.
    const guardFrom = Math.max(ref.allowedRange?.from ?? 0, from - 256);
    const guardTo = Math.min(ref.allowedRange?.to ?? original.length, to + 256);
    safeOutbound(ref.file.title + "\n" + original.slice(guardFrom, guardTo));
    ref.version = version; ref.range = { from, to };
    ref.next = to < rangeEnd ? { from: to, to: rangeEnd } : undefined;
    const coverage: { from: number; to: number }[] = [];
    for (const part of [...ref.coverage ?? [], { from, to }].sort((a, b) => a.from - b.from)) {
      const previous = coverage.at(-1);
      if (previous && part.from <= previous.to) previous.to = Math.max(previous.to, part.to);
      else coverage.push({ ...part });
    }
    ref.coverage = coverage;
    ref.total = ref.allowedRange ? ref.allowedRange.to - ref.allowedRange.from : original.length;
    ref.complete = coverage.length === 1 && coverage[0].from === 0 && coverage[0].to === original.length;
    const readCharacters = coverage.reduce((sum, part) => sum + part.to - part.from, 0);
    this.sent.push({ title: ref.file.title, path: ref.file.path, bytes: encoder.encode(text).length });
    const id = [...this.refs].find(([, item]) => item === ref)?.[0] ?? this.reference(ref.file);
    return { reference: id, title: ref.file.title, path: ref.file.path, version, text, from_line: original.slice(0, from).split("\n").length,
      through_line: original.slice(0, Math.max(from, to - 1)).split("\n").length, total_lines: original.split("\n").length, partial: !ref.complete, selection_only: !!ref.allowedRange,
      ...(ref.provided ? { purpose: "User-selected reference. Access settings determine permitted note reads and edits.", quoted_text: !!ref.provided.quote } : {}),
      next_cursor: ref.next?.from ?? null, read_characters: readCharacters, total_characters: ref.total };
  }
  async initialContext(deferNoteRead = false): Promise<unknown> {
    const source = this.refs.get("N1");
    if (this.policy.sourcePath && !source) throw new InputIssue("sourceMissing");
    if (source && !this.allowedRef(source, "read")) throw new InputIssue("sourceExcluded");
    if (source && (deferNoteRead || [...this.refs.values()].some(ref => ref.provided && ref.file.identity === source.file.identity && ref.file.path === source.file.path)))
      return { reference: "N1", path: source.file.path, title: source.file.title, note: "Read N1 as needed within Access settings. The note body has not been included automatically." };
    if (source) return await this.excerpt(source, 1, 0, undefined, undefined, true);
    const search = this.policy.readScope === "current" ? "" : "Use search_notes to locate requested notes in the selected data scope. ";
    const write = this.policy.writeScope === "current" ?
      "Current note has no writable target. The user must attach a note or explicitly choose New documents before creating notes." :
      "Only the selected write target grants changes.";
    return { source: "No existing note is attached.", write_target: this.policy.writeScope, note: search + write };
  }
  async finish(): Promise<void> { this.journal.status = "complete"; if (this.journal.operations.length) await this.host.persist(this.journal); }
  private async prepareEdit(file: AgentFile, before: string, afterHash: string): Promise<JournalOp> {
    this.guard(); const beforeHash = await inputDigest(before); this.guard();
    let op = this.journal.operations.find(op => ["edit", "create"].includes(op.kind) && op.path === file.path && op.status !== "undone");
    if (!op) { const backup = await this.host.backup(file.path, before); this.guard(); op = { kind: "edit", path: file.path, backup, beforeHash, afterHash, previousHash: beforeHash, status: "pending" }; this.journal.operations.push(op); }
    else { op.previousHash = beforeHash; op.afterHash = afterHash; op.status = "pending"; }
    await this.host.persist(this.journal); this.guard(); return op;
  }
  /** Local additions are sanitized before insertion. Do not transform untouched Markdown. */
  async applyInsertion(file: AgentFile, before: string, after: string, link?: AgentFile): Promise<void> {
    this.guard();
    const ref = { file };
    if (!this.reviewChanges || !this.allowedRef(ref, "read") || !this.allowedRef(ref, "edit"))
      throw Error("Check the write target in Access.");
    await this.verifyReviewedNote(ref, before, "edit");
    await this.review([{ kind: link ? "replace" : "append", path: file.path, before, after }]);
    await this.verifyReviewedNote(ref, before, "edit");
    if (link && (!allowedPath(this.policy, link.path, "read") || agentFileAt(this.host, link.path)?.identity !== link.identity))
      throw new VaultReviewInterrupted("stale");
    const op = await this.prepareEdit(file, before, await inputDigest(after));
    this.guard();
    await this.host.replace(file, before, after);
    op.status = "done";
    await this.host.persist(this.journal);
  }

  /** Bind an exact, locally displayed snapshot. Never exposed as an AI tool. */
  async bindPreview(file: AgentFile, snapshot: string, range?: { from: number; to: number }): Promise<{ reference: string; version: string }> {
    this.guard();
    if (!this.reviewChanges || !allowedPath(this.policy, file.path, "read") || agentFileAt(this.host, file.path)?.identity !== file.identity)
      throw Error("The note is unavailable for review.");
    const reference = this.reference(file), ref = this.ref(reference);
    if (ref.allowedRange && (!range || ref.allowedRange.from !== range.from || ref.allowedRange.to !== range.to))
      throw Error("The selection has changed.");
    if (range && (range.from < 0 || range.to <= range.from || range.to > snapshot.length)) throw Error("Invalid selection.");
    const version = await inputDigest(snapshot);
    if (await this.read(ref) !== snapshot) throw new VaultReviewInterrupted("stale");
    ref.version = version;
    ref.complete = !range;
    ref.range = ref.allowedRange = range;
    return { reference, version };
  }
  async execute(name: string, args: unknown): Promise<unknown> {
    this.guard(); if (!agentTools(this.policy.mode, this.policy.writeScope).some(tool => tool.name === name)) throw Error("That action is not enabled for this task's mode and write target.");
    if (name === "search_notes") {
      closedObject(args, ["query", "limit", "offset"]); const terms = noteTerms(textField(args.query, 4000)); const count = Number(args.limit), offset = Number(args.offset);
      if (!Number.isInteger(count) || count < 1 || count > 32) throw Error("Search returns 1–32 note references.");
      if (!Number.isSafeInteger(offset) || offset < 0) throw Error("Use the returned bounded search offset.");
      const scope = this.policy.readScope;
      const source = scope === "current" && this.policy.sourcePath ? agentFileAt(this.host, this.policy.sourcePath) : undefined;
      const files = scope === "current" ? (source ? [source] : []) : this.host.files(scope === "folder" ? this.policy.folder : undefined);
      const allowed = files.filter(file => this.allowedRef({ file }, "read"));
      if (this.policy.writeScope === "new") {
        const paths = new Set(allowed.map(file => file.path));
        for (const [identity, path] of this.createdNotes) {
          if (paths.has(path)) continue;
          const file = agentFileAt(this.host, path);
          if (file?.identity === identity && this.allowedRef({ file }, "read")) allowed.push(file);
        }
      }
      const candidates = allowed.map(file => ({ file, score: rankNote(file.title, terms) * 10 })).sort((a, b) => b.score - a.score).slice(offset, offset + 32);
      const hits = []; let scanned = 0;
      for (const item of candidates) {
        this.guard(); if (!terms.length && !item.score && item.file.path !== this.policy.sourcePath) continue;
        let score = item.score;
        if (terms.length && item.file.size <= 131072) { const text = await this.host.read(item.file); this.guard(); scanned++; if (text !== null) score += rankNote(text.slice(0, 32768), terms); }
        if (!score && item.file.path !== this.policy.sourcePath) continue;
        safeOutbound(item.file.title + "\n" + item.file.path); hits.push({ reference: this.reference(item.file), title: item.file.title, path: item.file.path, score });
      }
      return { notes: hits.sort((a, b) => b.score - a.score).slice(0, count), inspected: candidates.length, content_scanned: scanned, permitted_total: allowed.length, partial: allowed.length > offset + candidates.length, next_offset: offset + candidates.length < allowed.length ? offset + candidates.length : null };
    }
    if (name === "read_notes") {
      closedObject(args, ["notes"]); const output = [];
      for (const item of list(args.notes, 4)) { closedObject(item, ["reference", "from_line", "through_line"]); output.push(await this.excerpt(this.ref(item.reference), Number(item.from_line), Number(item.through_line))); }
      return { notes: output };
    }
    if (name === "read_next") {
      closedObject(args, ["reference", "version", "cursor"]);
      return { notes: [await this.excerpt(this.ref(args.reference), 1, 0, Number(args.cursor), textField(args.version))] };
    }
    if (name === "read_outline") {
      closedObject(args, ["reference"]);
      const ref = this.ref(args.reference), text = await this.read(ref);
      const visible = ref.provided ? await selectionText(ref.provided, text) : ref.allowedRange ? text.slice(ref.allowedRange.from, ref.allowedRange.to) : text;
      this.guard();
      const firstLine = ref.allowedRange && !ref.provided?.quote ? text.slice(0, ref.allowedRange.from).split("\n").length : 1;
      const headings = []; let fence = false;
      const lines = visible.split("\n");
      for (const [index, line] of lines.entries()) { if (/^\s*(`{3,}|~{3,})/.test(line)) fence = !fence; if (!fence && /^#{1,6} /.test(line)) headings.push({ line: firstLine + index, text: line.slice(0, 180) }); }
      safeOutbound(JSON.stringify(headings)); return { title: ref.file.title, headings: headings.slice(0, 200), from_line: firstLine, total_lines: lines.length, selection_only: !!ref.allowedRange, partial: headings.length > 200 };
    }
    if (name === "apply_changes") {
      closedObject(args, ["changes"]); const plans = [], seen = new Set<string>();
      for (const change of list(args.changes)) {
        closedObject(change, ["reference", "version", "action", "markdown"]); const ref = this.ref(change.reference), before = await this.read(ref);
        if (!this.allowedRef(ref, "edit")) throw Error("This note is outside the permitted edit scope.");
        if (seen.has(ref.file.path)) throw Error("Use one change per note in a batch."); seen.add(ref.file.path);
        if (!ref.version || change.version !== ref.version || await inputDigest(before) !== ref.version) throw Error("The note changed. Read its new version before editing.");
        const markdown = this.markdown(textField(change.markdown, 4 * 1024 * 1024), before, change.action === "replace_selection", change.action === "append"); let after: string;
        if (change.action === "replace" && ref.complete) after = preserveLineBreaks(markdown, before);
        else if (change.action === "append" && !ref.allowedRange) after = before + (before.endsWith("\n\n") || !before ? "" : before.endsWith("\n") ? "\n" : "\n\n") + markdown + "\n";
        else if (change.action === "replace_selection" && ref.range) {
          const { from, to } = ref.range;
          after = before.slice(0, from) + preserveLineBreaks(markdown, before.slice(from, to)) + before.slice(to);
        }
        else throw Error("Read the complete note before replacing it, or replace only the reviewed selection.");
        const kind = change.action === "append" ? "append" : change.action === "replace" ? "replace" : "selection";
        plans.push({ ref, before, after, kind, hash: await inputDigest(after) } as const);
      }
      if (this.reviewChanges) {
        await this.review(plans.map(({ ref, before, after, kind }) => ({ kind, path: ref.file.path, before, after })));
        for (const plan of plans) await this.verifyReviewedNote(plan.ref, plan.before, "edit");
      }
      await this.reserveOperations(plans.length); const ops = []; for (const plan of plans) ops.push(await this.prepareEdit(plan.ref.file, plan.before, plan.hash));
      for (const [index, plan] of plans.entries()) {
        this.guard(); await this.host.replace(plan.ref.file, plan.before, plan.after); this.editedNotes.add(plan.ref.file.identity);
        if (plan.ref.allowedRange) {
          plan.ref.allowedRange = { from: plan.ref.allowedRange.from, to: plan.ref.allowedRange.to + plan.after.length - plan.before.length };
          if (plan.ref.provided) plan.ref.provided = { ...plan.ref.provided, ...plan.ref.allowedRange, version: plan.hash };
          else { this.policy.selection = { ...plan.ref.allowedRange }; this.policy.selectionVersion = plan.hash; }
        }
        // The saved version must be read again before another edit.
        plan.ref.complete = false; plan.ref.range = undefined; plan.ref.next = undefined;
        ops[index].status = "done"; await this.host.persist(this.journal);
      }
      return { status: "applied", notes: plans.map(plan => ({ reference: this.reference(plan.ref.file), path: plan.ref.file.path, version: plan.hash })), undo_available: true };
    }
    if (name === "create_note") {
      closedObject(args, ["path", "markdown"]); const path = vaultPath(textField(args.path));
      if (!allowedPath(this.policy, path, "create")) throw Error("Create the note inside the permitted output folder.");
      if (agentFileAt(this.host, path)) throw Error("That filename already exists. Choose another name.");
      const markdown = this.markdown(textField(args.markdown, 4 * 1024 * 1024)); const hash = await inputDigest(markdown);
      if (this.reviewChanges) {
        await this.review([{ kind: "create", path, after: markdown }]);
        if (agentFileAt(this.host, path)) throw new VaultReviewInterrupted("stale");
      }
      await this.reserveOperations(1);
      const op: JournalOp = { kind: "create", path, beforeHash: "", afterHash: hash, previousHash: "", status: "pending" }; this.journal.operations.push(op); await this.host.persist(this.journal); this.guard();
      const file = await this.host.create(path, markdown); this.createdNotes.set(file.identity, path); op.status = "done"; await this.host.persist(this.journal); const ref = this.reference(file); this.refs.get(ref)!.version = hash;
      return { status: "created", reference: ref, path, version: hash, undo_available: true };
    }
    if (name === "save_generated_file") {
      closedObject(args, ["reference", "path"]); const file = this.generated.get(textField(args.reference)), path = generatedPath(textField(args.path));
      if (!file || !this.host.createAsset || !this.host.assetHash) throw Error("Choose a generated-file reference returned by this task.");
      if (generatedExtension(path) !== file.extension || !allowedPath(this.policy, path, "create", true)) throw Error("Save this file with its original extension inside the permitted output folder.");
      if (await this.host.assetHash(path) !== null) throw Error("The destination already exists. Choose a new name.");
      const parent = path.slice(0, Math.max(0, path.lastIndexOf("/")));
      const folders = parent ? this.host.missingFolders?.(parent) ?? [] : [];
      if (this.reviewChanges) {
        await this.review([...folders.map(path => ({ kind: "folder", path } as const)), { kind: "asset", path, name: file.name, bytes: file.bytes }]);
        if (await this.host.assetHash(path) !== null) throw new VaultReviewInterrupted("stale");
      }
      await this.createFolders(folders);
      await this.reserveOperations(1); const op: JournalOp = { kind: "asset", path, beforeHash: "", afterHash: file.sha256, previousHash: "", status: "pending" };
      this.journal.operations.push(op); await this.host.persist(this.journal); this.guard(); await this.host.createAsset(file, path); this.guard();
      if (await this.host.assetHash(path) !== file.sha256) throw Error("The generated attachment could not be verified.");
      op.status = "done"; await this.host.persist(this.journal);
      if (["png", "jpg", "jpeg", "webp"].includes(file.extension)) this.savedImages.add(path);
      return { status: "saved", path, image_embed: this.savedImages.has(path) ? `![[${path}]]` : undefined, undo_available: true };
    }
    if (name === "update_properties") {
      closedObject(args, ["reference", "version", "properties"]); const ref = this.ref(args.reference), before = await this.read(ref);
      if (!this.allowedRef(ref, "edit") || ref.allowedRange) throw Error("Properties require the complete note's edit permission.");
      if (!ref.version || args.version !== ref.version || await inputDigest(before) !== ref.version) throw Error("Read the current note version first.");
      const values: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
      for (const item of list(args.properties, 32)) { closedObject(item, ["key", "value"]); const key = textField(item.key, 80); if (!key || ["__proto__", "constructor", "prototype"].includes(key)) throw Error("Invalid property name."); values[key] = JSON.parse(textField(item.value, 8192)) as unknown; }
      const after = this.host.renderProperties(before, values);
      const hash = await inputDigest(after);
      if (this.reviewChanges) {
        await this.review([{ kind: "properties", path: ref.file.path, before, after }]);
        await this.verifyReviewedNote(ref, before, "edit");
      }
      await this.reserveOperations(1);
      const op = await this.prepareEdit(ref.file, before, hash);
      await this.host.replace(ref.file, before, after);
      this.editedNotes.add(ref.file.identity);
      op.status = "done"; ref.version = hash; ref.complete = false;
      await this.host.persist(this.journal);
      return { status: "updated", reference: this.reference(ref.file), version: ref.version };
    }
    if (name === "rename_note") {
      closedObject(args, ["reference", "version", "path"]); const ref = this.ref(args.reference), before = await this.read(ref), path = vaultPath(textField(args.path));
      const sourceAction = this.policy.mode === "edit" ? "edit" : "organize";
      const parent = (value: string) => value.includes("/") ? value.slice(0, value.lastIndexOf("/")) : "";
      const sameFolder = parent(ref.file.path) === parent(path);
      // A rename keeps the same identity. Current note never grants a move or a new file.
      const destinationAllowed = this.policy.writeScope === "current" ? sameFolder && validTaskPath(this.policy, path) : this.policy.writeScope === "new" ? allowedPath(this.policy, path, "create") : allowedPath(this.policy, path, sourceAction);
      if (!this.allowedRef(ref, sourceAction) || !destinationAllowed || ref.allowedRange) throw Error("Document renaming must stay inside the permitted change scope and requires the complete note.");
      if (this.policy.mode === "edit" && !sameFolder) throw Error("Write and edit can rename this document in its current folder. Choose an organizing mode explicitly to move it to another folder.");
      if (!ref.version || args.version !== ref.version || await inputDigest(before) !== ref.version) throw Error("Read the current note version first.");
      // Recovery copies intentionally retain the paths and links from the time they were saved.
      const permittedBacklink = (path: string, action: "read" | "edit") => { const file = agentFileAt(this.host, path); return !!file && this.allowedRef({ file }, action); };
      const checkBacklinks = () => {
        const affected = this.host.affected(ref.file.path).filter(item => item !== ref.file.path && !RECOVERY_BACKUP_PATH.test(item));
        if (affected.some(item => !permittedBacklink(item, "edit"))) throw Error("A linked note is outside the allowed edit scope. Include it in the scope before renaming.");
        return affected;
      };
      let affected = checkBacklinks();
      const confirmBacklinkScope = () => {
        try { affected = checkBacklinks(); } catch { throw new VaultReviewInterrupted("stale"); }
      };
      if (this.reviewChanges) {
        await this.review([{ kind: "rename", path: ref.file.path, target: path }]);
        await this.verifyReviewedNote(ref, before, sourceAction);
        if (agentFileAt(this.host, path)) throw new VaultReviewInterrupted("stale");
        confirmBacklinkScope();
      }
      await this.reserveOperations(1);
      const oldPath = ref.file.path, op: JournalOp = { kind: "rename", path: oldPath, target: path, beforeHash: ref.version, afterHash: ref.version, previousHash: ref.version, status: "pending" };
      this.journal.operations.push(op);
      await this.host.persist(this.journal);
      this.guard();
      try { await this.host.rename(ref.file, path, before, this.reviewChanges ? confirmBacklinkScope : undefined); }
      catch (error) {
        if (error instanceof VaultReviewInterrupted && error.reason === "stale") {
          this.journal.operations.pop();
          await this.host.persist(this.journal);
        }
        throw error;
      }
      op.status = "done";
      if (this.createdNotes.get(ref.file.identity) === oldPath) this.createdNotes.set(ref.file.identity, path);
      if (this.policy.sourcePath === oldPath) this.policy.sourcePath = path;
      ref.version = await inputDigest(await this.read(ref)); await this.host.persist(this.journal); return { status: "renamed", reference: this.reference(ref.file), path, version: ref.version, links_to_review: affected.filter(item => permittedBacklink(item, "read")), meaning: "The filename and document/tab title changed. Body headings are separate. Links are not changed automatically; review only permitted backlink notes." };
    }
    if (name === "create_folder") {
      closedObject(args, ["path"]); const path = vaultPath(textField(args.path), true); if (!allowedPath(this.policy, path, "create", true)) throw Error("The folder is outside the permitted output folder.");
      const folders = this.host.missingFolders?.(path) ?? [path];
      if (this.reviewChanges && folders.length) await this.review(folders.map(path => ({ kind: "folder", path })));
      const created = await this.createFolders(folders);
      return { status: created.includes(path) ? "created" : "existing", path };
    }
    if (name === "propose_trash") {
      closedObject(args, ["references"]);
      const proposals = new Map(this.pendingTrash.map(item => [item.path, item]));
      for (const value of list(args.references)) {
        const ref = this.ref(value), before = await this.read(ref);
        if (!this.allowedRef(ref, "organize") || ref.allowedRange) throw Error("This note cannot be proposed for Trash in the current scope.");
        proposals.set(ref.file.path, { reference: textField(value), title: ref.file.title, path: ref.file.path, version: await inputDigest(before) });
      }
      this.guard();
      this.pendingTrash.splice(0, this.pendingTrash.length, ...proposals.values());
      return { status: "awaiting_user_choice", notes: this.pendingTrash.map(item => ({ reference: item.reference, title: item.title })) };
    }
    throw Error("Unknown workspace tool.");
  }
  async confirmTrash(): Promise<void> {
    this.guard();
    while (this.pendingTrash.length) {
      const item = this.pendingTrash[0];
      const ref = this.ref(item.reference);
      const before = await this.host.read(ref.file);
      this.guard();
      if (before === null || ref.file.path !== item.path || !this.allowedRef(ref, "read") || !this.allowedRef(ref, "organize") || ref.allowedRange || await inputDigest(before) !== item.version) {
        this.pendingTrash.shift();
        throw Error("A note changed. Its Trash proposal was removed. Ask for a new proposal to review it again.");
      }
      await this.reserveOperations(1);
      const backup = await this.host.backup(item.path, before);
      const op: JournalOp = { kind: "trash", path: item.path, backup, beforeHash: item.version, afterHash: "", previousHash: item.version, status: "pending" };
      this.journal.operations.push(op);
      await this.host.persist(this.journal);
      this.guard();
      try { await this.host.trash(ref.file, before); }
      catch (error) {
        if (error instanceof VaultReviewInterrupted && error.reason === "stale") {
          this.pendingTrash.shift();
          this.journal.operations.pop();
          await this.host.persist(this.journal);
        }
        throw error;
      }
      op.status = "done";
      this.pendingTrash.shift();
      await this.host.persist(this.journal);
    }
  }
  async undo(journal: WorkJournal = this.journal): Promise<{ restored: number; kept: number }> {
    this.guard(); validateJournal(journal); let restored = 0, kept = 0;
    for (const op of [...journal.operations].reverse()) {
      if (op.status === "undone" || op.kind === "folder") continue;
      if (op.status === "pending" && op.kind !== "edit") { kept++; continue; }
      try {
        if (op.kind === "asset") {
          generatedPath(op.path); if (!this.host.trashAsset || !op.afterHash) throw Error("Attachment recovery is unavailable.");
          this.guard(); await this.host.trashAsset(op.path, op.afterHash); op.status = "undone"; restored++; await this.host.persist(journal); continue;
        }
        const path = op.kind === "rename" ? op.target! : op.path; vaultPath(path); const file = agentFileAt(this.host, path);
        const original = op.backup ? await this.host.readBackup(op.backup) : null;
        if (original !== null && await inputDigest(original) !== op.beforeHash) throw Error("The backup changed. Existing notes are kept.");
        if (op.kind === "trash") { if (file || original === null) throw Error("A new file occupies this name."); await this.host.create(op.path, original); }
        else {
          if (!file) throw Error("The file no longer exists."); const current = await this.host.read(file); if (current === null) throw Error("File changed"); const hash = await inputDigest(current);
          if (hash === op.beforeHash && op.kind === "edit") { op.status = "undone"; continue; }
          if (!op.afterHash || hash !== op.afterHash && hash !== op.previousHash) throw Error("Newer edits are kept.");
          this.guard();
          if (op.kind === "create") await this.host.trash(file);
          else if (op.kind === "rename") { if (agentFileAt(this.host, op.path)) throw Error("The old name is occupied."); await this.host.rename(file, op.path, current); if (this.policy.sourcePath === op.target) this.policy.sourcePath = op.path; }
          else { if (original === null) throw Error("No original backup"); await this.host.replace(file, current, original); }
        }
        op.status = "undone"; restored++;
      } catch { kept++; }
      await this.host.persist(journal);
    }
    journal.status = kept ? "interrupted" : "undone"; await this.host.persist(journal); return { restored, kept };
  }
}
