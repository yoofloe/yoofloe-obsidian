import { Modal, Notice, type App, type TFolder } from "obsidian";
import { scanMailHistory, type MailHistory } from "./eml-history";
import { planConsolidation, type ConsolidationItem } from "./eml-consolidate";

type ListRow = (row: HTMLElement) => void;
type Pending = { source: string; note: string; reason: string; decide: (separate: boolean) => Promise<void> };
const size = (n: number) => n < 1024 ? n + " B" : n < 1048576 ? (n / 1024).toFixed(1) + " KiB" : (n / 1048576).toFixed(1) + " MiB";

function button(parent: HTMLElement, label: string, run: () => void, primary = false): HTMLButtonElement {
  const b = parent.createEl("button", { text: label, cls: primary ? "mod-cta" : "", attr: { type: "button" } });
  b.addEventListener("click", run);
  return b;
}

function list(parent: HTMLElement, rows: ListRow[]): void {
  let index = 0;
  const more = () => {
    const end = Math.min(rows.length, index + 20);
    while (index < end) rows[index++](parent.createDiv({ cls: "y-ai-email-batch-row" }));
    if (index < rows.length) {
      const show = button(parent, "Show more", () => { show.remove(); more(); });
    }
  };
  more();
}

export class DuplicateReview extends Modal {
  private closed = false;
  private running = false;
  private readonly live = () => this.enabled() && (!this.closed || this.running);
  constructor(app: App, private readonly enabled: () => boolean, private readonly pending: () => Pending[],
    private readonly choose: () => void, private readonly lock: () => boolean,
    private readonly release: () => void, private readonly folder?: TFolder) { super(app); }

