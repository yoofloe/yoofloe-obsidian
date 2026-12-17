import { FuzzySuggestModal, Modal, Notice, Setting, TFile, TFolder, type App, type TAbstractFile } from "obsidian";
import { validTaskPath, type TaskPolicy } from "./agent-policy";
import { VaultFolderPicker } from "./folder-picker";
import { EmailFiles, type AttachmentCache, type PartialMailFolder } from "./eml-files";
import { binaryDigest } from "./generated-files";
import { messageKey, stampMail } from "./eml-identity";
import { EmailMatches, type MailMatch } from "./eml-matches";
import { DuplicateReview } from "./eml-duplicates-view";
import { planEmailRename } from "./eml-rename";
import { EmailOrganizer } from "./eml-batch-view";
import { planExistingExcel } from "./eml-existing-excel";
import { defaultFormat, type MailFormat } from "./eml-format";
import { EmailReformat } from "./eml-reformat-view";
import { inspectEmailFiles, retentionReasons, syncHint } from "./eml-status";
import { excelHint } from "./excel-failure";
import { MAX_FILES } from "./excel-preview";
import { verifyTablePages } from "./excel-pages";
import { OriginalReview } from "./eml-cleanup-view";

const KEY = "yoofloe-email-folder-v1";
const TRASH = "verified-vault-trash";
const DELETE = "review-after-sync-v2";
type Cleanup = "keep" | "trash" | "delete";
type MailOptions = { files: boolean; excel: boolean; cleanup: Cleanup; format: MailFormat; cleanupLogos?: boolean };
const textOnly = (): MailOptions => ({ files: false, excel: false, cleanup: "keep", format: defaultFormat() });
function readFormat(raw: unknown): MailFormat {
  const options = defaultFormat();
  if (raw && typeof raw === "object") {
    for (const key of Object.keys(options) as (keyof MailFormat)[]) {
      const value: unknown = (raw as Record<string, unknown>)[key];
      if (typeof value === "boolean") options[key] = value;
    }
  }
  return options;
}
const savedMode = (mode: Cleanup) => mode === "delete" ? DELETE : mode === "trash" ? TRASH : "keep";
const readMode = (mode: unknown): Cleanup => mode === DELETE || mode === "verified-permanent-delete-v1" ? "delete" : mode === TRASH ? "trash" : "keep";
const MAX_BYTES = 25 * 1024 * 1024;
const READY_MS = 3500;
const isEmail = (file: TAbstractFile): file is TFile => file instanceof TFile && /\.eml$/i.test(file.name);
const destination = (file: TFile) => file.path.slice(0, -4) + ".md";
type Question = { file: TFile; path: string; mtime: number; size: number; sha: string; match: MailMatch;
  files: boolean; excel: boolean; format: MailFormat; revision: number };
const folderPath = (folder: TFolder) => folder.isRoot() ? "" : folder.path;
const folderLabel = (folder: TFolder) => folderPath(folder) || "Vault root";

class EmailPicker extends FuzzySuggestModal<TFile> {
  constructor(app: App, private readonly files: TFile[], private readonly choose: (file: TFile) => void) {
    super(app);
    this.limit = 80;
    this.setPlaceholder("Find an .eml file in this vault…");
  }
  getItems(): TFile[] { return this.files; }
  getItemText(file: TFile): string { return file.path; }
  onChooseItem(file: TFile): void { this.choose(file); }
}

/** Local, explicit file import. No dependency on an AI workspace, provider or synced plugin settings. */
export class EmailImporter {
  readonly organizer: EmailOrganizer;
  private readonly vault;
  private readonly policy: TaskPolicy;
  private folder: TFolder | null = null;
  private folderCreated: number | null = null;
  private readonly pending = new Map<string, PartialMailFolder>();
  private readonly questions = new Map<string, Question>();
  private readonly matches: EmailMatches;
  private readonly assetCache: AttachmentCache = new WeakMap();
  private duplicates = 0;
  private reused = 0;
  private questionNotice?: Notice;
  private notifyReview = false;
  private options = textOnly();
  private revision = 0;
  private queued = new Map<TFile, number>();
  private timer?: number;
  private processing = false;
  private modal?: Modal;
  private failed = 0;
  private created = 0;
  private trashed = 0;
  private retained = 0;
  private readonly reasons = new Set<string>();
  private closed = false;

