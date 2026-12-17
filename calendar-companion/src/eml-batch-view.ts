import { Modal, Notice, type App, type TFolder } from "obsidian";
import { legacyDirectories, planEmailBatch, type RenamePlan, type RenameSkip } from "./eml-rename";

type Row = { path: string; detail: string; target?: string };

class FolderReview extends Modal {
  private closed = false;
  private running = false;
  constructor(app: App, private readonly live: () => boolean, private readonly done: () => void,
    private readonly folder?: TFolder) { super(app); }
  private button(parent: HTMLElement, label: string, run: () => void, primary = false): HTMLButtonElement {
    const b = parent.createEl("button", { text: label, cls: primary ? "mod-cta" : "", attr: { type: "button" } });
    b.addEventListener("click", run);
    return b;
  }
  onOpen(): void {
    this.modalEl.addClass("y-ai-email-batch");
    this.setTitle("Organize email folders");
    const status = this.contentEl.createEl("p", { text: "Checking notes and links locally…", attr: { role: "status" } });
    this.button(this.contentEl, "Cancel", () => this.close());
    void planEmailBatch(this.app, () => (!this.closed || this.running) && this.live(), this.folder).then(plan => {
      if (!this.closed && this.live()) this.preview(plan);
    }).catch(() => { status.setText("Could not check the folders. Wait for sync and try again."); });
  }
  private list(parent: HTMLElement, rows: Row[]): void {
    const box = parent.createDiv({ cls: "y-ai-email-batch-list" });
    let count = 0;
    const more = () => {
      const stop = Math.min(rows.length, count + 25);
      for (; count < stop; count++) {
        const row = rows[count];
        const div = box.createDiv({ cls: "y-ai-email-batch-row" });
        div.createEl("strong", { text: row.path });
        div.createSpan({ text: row.detail });
        if (row.target) div.createSpan({ cls: "y-ai-email-target", text: "→ " + row.target });
      }
      if (count < rows.length) {
        const show = this.button(box, "Show more", () => { show.remove(); more(); });
      }
    };
    more();
  }
  private skipped(parent: HTMLElement, rows: RenameSkip[]): void {
    if (!rows.length) return;
    const details = parent.createEl("details");
    details.createEl("summary", { text: `Skipped · ${rows.length}` });
    details.addEventListener("toggle", () => { if (details.open) details.scrollIntoView({ block: "start" }); });
    this.list(details, rows.map(row => ({ path: row.path, detail: row.reason })));
  }
  private preview(plan: RenamePlan): void {
    const body = this.contentEl;
    body.empty();
    const total = plan.items.length;
    body.createEl("strong", { text: total ? `Ready · ${total} folders · ${plan.items.reduce((n, item) => n + item.count, 0)} files` :
      "No folders ready to rename." });
    if (total) body.createEl("p", { text: "Check the paths before approving. Only the listed folders and note links will change. Run this on one device after sync finishes." });
    const panel = body.createDiv({ cls: "y-ai-email-batch-panel" });
    if (total) this.list(panel, plan.items.map(item => ({ path: item.path, detail: item.from, target: item.to })));
    this.skipped(panel, plan.skipped);
    const buttons = body.createDiv({ cls: "modal-button-container" });
    this.button(buttons, total ? "Cancel" : "Done", () => this.close());
    if (total) this.button(buttons, "Rename all and update links", () => {
      if (this.closed || this.running || !this.live()) return;
      this.running = true;
      void this.apply(plan).catch(() => {
        this.running = false;
        if (!this.closed) this.close(); else this.done();
        if (this.live()) new Notice("Could not verify the batch. Check synced folders before reviewing again.");
      });
    }, true);
  }
  private async apply(plan: RenamePlan): Promise<void> {
    const body = this.contentEl;
    body.empty();
    const progress = body.createEl("p", { attr: { role: "status" } });
    let stopped = false, completed = 0, processed = 0;
    const stop = this.button(body, "Stop after current folder", () => { stopped = true; stop.disabled = true; });
    const problems: RenameSkip[] = [];
    const release = plan.watchLinks();
    try {
      for (const item of plan.items) {
        if (this.closed || stopped || !this.live()) break;
        progress.setText(`Updating ${processed + 1} of ${plan.items.length} · ${item.path}`);
        const result = await item.apply().catch(() => "review");
        processed++;
        if (result === "ok") completed++;
        else problems.push({ path: item.path, reason: result === "stale" ? "Note or folder changed. Review again." :
          `Check the links and both paths. ${item.from} → ${item.to}` });
      }
    } finally { release(); }
    const summary = `${completed} updated · ${plan.skipped.length + plan.items.length - processed} skipped · ${problems.length} to review`;
    this.running = false;
    if (this.closed) {
      this.done();
      if (this.live()) new Notice(summary);
      return;
    }
    body.empty();
    this.setTitle("Email folder results");
    body.createEl("strong", { text: summary, attr: { role: "status" } });
    const panel = body.createDiv({ cls: "y-ai-email-batch-panel" });
    if (problems.length) this.list(panel, problems.map(row => ({ path: row.path, detail: row.reason })));
    this.skipped(panel, plan.skipped);
    this.button(body.createDiv({ cls: "modal-button-container" }), "Done", () => this.close(), true);
  }
  onClose(): void {
    this.closed = true;
    if (!this.running) this.done();
  }
}

/** Detection looks at indexed folder names only. Reading notes requires opening the preview. */
export class EmailOrganizer {
  private modal?: FolderReview;
  private notice?: Notice;
  private alerted = false;
  private timer?: number;
  constructor(private readonly app: App, private readonly live: () => boolean) {}
  detect(): void {
    if (this.alerted) return;
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      if (this.alerted || !this.live()) return;
      const count = legacyDirectories(this.app).length;
      if (!count) return;
      this.alerted = true;
      const message = this.app.workspace.containerEl.ownerDocument.createDocumentFragment();
      message.createSpan({ text: `Yoofloe found ${count} older email attachment folder${count === 1 ? "" : "s"}. ` });
      message.createEl("button", { text: "Review folders", attr: { type: "button" } })
        .addEventListener("click", () => this.open());
      this.notice = new Notice(message, 15000);
    }, 1600);
  }
  open(folder?: TFolder): void {
    if (!this.live() || this.modal) return;
    this.alerted = true;
    this.notice?.hide();
    this.modal = new FolderReview(this.app, this.live, () => { this.modal = undefined; }, folder);
    this.modal.open();
  }
  dispose(): void { window.clearTimeout(this.timer); this.notice?.hide(); this.modal?.close(); }
}
