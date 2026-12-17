import { FuzzySuggestModal, Modal, Notice, Setting, TFile, TFolder, type App, type TAbstractFile } from "obsidian";
import { validTaskPath, type TaskPolicy } from "./agent-policy";
import { VaultFolderPicker } from "./folder-picker";
import { EmailFiles, mailAssetFolder } from "./eml-files";

const KEY = "yoofloe-email-folder-v1";
const TRASH = "verified-vault-trash";
type MailOptions = { files: boolean; trash: boolean };
const textOnly = (): MailOptions => ({ files: false, trash: false });
const MAX_BYTES = 25 * 1024 * 1024;
const READY_MS = 3500;
const isEmail = (file: TAbstractFile): file is TFile => file instanceof TFile && /\.eml$/i.test(file.name);
const destination = (file: TFile) => file.path.slice(0, -4) + ".md";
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
  private readonly vault;
  private readonly policy: TaskPolicy;
  private folder: TFolder | null = null;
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
  private closed = false;

  constructor(private readonly app: App) {
    this.vault = app.vault;
    this.policy = { configDir: this.vault.configDir, sourcePath: null, folder: "", readScope: "current", writeScope: "current", mode: "ask", excluded: [] };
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
        this.watch(folder, { files, trash: files && "cleanup" in saved && saved.cleanup === TRASH });
      }
      else {
        await this.setFolder(null);
        new Notice("Email folder changed or unavailable. Choose a folder again in Yoofloe settings.");
      }
    } catch { new Notice("Could not restore the email folder on this device."); }
  }
  private async setFolder(folder: TFolder | null, settings: MailOptions = textOnly()): Promise<void> {
    if (!this.live || folder && !this.validFolder(folder)) return;
    const path = folder && folderPath(folder), revision = ++this.revision;
    const created = folder ? await this.createdAt(folder) : null;
    if (!this.live || revision !== this.revision || folder && (folderPath(folder) !== path || !this.validFolder(folder))) return;
    const files = settings.files === true;
    const trash = files && settings.trash === true;
    const value = folder && created !== null ? { path, created, files, cleanup: trash ? TRASH : "keep" } : null;
    try {
      this.app.saveLocalStorage(KEY, value);
      if (JSON.stringify(this.app.loadLocalStorage(KEY) ?? null) !== JSON.stringify(value)) throw Error();
    } catch {
      if (!folder) this.watch(null);
      new Notice("Could not save this device’s email setting. Check local storage before restarting.");
      return;
    }
    this.watch(folder, { files, trash });
    if (folder && !value) {
      new Notice("Folder creation time unavailable. Automatic email notes are on for this session only.");
      return;
    }
    new Notice(folder ? "Automatic email notes enabled on this device." : "Automatic email notes turned off.");
  }
  private watch(folder: TFolder | null, options = textOnly()): void {
    this.revision++;
    this.folder = folder;
    this.options = options;
    window.clearTimeout(this.timer);
    this.timer = undefined;
    this.queued.clear();
    this.created = this.failed = this.trashed = this.retained = 0;
    if (folder) for (const file of folder.children) this.changed(file);
  }
  changed(file: TAbstractFile): void {
    if (!this.folder || !this.live) return;
    if (file === this.folder || file instanceof TFolder && this.folder.path.startsWith(file.path + "/")) {
      void this.setFolder(null);
      return;
    }
    if (file.parent !== this.folder || !isEmail(file) || !this.valid(file) || this.vault.getAbstractFileByPath(destination(file))) return;
    // Keep insertion order aligned with the most recent write, including a slow copy.
    this.queued.delete(file);
    this.queued.set(file, Date.now() + READY_MS);
    this.schedule();
  }
  private schedule(): void {
    if (!this.live || this.timer !== undefined || this.processing) return;
    const next = this.queued.entries().next().value;
    if (!next) {
      if (this.created || this.failed) new Notice(`Email notes created · ${this.created}` +
        (this.trashed ? ` · Originals in vault trash · ${this.trashed}` : "") +
        (this.retained ? ` · Check ${this.retained} original(s) for skipped files or incomplete verification.` : "") +
        (this.failed ? `. Could not import ${this.failed}. Choose Convert email to Markdown to retry individually.` : ""));
      this.created = this.failed = this.trashed = this.retained = 0;
      return;
    }
    const [file, due] = next;
    this.timer = window.setTimeout(() => {
      this.timer = undefined;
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

  private async convert(file: TFile, manual: boolean, to = destination(file), files = this.options.files): Promise<"failed" | "skipped" | "created"> {
    const path = file.path, revision = this.revision;
    const trash = !manual && files && this.options.trash;
    const { mtime, size } = file.stat;
    const current = () => this.valid(file) && file.path === path && file.stat.mtime === mtime && file.stat.size === size &&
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
      if (await exists()) return conflict();
      const before = await this.vault.adapter.stat(path);
      if (!before || before.type !== "file" || before.size !== size) return problem("The file is still changing. Wait for the copy to finish.");
      if (!manual) {
        await new Promise<void>(resolve => window.setTimeout(resolve, 1500));
        if (!current()) return "skipped";
        const stable = await this.vault.adapter.stat(path);
        if (!stable || stable.type !== "file" || stable.mtime !== before.mtime || stable.size !== size) return "skipped";
      }
      const { emailMarkdown, emailPackage } = await import("./eml");
      if (!current()) return problem("The email changed. Choose it again.");
      const bytes = await this.vault.readBinary(file);
      if (!current() || bytes.byteLength !== size) return problem("Wait for the email to finish copying and try again.");
      const dir = files ? await mailAssetFolder(path, bytes) : "";
      const result = files ? await emailPackage(bytes, dir, trash) : null;
      const markdown = result?.markdown ?? await emailMarkdown(bytes);
      if (!current()) return problem("The email changed. Choose it again.");
      const after = await this.vault.adapter.stat(path);
      if (!after || after.type !== "file" || after.size !== size || after.mtime !== before.mtime)
        return problem("The file is still changing. Wait for the copy to finish.");
      if (await exists()) return conflict();
      if (!current()) return problem("The email changed. Choose it again.");
      const output = new EmailFiles(this.vault, current);
      if (result?.assets.length) {
        await output.save(dir, result.assets);
        if (await exists()) return conflict();
        output.assertReady();
      }
      const note = await this.vault.create(to, markdown);
      if (result && trash && result.canTrash && !result.skipped && current()) {
        try {
          await output.trashAfterVerification(file, bytes, note, to, markdown, result.assets);
          if (revision === this.revision) this.trashed++;
        } catch {
          if (this.live) new Notice("Note saved. Could not confirm the original is in vault trash. Check the email and its files.");
        }
      } else if (result && (result.skipped || trash && !result.canTrash)) {
        if (manual) new Notice("Some content could not be extracted. Check the original email.");
        else if (revision === this.revision) this.retained++;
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

  private dialog(title: string, lines: string[], choices: [string, () => void][], controls?: (body: HTMLElement) => void): void {
    if (!this.live) return;
    this.modal?.close();
    const modal = this.modal = new Modal(this.app);
    modal.setTitle(title);
    for (const text of lines) modal.contentEl.createEl("p", { cls: "y-ai-note-path", text });
    controls?.(modal.contentEl);
    const row = modal.contentEl.createDiv({ cls: "modal-button-container" });
    for (const [label, run] of choices) {
      const button = row.createEl("button", { text: label, attr: { type: "button" } });
      button.addEventListener("click", () => { modal.close(); if (this.live) run(); }, { once: true });
    }
    row.createEl("button", { text: "Cancel" }).addEventListener("click", () => modal.close());
    modal.open();
  }
  private fileOptions(body: HTMLElement, options: MailOptions, automatic: boolean): void {
    let updateTrash: (() => void) | undefined;
    new Setting(body).setName("Save attachments and inline images").setDesc("Sync the attachment folder and file types on both devices. Office files may require syncing all other types. Remote images are not loaded.")
      .addToggle(toggle => toggle.setValue(options.files).onChange(enabled => {
        options.files = enabled;
        if (!enabled) options.trash = false;
        updateTrash?.();
      }));
    if (automatic) new Setting(body).setName("Move originals to vault trash").setDesc("Automatic imports only. Local verification cannot confirm sync to another device.")
      .addToggle(toggle => {
        updateTrash = () => { toggle.setDisabled(!options.files).setValue(options.trash); };
        updateTrash();
        toggle.onChange(enabled => { options.trash = enabled && options.files; });
      });
  }
  pick(): void {
    const files = this.vault.getFiles().filter(file => isEmail(file) && this.valid(file));
    if (!files.length) { new Notice("No .eml files found. Save an email in a regular folder in this vault."); return; }
    this.modal = new EmailPicker(this.app, files, file => this.confirmFile(file));
    this.modal.open();
  }
  confirmFile(file: TFile): void {
    if (!this.valid(file)) { new Notice("Choose an email in a regular vault folder."); return; }
    const path = file.path, { size, mtime } = file.stat;
    const options = { files: true, trash: false };
    const existing = this.vault.getAbstractFileByPath(destination(file));
    const to = existing ? path.slice(0, -4) + " (email copy).md" : destination(file);
    this.dialog("Convert email to Markdown", [to, existing ? "The original note is kept. Create a separate copy with the selected options." :
      "Create a note beside the original. No AI or uploads. Manual imports always keep the email."],
      [["Create and open", () => {
        if (file.path !== path || file.stat.mtime !== mtime || file.stat.size !== size) { new Notice("The email changed. Choose it again."); return; }
        if (this.processing) { new Notice("Another email is being converted. Try again when it finishes."); return; }
        this.processing = true;
        void this.convert(file, true, to, options.files).finally(() => { this.processing = false; this.schedule(); });
      }]], body => this.fileOptions(body, options, false));
  }
  configure(folder?: TFolder): void {
    if (folder) {
      if (!this.validFolder(folder)) { new Notice("Choose a regular vault folder."); return; }
      const path = folderPath(folder), revision = this.revision, editing = folder === this.folder;
      const options = editing ? { ...this.options } : { files: true, trash: false };
      const apply = () => {
        if (revision !== this.revision || folderPath(folder) !== path || !this.validFolder(folder)) { new Notice("The folder changed. Choose it again."); return; }
        void this.setFolder(folder, options);
      };
      this.dialog(editing ? "Email import options" : "Enable automatic email notes?", [folderLabel(folder),
        "Convert existing and new .eml files in this folder only, without AI. Notes and saved files may sync. Existing notes are never replaced.",
        ...(editing ? [] : ["This replaces the previous folder on this device."])],
      [[editing ? "Save changes" : "Enable on this device", () => {
        if (!options.trash || editing && this.options.trash) { apply(); return; }
        this.dialog("Move original emails to trash?", [folderLabel(folder),
          "After a successful automatic import, the original .eml goes to the vault’s .trash folder. This also applies to existing emails without notes.",
          "Only local copies are verified. Moving a synced original may remove it on other devices. Keep an independent backup."],
        [["Enable move to trash", apply]]);
      }]], body => this.fileOptions(body, options, true));
      return;
    }
    const choices: [string, () => void][] = [["Choose folder", () => {
      this.modal = new VaultFolderPicker(this.app, () => this.live, () => [], path => {
        const picked = path ? this.vault.getFolderByPath(path) : this.vault.getRoot();
        if (picked) this.configure(picked);
      }, this.folder ? folderPath(this.folder) : "");
      this.modal.open();
    }]];
    if (this.folder) {
      const selected = this.folder;
      choices.unshift(["Import options", () => this.configure(selected)]);
      choices.push(["Turn off", () => { void this.setFolder(null); }]);
    }
    this.dialog("Automatic email notes", [this.folder ? "On · " + folderLabel(this.folder) : "Off on this device",
      this.folder ? (this.options.files ? "Attachments on" : "Text only") + (this.options.trash ? " · Originals go to vault trash" : " · Originals kept") :
        "Choose the folder where you save .eml files on this device. Other devices can read the synced Markdown notes."], choices);
  }
  dispose(): void { this.closed = true; this.watch(null); this.modal?.close(); this.modal = undefined; }
}