  constructor(private readonly app: App) {
    this.vault = app.vault;
    this.organizer = new EmailOrganizer(app, () => this.live);
    this.policy = { configDir: this.vault.configDir, sourcePath: null, folder: "", readScope: "current", writeScope: "current", mode: "ask", excluded: [] };
    this.matches = new EmailMatches(this.app, this.policy);
  }
  private get live() { return !this.closed && this.app.vault === this.vault; }
  private valid(file: TFile): boolean {
    return this.live && isEmail(file) && validTaskPath(this.policy, destination(file)) &&
      this.vault.getFileByPath(file.path) === file;
  }
  private validFolder(folder: TFolder): boolean {
    const path = folderPath(folder);
    return this.live && (path ? validTaskPath(this.policy, path, true) && this.vault.getFolderByPath(path) === folder : folder === this.vault.getRoot());
  }
  private async createdAt(folder: TFolder): Promise<number | null> {
    if (folder.isRoot()) return 0; // The vault itself owns this device's local setting.
    const stat = await this.vault.adapter.stat(folder.path).catch(() => null);
    return stat?.type === "folder" && Number.isFinite(stat.ctime) && stat.ctime > 0 ? stat.ctime : null;
  }
  async restore(): Promise<void> {
    if (!this.live) return;
    try {
      const saved: unknown = this.app.loadLocalStorage(KEY);
      if (!saved || typeof saved !== "object" || !("path" in saved) || typeof saved.path !== "string" ||
          !("created" in saved) || typeof saved.created !== "number") return;
      const path = saved.path, revision = this.revision;
      const folder = path ? this.vault.getFolderByPath(path) : this.vault.getRoot();
      const created = folder && this.validFolder(folder) ? await this.createdAt(folder) : null;
      if (!this.live || revision !== this.revision) return;
      if (folder && folderPath(folder) === path && this.validFolder(folder) && created === saved.created) {
        const files = "files" in saved && saved.files === true;
        const excel = "excel" in saved && saved.excel === true;
        const format = readFormat("format" in saved ? saved.format : undefined);
        const cleanup = files && "cleanup" in saved ? readMode(saved.cleanup) : "keep";
        const cleanupLogos = format.hideLogos && cleanup === "trash" && "cleanupLogos" in saved && saved.cleanupLogos === true;
        this.watch(folder, { files, excel, format, cleanup, cleanupLogos }, created);
      }
      else {
        await this.setFolder(null);
        new Notice("Email folder changed or unavailable. Choose a folder again in Yoofloe settings.");
      }
    } catch { new Notice("Could not restore the email folder on this device."); }
  }
  private async setFolder(folder: TFolder | null, settings: MailOptions = textOnly()): Promise<void> {
    if (!this.live || folder && !this.validFolder(folder)) return;
    // Revoke the old policy and queued work before the first async storage operation.
    this.watch(null);
    const path = folder && folderPath(folder), revision = this.revision;
    const created = folder ? await this.createdAt(folder) : null;
    if (!this.live || revision !== this.revision || folder && (folderPath(folder) !== path || !this.validFolder(folder))) return;
    const files = settings.files === true, excel = settings.excel === true;
    const cleanup = files && (settings.cleanup === "trash" || settings.cleanup === "delete") ? settings.cleanup : "keep";
    const format = readFormat(settings.format);
    const cleanupLogos = cleanup === "trash" && format.hideLogos && settings.cleanupLogos === true;
    const value = folder && created !== null ? { path, created, files, excel, format, cleanupLogos, cleanup: savedMode(cleanup) } : null;
    try {
      this.app.saveLocalStorage(KEY, value);
      if (JSON.stringify(this.app.loadLocalStorage(KEY) ?? null) !== JSON.stringify(value)) throw Error();
    } catch {
      this.watch(null);
      try { this.app.saveLocalStorage(KEY, null); } catch { /* The warning below covers persistent storage. */ }
      new Notice("Email watching stopped. The new setting could not be saved. Check local storage before restarting.");
      return;
    }
    this.watch(folder, { files, excel, format, cleanup, cleanupLogos }, created);
    if (folder && !value) {
      new Notice("Folder creation time unavailable. Automatic email notes are on for this session only.");
      return;
    }
    new Notice(folder ? "Automatic email notes enabled on this device." : "Automatic email notes turned off.");
  }
  private cleanupAllowed(mode: Cleanup): boolean {
    if (!this.folder || !this.options.files || this.options.cleanup !== mode || mode !== "trash") return false;
    const saved: unknown = this.app.loadLocalStorage(KEY);
    if (this.folderCreated === null) return saved == null;
    return !!saved && typeof saved === "object" && "path" in saved && saved.path === folderPath(this.folder) &&
      "created" in saved && saved.created === this.folderCreated && "files" in saved && saved.files === true &&
      ("excel" in saved && saved.excel === true) === this.options.excel && "cleanup" in saved && saved.cleanup === savedMode(mode) &&
      ("cleanupLogos" in saved && saved.cleanupLogos === true) === !!this.options.cleanupLogos &&
      JSON.stringify(readFormat("format" in saved ? saved.format : undefined)) === JSON.stringify(this.options.format);
  }
  private watch(folder: TFolder | null, options = textOnly(), created: number | null = null): void {
    this.revision++;
    this.folder = folder;
    this.folderCreated = created;
    this.options = options;
    window.clearTimeout(this.timer);
    this.timer = undefined;
    this.queued.clear();
    this.questions.clear();
    this.reasons.clear();
    this.notifyReview = false;
    this.questionNotice?.hide();
    this.questionNotice = undefined;
    this.duplicates = this.reused = 0;
    this.created = this.failed = this.trashed = this.retained = 0;
    if (folder) for (const file of folder.children) {
      if (isEmail(file) && !this.matches.alreadyHandled(file)) this.changed(file);
    }
  }
  changed(file: TAbstractFile): void {
    if (file instanceof TFile && /\.md$/i.test(file.name)) { this.matches.invalidate(file); return; }
    if (!this.folder || !this.live) return;
    if (file === this.folder || file instanceof TFolder && this.folder.path.startsWith(file.path + "/")) {
      void this.setFolder(null);
      return;
    }
    if (file.parent !== this.folder || !isEmail(file) || !this.valid(file)) return;
    this.questions.delete(file.path);
    // Keep insertion order aligned with the most recent write, including a slow copy.
    this.queued.delete(file);
    this.queued.set(file, Date.now() + READY_MS);
    this.schedule();
  }
  private schedule(): void {
    if (!this.live || this.timer !== undefined || this.processing) return;
    const next = this.queued.entries().next().value;
    if (!next) {
      if (this.created || this.failed || this.duplicates) new Notice(`Email notes created · ${this.created}` +
        (this.duplicates ? ` · Exact duplicates skipped · ${this.duplicates}` : "") +
        (this.reused ? ` · Attachments reused · ${this.reused}` : "") +
        (this.trashed ? ` · Originals in vault trash · ${this.trashed}` : "") +
        (this.retained ? ` · Originals kept · ${this.retained}. ${[...this.reasons].join(". ")}. Choose Check email files for details.` : "") +
        (this.failed ? `. Could not import ${this.failed}. Choose Convert email to Markdown to retry individually.` : ""));
      this.duplicates = this.reused = this.created = this.failed = this.trashed = this.retained = 0;
      this.reasons.clear();
      if (this.questions.size && this.notifyReview) this.offerReview();
      return;
    }
    const [file, due] = next;
    this.timer = window.setTimeout(() => {
      this.timer = undefined;
      if (this.processing) return;
      if (this.queued.get(file) !== due) { this.schedule(); return; }
      this.queued.delete(file);
      if (!this.folder || file.parent !== this.folder || !this.valid(file)) { this.schedule(); return; }
      const revision = this.revision;
      this.processing = true;
      void this.convert(file, false).then(result => {
        if (revision !== this.revision) return;
        if (result === "created") this.created++;
        if (result === "failed") this.failed++;
      }).finally(() => { this.processing = false; this.schedule(); });
    }, Math.max(10, due - Date.now()));
  }