  onClose(): void { this.closed = true; }
  onOpen(): void {
    this.modalEl.addClass("y-ai-email-batch");
    this.setTitle("Review email duplicates");
    if (this.folder) void this.scan(this.folder);
    else this.inbox();
  }
  private openNote(path: string): void {
    const file = this.app.vault.getFileByPath(path);
    if (!this.live() || !file || file.extension !== "md") { new Notice("Check the saved note in the file explorer."); return; }
    this.close();
    void this.app.workspace.getLeaf("tab").openFile(file).catch(() => new Notice("Could not open the saved note."));
  }
  private inbox(): void {
    const body = this.contentEl, pending = this.pending();
    body.empty();
    body.createEl("strong", { text: pending.length ? "Needs a decision · " + pending.length : "No imports awaiting review", attr: { role: "status" } });
    body.createEl("p", { text: pending.length ? "Keep skips this import for now. Import separately creates a new note. Both choices keep the original email." :
      "Scan one folder for duplicate emails, saved notes and attachments. Nothing changes during the scan." });
    const panel = body.createDiv({ cls: "y-ai-email-batch-panel" });
    list(panel, pending.map(item => row => {
      row.createEl("strong", { text: item.source });
      row.createSpan({ text: item.reason });
      row.createSpan({ cls: "y-ai-email-target", text: item.note });
      const actions = row.createDiv({ cls: "y-ai-email-choices" });
      const decide = (separate: boolean) => {
        if (!this.live() || this.running) return;
        this.running = true;
        actions.setText(separate ? "Checking and importing…" : "Keeping the original…");
        void item.decide(separate).catch(() => new Notice("Check the original and try again.")).finally(() => {
          this.running = false;
          if (this.live()) this.inbox();
        });
      };
      button(actions, "Open note", () => this.openNote(item.note));
      button(actions, "Keep", () => decide(false));
      button(actions, "Import separately", () => decide(true));
    }));
    const actions = body.createDiv({ cls: "modal-button-container" });
    button(actions, "Close", () => this.close());
    button(actions, "Scan folder", () => { if (!this.running) { this.close(); this.choose(); } }, !pending.length);
  }
  private async scan(folder: TFolder): Promise<void> {
    const body = this.contentEl;
    const label = folder.isRoot() ? "Vault root" : folder.path;
    const status = body.createEl("p", { text: "Checking emails locally · " + label, attr: { role: "status" } });
    button(body, "Cancel", () => this.close());
    try {
      const history = await scanMailHistory(this.app, folder, this.live);
      if (!this.live()) return;
      status.setText("Comparing attachments · " + label);
      const plan = await planConsolidation(this.app, folder, this.live);
      if (this.live()) this.results(label, history, plan.items, plan.skipped, plan.waitingForIndex);
    } catch { status.setText("Scan interrupted. Wait for sync to finish and try again."); }
  }
  private results(label: string, history: MailHistory, items: ConsolidationItem[], skipped: number, waitingForIndex: boolean): void {
    const body = this.contentEl;
    body.empty();
    body.createEl("strong", { text: label });
    body.createEl("p", { text: history.checked + " emails and notes checked · " + history.groups.length +
      (history.groups.length === 1 ? " matching group · " : " matching groups · ") + history.skipped + " skipped. Emails and notes stay in place.", attr: { role: "status" } });
    const panel = body.createDiv({ cls: "y-ai-email-batch-panel" });
    list(panel, history.groups.map(group => row => {
      row.createEl("strong", { text: group.kind === "exact" ? "Identical originals" : "Compare manually" });
      row.createSpan({ text: group.reason });
      for (const path of group.paths) {
        if (/\.md$/i.test(path)) button(row, path, () => this.openNote(path));
        else row.createSpan({ text: path });
      }
    }));
    body.createEl("strong", { text: waitingForIndex ? "Attachment review paused" :
      items.length + (items.length === 1 ? " duplicate attachment · " : " duplicate attachments · ") + size(items.reduce((sum, i) => sum + i.bytes, 0)) });
    body.createEl("p", { text: waitingForIndex ? "Wait for Obsidian to index the notes, then scan again." :
      "Skipped files · " + skipped + ". Shared or unverified copies stay in place." });
    const actions = body.createDiv({ cls: "modal-button-container" });
    button(actions, "Done", () => this.close());
    if (items.length) button(actions, "Review attachments", () => this.confirm(items), true);
  }
  private confirm(items: ConsolidationItem[]): void {
    const body = this.contentEl;
    body.empty();
    this.setTitle("Consolidate attachments?");
    body.createEl("strong", { text: "Move " + items.length + (items.length === 1 ? " copy to vault trash" : " copies to vault trash") });
    body.createEl("p", { text: "Update the listed links to use the retained files. Check external references first. Only indexed links can be checked. Run on one device after sync." });
    const panel = body.createDiv({ cls: "y-ai-email-batch-panel" });
    list(panel, items.map(item => row => {
      row.createEl("strong", { text: item.from });
      row.createSpan({ text: item.note + " · " + item.count + (item.count === 1 ? " link · " : " links · ") + size(item.bytes) });
      row.createSpan({ cls: "y-ai-email-target", text: "Keep → " + item.to });
    }));
    const actions = body.createDiv({ cls: "modal-button-container" });
    const cancel = button(actions, "Cancel", () => this.close());
    button(actions, "Update links and trash copies", () => {
      if (!this.live() || this.running || !this.lock()) return;
      this.running = true;
      void this.apply(items).finally(() => { this.running = false; this.release(); });
    }).addClass("mod-warning");
    cancel.focus();
  }
  private async apply(items: ConsolidationItem[]): Promise<void> {
    const body = this.contentEl;
    body.empty();
    const status = body.createEl("p", { attr: { role: "status" } });
    let count = 0, stopped = false;
    const stop = button(body, "Stop after current file", () => { stopped = true; stop.disabled = true; });
    const problems: ListRow[] = [];
    for (const item of items) {
      if (stopped || this.closed || !this.live()) break;
      status.setText("Checking " + (count + problems.length + 1) + " of " + items.length);
      const result = await item.apply().catch(() => "review");
      if (result === "ok") count++;
      else {
        problems.push(row => {
          row.createEl("strong", { text: item.from });
          row.createSpan({ text: result === "stale" ? "Files or links changed. Scan again." : "Check both paths and the links in " + item.note });
          row.createSpan({ text: item.to });
        });
        if (result === "review") break;
      }
    }
    const summary = count + " moved to trash · " + problems.length + " to review · " + (items.length - count - problems.length) + " untouched";
    if (this.closed) { if (this.enabled()) new Notice(summary); return; }
    this.setTitle("Attachment results");
    body.empty();
    body.createEl("strong", { text: summary, attr: { role: "status" } });
    list(body.createDiv({ cls: "y-ai-email-batch-panel" }), problems);
    button(body, "Done", () => this.close(), true);
  }
}