  private async convert(file: TFile, manual: boolean, to = destination(file), files = this.options.files, excel = this.options.excel,
    approved?: Question, format = approved?.format ?? this.options.format): Promise<"failed" | "skipped" | "created"> {
    const path = file.path, revision = this.revision;
    const cleanup = !manual && files ? this.options.cleanup : "keep";
    const { mtime, size } = file.stat;
    const current = () => this.valid(file) && file.path === path && file.stat.mtime === mtime && file.stat.size === size &&
      (!approved || approved.revision === this.revision && this.questions.get(path) === approved) &&
      (manual || revision === this.revision && !!this.folder && this.validFolder(this.folder) &&
        file.parent === this.folder && !this.queued.has(file));
    const problem = (message: string) => {
      if (manual && this.live) new Notice(message);
      return "failed" as const;
    };
    const exists = () => this.vault.getAbstractFileByPath(to) || this.vault.adapter.exists(to);
    const conflict = () => {
      if (manual && this.live) new Notice("A note with that name already exists. Rename the email or the note to keep both.");
      return "skipped" as const;
    };
    if (!current() || !validTaskPath(this.policy, to)) return problem("The email changed. Choose it again.");
    if (!size || size > MAX_BYTES) return problem("Choose a nonempty email up to 25 MiB.");
    try {
      const occupied = await exists();
      if (occupied && manual) return conflict();
      const before = await this.vault.adapter.stat(path);
      if (!before || before.type !== "file" || before.size !== size) return problem("The file is still changing. Wait for the copy to finish.");
      if (!manual && !occupied) {
        await new Promise<void>(resolve => window.setTimeout(resolve, 1500));
        if (!current()) return "skipped";
        const stable = await this.vault.adapter.stat(path);
        if (!stable || stable.type !== "file" || stable.mtime !== before.mtime || stable.size !== size) return "skipped";
      }
      const { emailPackage } = await import("./eml");
      if (!current()) return problem("The email changed. Choose it again.");
      const bytes = await this.vault.readBinary(file);
      if (!current() || bytes.byteLength !== size) return problem("Wait for the email to finish copying and try again.");
      const source = await binaryDigest(bytes);
      if (approved && source !== approved.sha) return problem("The email changed. Review it again.");
      const output = new EmailFiles(this.vault, current, this.pending);
      const result = await emailPackage(bytes,
        files ? subject => output.directory(path, subject, source) : undefined, cleanup !== "keep", excel, current, format,
        path.slice(0, path.lastIndexOf("/") + 1));
      const eligible = result.canTrash || result.verifiedContent && !result.previewPartial &&
        !!result.omittedLogos && !!this.options.cleanupLogos && format.hideLogos;
      const stamp = { source, id: await messageKey(result.messageId) };
      const reused = await output.reuse(result, this.assetCache);
      const markdown = stampMail(result.markdown, stamp);
      if (new TextEncoder().encode(markdown).byteLength > 2 * 1024 * 1024) return problem("The converted note is too large.");
      if (!approved && to === destination(file)) {
        // Only reconstruct an older presentation when the source digest already matches.
        // Excel output is independent of the body layout. Avoid a second workbook parse.
        let prior: string | null | undefined;
        const classic = async () => {
          if (prior !== undefined) return prior;
          if (!format.readable || result.omittedLogos || !current()) return null;
          const legacy = await emailPackage(bytes, files ? result.directory : undefined, false, false, current);
          const at = markdown.indexOf("\n## Excel tables\n");
          prior = legacy.skipped ? null : stampMail(output.linkedMarkdown(legacy.markdown), stamp) + (at < 0 ? "" : markdown.slice(at));
          return prior;
        };
        const match = await this.matches.find(file, stamp, markdown, to,
          !result.skipped && !result.omittedLogos && !result.previewPartial && output.allPresent(result.assets) &&
            (!result.pages.length || await verifyTablePages(this.vault, result.pages, current, false)), current,
          eligible && !occupied, classic);
        if (!current()) return "skipped";
        if (match?.exact && output.allPresent(result.assets)) {
          const saved = this.vault.getFileByPath(match.path);
          if (!saved) return problem("The saved note changed. Check the original email.");
          this.matches.remember(file, saved);
          this.questions.delete(path);
          if (manual) new Notice(`Already imported · ${match.path}. The original email is kept.`);
          else this.duplicates++;
          return "skipped";
        }
        if (match) {
          this.questions.set(path, { file, path, mtime, size, sha: source, match, files, excel, format, revision });
          this.notifyReview = true;
          return "skipped";
        }
      }
      if (!current()) return problem("The email changed. Choose it again.");
      const after = await this.vault.adapter.stat(path);
      if (!after || after.type !== "file" || after.size !== size || after.mtime !== before.mtime)
        return problem("The file is still changing. Wait for the copy to finish.");
      if (await exists()) return conflict();
      if (!current()) return problem("The email changed. Choose it again.");
      if (result.assets.length) {
        await output.save(result.directory, result.assets);
        if (await exists()) return conflict();
        output.assertReady();
      }
      if (result.pages.length) {
        if (!await verifyTablePages(this.vault, result.pages, current, true))
          return problem("Could not verify the table pages. The original email is kept.");
        if (await exists()) return conflict();
        output.assertReady();
      }
      const note = await this.vault.create(to, markdown);
      output.committed();
      await this.matches.created(note, markdown, stamp);
      if (current() && note.stat) this.matches.remember(file, note);
      if (current()) this.questions.delete(path);
      if (!manual) this.reused += reused;
      if (cleanup === "trash" && eligible && !result.skipped && current()) {
        try {
          await output.trashAfterVerification(file, bytes, note, to, markdown, result.assets, result.pages,
            () => this.cleanupAllowed(cleanup));
          if (revision === this.revision) this.trashed++;
        } catch {
          if (this.live) new Notice("Note saved. Could not confirm the original is in vault trash. Check the email and its files.");
        }
      } else {
        const reasons = retentionReasons(result, cleanup !== "keep");
        if (cleanup === "delete" && eligible) reasons.push("Waiting for copy verification and approval in Clean up original emails");
        if (manual && reasons.length) new Notice(reasons.join(". ") + ". Original email kept.");
        else if (reasons.length && revision === this.revision) {
          this.retained++;
          for (const reason of reasons) this.reasons.add(reason);
        }
      }
      if (manual && this.live) {
        try { await this.app.workspace.getLeaf("tab").openFile(note); }
        catch { new Notice("Email note created. Open it from the file explorer."); }
      }
      return "created";
    } catch {
      return problem("Could not finish the email import. Check the source, attachments and folder permissions. The original is kept.");
    }
  }

  private offerReview(): void {
    this.notifyReview = false;
    const doc = this.app.workspace?.containerEl?.ownerDocument;
    const text = this.questions.size + (this.questions.size === 1 ? " possible email duplicate. Original kept. " : " possible email duplicates. Originals kept. ");
    if (!doc) { new Notice(text + "Choose Review email duplicates."); return; }
    this.questionNotice?.hide();
    const message = doc.createDocumentFragment();
    message.createSpan({ text });
    message.createEl("button", { text: "Review", attr: { type: "button" } }).addEventListener("click", () => this.reviewDuplicates());
    this.questionNotice = new Notice(message, 15000);
  }
  private lock(): boolean {
    if (!this.live) return false;
    if (this.processing) { new Notice("Wait for the current email operation to finish."); return false; }
    this.processing = true;
    return true;
  }
  private release(): void { this.processing = false; this.schedule(); }
  private async decide(question: Question, separate: boolean): Promise<void> {
    const { file, path, size, mtime, revision, files, excel } = question;
    if (!this.lock()) return;
    try {
      if (this.questions.get(path) !== question || !this.valid(file) || file.path !== path ||
          file.stat.size !== size || file.stat.mtime !== mtime || revision !== this.revision) {
        new Notice("The email changed. Check the original and choose it again.");
        return;
      }
      if (!separate) { this.questions.delete(path); return; }
      const base = path.slice(0, -4);
      for (let n = 1; n <= 1000 && this.live && this.questions.get(path) === question; n++) {
        const to = base + (n === 1 ? "" : " (" + n + ")") + ".md";
        if (this.vault.getAbstractFileByPath(to) || await this.vault.adapter.exists(to, false)) continue;
        await this.convert(file, true, to, files, excel, question);
        return;
      }
      if (this.live) new Notice("Check the email name and select it again.");
    } finally { this.release(); }
  }
  reviewDuplicates(folder?: TFolder): void {
    if (!this.live) return;
    if (folder && !this.validFolder(folder)) { new Notice("Choose a regular vault folder."); return; }
    this.modal?.close();
    this.questionNotice?.hide();
    this.questionNotice = undefined;
    const choose = () => this.chooseFolder(picked => this.reviewDuplicates(picked));
    const pending = () => Array.from(this.questions.values()).filter(q => this.valid(q.file) && q.file.path === q.path)
      .map(q => ({ source: q.path, note: q.match.path, reason: q.match.reason, decide: (separate: boolean) => this.decide(q, separate) }));
    this.modal = new DuplicateReview(this.app, () => this.live, pending, choose, () => this.lock(), () => this.release(), folder);
    this.modal.open();
  }

  private dialog(title: string, lines: string[], choices: [string, () => void][], controls?: (body: HTMLElement) => void, destructive = false): void {
    if (!this.live) return;
    this.modal?.close();
    const modal = this.modal = new Modal(this.app);
    if (controls || choices.length > 2) modal.modalEl.addClass("y-ai-email-import");
    modal.setTitle(title);
    for (const text of lines) modal.contentEl.createEl("p", { cls: "y-ai-note-path", text });
    controls?.(modal.contentEl);
    const row = modal.contentEl.createDiv({ cls: "modal-button-container" });
    const cancel = row.createEl("button", { text: "Cancel", attr: { type: "button" } });
    cancel.addEventListener("click", () => modal.close());
    for (const [label, run] of choices) {
      const button = row.createEl("button", { text: label, attr: { type: "button" } });
      if (destructive) button.classList.add("mod-warning");
      button.addEventListener("click", () => { modal.close(); if (this.live) run(); }, { once: true });
    }
    if (!destructive) row.append(cancel);
    modal.open();
    if (destructive) cancel.focus();
  }
  private fileOptions(body: HTMLElement, options: MailOptions, automatic: boolean): void {
    let updateCleanup: (() => void) | undefined;
    const format = options.format;
    new Setting(body).setName("Improve readability").setDesc("Separate paragraphs, preserve line breaks and group addresses.")
      .addToggle(toggle => toggle.setValue(format.readable).onChange(enabled => { format.readable = enabled; details.hidden = !enabled; }));
    const details = body.createEl("details", { cls: "y-ai-email-detail" });
    details.hidden = !format.readable;
    details.createEl("summary", { text: "Formatting options" });
    for (const [key, label] of [["signatures", "Collapse signatures"], ["replies", "Collapse earlier messages"],
      ["lists", "Format repeated IDs and quantities"]] as const) {
      new Setting(details).setName(label)
        .addToggle(toggle => toggle.setValue(format[key]).onChange(enabled => { format[key] = enabled; }));
    }
    new Setting(body).setName("Excel tables in note")
      .setDesc("Export visible saved values. Large tables open in linked Markdown pages.")
      .addToggle(toggle => toggle.setValue(options.excel).onChange(enabled => { options.excel = enabled; }));
    new Setting(body).setName("Save attachments and inline images").setDesc("Excel originals require separate sync settings.")
      .addToggle(toggle => toggle.setValue(options.files).onChange(enabled => {
        options.files = enabled;
        logo.settingEl.hidden = !enabled;
        if (!enabled) options.cleanup = "keep";
        updateCleanup?.();
      }));
    const logo = new Setting(body).setName("Skip signature logos")
      .setDesc("Omit likely logos and social icons. Keep the original unless separately approved.")
      .addToggle(toggle => toggle.setValue(format.hideLogos).onChange(enabled => {
        format.hideLogos = enabled;
        updateCleanup?.();
      }));
    logo.settingEl.hidden = !options.files;
    const sync = body.createEl("details", { cls: "y-ai-email-detail" });
    sync.createEl("summary", { text: "Excel file missing on another device?" });
    sync.createEl("p", { text: syncHint });
    sync.createEl("p", { text: "For tables only, enable Excel tables in note on the importing device. To check for missing files, open the email note’s menu." });
    if (automatic) {
      body.addClass("y-ai-email-options");
      const setting = new Setting(body).setName("After automatic import");
      const withLogos = new Setting(body).setName("Allow trash after excluding logos")
        .setDesc("The removed graphics will exist only in the original email in trash.")
        .addToggle(toggle => toggle.setValue(!!options.cleanupLogos).onChange(enabled => { options.cleanupLogos = enabled; }));
      setting.settingEl.addClass("y-ai-email-cleanup");
      setting.addDropdown(select => {
        select.addOptions({ keep: "Keep original", trash: "Move to vault trash", delete: "Review after sync" });
        select.selectEl.setAttribute("aria-label", "After automatic import");
        updateCleanup = () => {
          select.setDisabled(!options.files).setValue(options.cleanup);
          withLogos.settingEl.hidden = !options.files || !format.hideLogos || options.cleanup !== "trash";
          setting.setDesc(!options.files ? "Enable attachment saving to choose how to handle originals." :
            options.cleanup === "delete" ? "Keep originals until another device verifies the copies and you approve permanent deletion." :
            options.cleanup === "trash" ? "Verified originals move to the vault’s .trash folder." : "The original .eml stays beside the note.");
        };
        updateCleanup();
        select.onChange(value => {
          options.cleanup = options.files && (value === "trash" || value === "delete") ? value : "keep";
          updateCleanup?.();
        });
      });
    }
  }
  private chooseFolder(choose: (folder: TFolder) => void): void {
    this.modal = new VaultFolderPicker(this.app, () => this.live, () => [], path => {
      const picked = path ? this.vault.getFolderByPath(path) : this.vault.getRoot();
      if (picked && this.validFolder(picked)) choose(picked);
    }, this.folder ? folderPath(this.folder) : "");
    this.modal.open();
  }
  cleanupMenu(folder?: TFolder, receiver = false): void {
    if (!this.live) return;
    if (!folder) { this.chooseFolder(picked => this.cleanupMenu(picked, receiver)); return; }
    if (!this.validFolder(folder)) { new Notice("Choose a regular email folder."); return; }
    this.modal?.close();
    const revision = this.revision;
    this.modal = new OriginalReview(this.app, folder, receiver, () => this.live && revision === this.revision,
      () => this.lock(), () => this.release());
    this.modal.open();
  }
  formatMenu(restore = false): void {
    const file = this.app.workspace.getActiveFile();
    const choices: [string, () => void][] = [["Choose folder", () => this.chooseFolder(folder => this.formatNotes(folder, restore))]];
    if (file?.extension === "md" && validTaskPath(this.policy, file.path)) {
      choices.unshift(["Current note", () => this.formatNotes(file, restore)]);
    }
    this.dialog(restore ? "Restore email formatting" : "Improve email formatting",
      [restore ? "Restore from the backup at the original path. Edited notes are skipped." :
        "Preview layout changes to saved email notes, even without the .eml. Only selected notes will change.",
      ...(choices.length > 1 && file ? [file.path] : [])], choices);
  }
  formatNotes(target: TFile | TFolder, restore = false): void {
    if (!this.live) return;
    this.modal?.close();
    this.modal = new EmailReformat(this.app, target, { ...this.options.format }, () => this.live,
      () => this.lock(), () => this.release(), restore);
    this.modal.open();
  }
  async checkFiles(file = this.app.workspace.getActiveFile()): Promise<void> {
    const report = file?.extension === "md" && await inspectEmailFiles(this.app, file, this.policy, () => this.live).catch(() => null);
    if (!this.live) return;
    if (!report || !file) { new Notice("Open a saved email note and run this check again."); return; }
    const choices: [string, () => void][] = [];
    if (report.canAdd) choices.push([report.retry ? "Retry Excel conversion" : "Add Excel tables", () => void this.addExcel(file)]);
    choices.push(["Import settings", () => this.configure()]);
    this.dialog("Email files on this device", report.lines, choices, body => body.addClass("y-ai-email-status"));
  }
  pick(): void {
    const files = this.vault.getFiles().filter(file => isEmail(file) && this.valid(file));
    if (!files.length) { new Notice("No .eml files found. Save an email in a regular folder in this vault."); return; }
    this.modal = new EmailPicker(this.app, files, file => this.confirmFile(file));
    this.modal.open();
  }
  async renameFolder(file: TFile): Promise<void> {
    if (!this.live || !validTaskPath(this.policy, file.path)) return;
    const plan = await planEmailRename(this.app, file, () => this.live).catch(() => null);
    if (!this.live) return;
    if (!plan) {
      new Notice("Check that the note is saved, all attachments have synced and no other note uses the folder.");
      return;
    }
    this.dialog("Rename email attachment folder?", [plan.from, "→ " + plan.to,
      `Update links to ${plan.count} file(s) in “${file.path}”. The original email is unchanged.`],
    [["Rename and update links", () => {
      void plan.apply().catch(() => "review").then(status => {
        if (this.live) new Notice(status === "ok" ? "Folder and links updated." :
          status === "stale" ? "The note or folder changed. Check the files and try again." :
            `Could not verify the rename. Check the note links and both locations: ${plan.from} → ${plan.to}`);
      });
    }]]);
  }
  confirmFile(file: TFile): void {
    if (!this.valid(file)) { new Notice("Choose an email in a regular vault folder."); return; }
    const path = file.path, { size, mtime } = file.stat;
    const options: MailOptions = { files: true, excel: true, cleanup: "keep", format: { ...this.options.format } };
    const existing = this.vault.getAbstractFileByPath(destination(file));
    const to = existing ? path.slice(0, -4) + " (email copy).md" : destination(file);
    this.dialog("Convert email to Markdown", [to, existing ? "The original note is kept. Create a separate copy with the selected options." :
      "Create a note beside the original. No AI or uploads. Manual imports always keep the email."],
      [["Create and open", () => {
        if (file.path !== path || file.stat.mtime !== mtime || file.stat.size !== size) { new Notice("The email changed. Choose it again."); return; }
        if (this.processing) { new Notice("Another email is being converted. Try again when it finishes."); return; }
        this.processing = true;
        void this.convert(file, true, to, options.files, options.excel, undefined, options.format).finally(() => this.release());
      }]], body => this.fileOptions(body, options, false));
  }
  async retryExcel(file = this.app.workspace.getActiveFile()): Promise<void> {
    if (file?.extension !== "md") { new Notice("Open a saved email note before converting its workbooks."); return; }
    return this.addExcel(file, true);
  }
  async addExcel(file: TFile, explain = false): Promise<void> {
    let cancelled = false;
    const plan = await planExistingExcel(this.app, file, this.policy, () => this.live && !cancelled).catch(() => null);
    if (!this.live) return;
    if (!plan) {
      if (explain) return this.checkFiles(file);
      new Notice("Check the saved note and its Excel files. Use the device where the attachments are stored.");
      return;
    }
    const count = plan.names.length - Number(plan.usesEmail);
    let batch = 0;
    this.dialog(plan.retry ? "Retry Excel conversion?" : "Add Excel tables?", [
      plan.path,
      plan.rebuild ? "Rebuild the earlier partial section from all listed workbooks. A plain text backup in the plugin folder may sync." :
        plan.retry ? "Retry missing tables only. Existing tables and annotations stay in place." : "Append visible saved values to this note.",
      ...(plan.usesEmail ? ["For missing files, read the matching original email after verifying its fingerprint. No attachments will be written."] : []),
      "Large tables use linked Markdown pages. Local processing only. Original files stay unchanged."],
    [[plan.retry ? "Retry conversion" : "Add tables", () => {
      if (!this.lock()) return;
      const progress = this.modal = new Modal(this.app);
      progress.modalEl.addClass("y-ai-email-import");
      progress.setTitle("Converting Excel tables");
      const message = progress.contentEl.createEl("p", { text: "Checking saved files…", attr: { role: "status" } });
      const footer = progress.contentEl.createDiv({ cls: "modal-button-container" });
      const stop = footer.createEl("button", { text: "Cancel", attr: { type: "button" } });
      stop.addEventListener("click", () => progress.close());
      let done = false;
      progress.onClose = () => { if (!done) cancelled = true; };
      progress.open();
      void plan.apply((i, total) => message.setText("Workbook " + i + " of " + total), batch).catch(() => "review").then(status => {
        done = true;
        if (!this.live) return;
        if (!cancelled) progress.close();
        if (status === "review") { new Notice("Could not verify the saved tables. Check the note before trying again."); return; }
        if (status === "mismatch") { new Notice("Workbook values differ from the earlier table. Check the original. Note unchanged."); return; }
        if (status === "backup" || status === "pages") { new Notice("Could not verify the backup or linked pages. Note unchanged."); return; }
        if (cancelled) { new Notice("Conversion stopped. Check the note before retrying."); return; }
        if (status === "ok") { new Notice("Excel tables added."); return; }
        if (status === "stale") { new Notice("The note or original changed. Verify the files and start again."); return; }
        const lines = [...new Set(plan.issues.map(issue => excelHint(issue.code)))];
        if (!lines.length) lines.push("Check the workbook and available note space.");
        const choices: [string, () => void][] = [["Check email files", () => void this.checkFiles(file)]];
        if (plan.issues.some(i => ["timeout", "worker", "unreadable", "limit"].includes(i.code)))
          choices.unshift(["Retry", () => void this.retryExcel(file)]);
        this.dialog(status === "partial" ? "Limited Excel preview" : "Excel preview unavailable", lines, choices,
          body => body.addClass("y-ai-email-status"));
      }).finally(() => this.release());
    }]], body => {
      const chooser = !plan.rebuild && count > MAX_FILES ? new Setting(body).setName("Workbooks to convert") : null;
      const details = body.createEl("details", { cls: "y-ai-email-detail" });
      const display = () => {
        const from = batch * MAX_FILES;
        const names = plan.names.slice(from, plan.rebuild ? count : Math.min(from + MAX_FILES, count));
        details.empty();
        details.open = true;
        details.createEl("summary", { text: names.length + (names.length === 1 ? " workbook" : " workbooks") });
        for (const path of names) details.createEl("p", { text: path });
        if (plan.usesEmail) details.createEl("p", { text: "Source · " + plan.names.at(-1) });
      };
      chooser?.addDropdown(select => {
        const options: Record<string, string> = {};
        for (let i = 0; i < count; i += MAX_FILES) {
          const end = Math.min(i + MAX_FILES, count);
          const range = i + 1 === end ? String(end) : (i + 1) + "–" + end;
          options[String(i / MAX_FILES)] = range + " of " + count;
        }
        select.selectEl.setAttribute("aria-label", "Workbooks to convert");
        select.addOptions(options).setValue("0").onChange(value => { batch = Number(value); display(); });
      });
      display();
    });
  }
  configure(folder?: TFolder): void {
    if (folder) {
      if (!this.validFolder(folder)) { new Notice("Choose a regular vault folder."); return; }
      const path = folderPath(folder), revision = this.revision, editing = folder === this.folder;
      const options: MailOptions = editing ? { ...this.options, format: { ...this.options.format } } :
        { files: true, excel: true, cleanup: "keep", format: defaultFormat() };
      const apply = () => {
        if (revision !== this.revision || folderPath(folder) !== path || !this.validFolder(folder)) { new Notice("The folder changed. Choose it again."); return; }
        void this.setFolder(folder, options);
      };
      this.dialog(editing ? "Email import options" : "Enable automatic email notes?", [folderLabel(folder),
        "Convert .eml files locally. Matching files can share attachments. Review uncertain matches before importing.",
        ...(editing ? [] : ["This replaces the previous folder on this device."])],
      [[editing ? "Save changes" : "Enable on this device", () => {
        if (options.cleanup === "keep" || editing && this.options.cleanup === options.cleanup &&
          !(options.cleanupLogos && !this.options.cleanupLogos)) { apply(); return; }
        if (options.cleanup === "delete") {
          this.dialog("Review originals after sync?", [folderLabel(folder),
            "The original remains in place until you verify copies on another device and approve removal."],
          [["Enable review", apply]]);
          return;
        }
        this.dialog("Move original emails to trash?", [folderLabel(folder),
          "After a successful automatic import, the original .eml goes to the vault’s .trash folder. This also applies to existing emails without notes.",
          ...(options.cleanupLogos && options.format.hideLogos ? ["This includes messages where signature graphics were excluded."] : []),
          "Only local copies are verified. Moving a synced original may remove it on other devices. Keep an independent backup."],
        [["Enable move to trash", apply]]);
      }]], body => this.fileOptions(body, options, true));
      return;
    }
    const choices: [string, () => void][] = [["Choose folder", () => this.chooseFolder(picked => this.configure(picked))]];
    choices.push(["Clean up original emails", () => this.cleanupMenu(this.folder ?? undefined)]);
    choices.push(["Create email sync code", () => this.cleanupMenu(undefined, true)]);
    choices.push(["Improve email formatting", () => this.formatMenu()]);
    choices.push(["Restore email formatting", () => this.formatMenu(true)]);
    choices.push(["Organize email folders", () => this.organizer.open()]);
    choices.push(["Review email duplicates" + (this.questions.size ? " (" + this.questions.size + ")" : ""), () => this.reviewDuplicates()]);
    if (this.folder) {
      const selected = this.folder;
      choices.unshift(["Import options", () => this.configure(selected)]);
      choices.push(["Turn off", () => { void this.setFolder(null); }]);
    }
    this.dialog("Automatic email notes", [this.folder ? "On · " + folderLabel(this.folder) : "Off on this device",
      this.folder ? (this.options.files ? "Attachments on" : "Files off") + (this.options.excel ? " · Excel tables on" : " · Excel tables off") + (this.options.cleanup === "delete" ?
        " · Review after sync" : this.options.cleanup === "trash" ? " · Originals go to vault trash" : " · Originals kept") :
        "Choose the folder where you save .eml files on this device. Other devices can read the synced Markdown notes."], choices,
      body => body.addClass("y-ai-email-hub"));
  }
  dispose(): void { this.closed = true; this.watch(null); this.pending.clear(); this.organizer.dispose(); this.modal?.close(); this.modal = undefined; }
}
