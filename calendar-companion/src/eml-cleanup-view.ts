import { Modal, Notice, type App, type TFolder } from "obsidian";
import { inspectOriginals, planRemoval, type CleanupAction, type CleanupItem, type CleanupPlan } from "./eml-cleanup";
import { publishCopyCheck } from "./eml-copy-check";

function button(parent: HTMLElement, label: string, run: () => void, cls = "") {
  const b = parent.createEl("button", { text: label, cls, attr: { type: "button" } });
  b.addEventListener("click", run);
  return b;
}
function toggle(parent: HTMLElement, title: string, value: boolean, update: (checked: boolean) => void) {
  const label = parent.createEl("label", { cls: "y-ai-cleanup-check" });
  const control = label.createEl("input", { type: "checkbox" });
  control.checked = value;
  label.createSpan({ text: title });
  control.addEventListener("change", () => update(control.checked));
  return control;
}
function more<T>(body: HTMLElement, rows: T[], render: (box: HTMLElement, row: T) => void) {
  let index = 0;
  const page = () => {
    const end = Math.min(rows.length, index + 16);
    while (index < end) render(body.createDiv({ cls: "y-ai-email-batch-row" }), rows[index++]);
    if (index < rows.length) {
      const next = button(body, "Show more", () => { next.remove(); page(); });
    }
  };
  page();
}
function kept(parent: HTMLElement, rows: CleanupPlan["kept"]) {
  if (!rows.length) return;
  const details = parent.createEl("details");
  details.createEl("summary", { text: "Kept · " + rows.length });
  more(details, rows, (row, item) => {
    row.createEl("strong", { text: item.path });
    row.createSpan({ text: item.reason });
  });
}

export class OriginalReview extends Modal {
  private closed = false;
  private running = false;
  private readonly live = () => !this.closed && this.enabled();
  constructor(app: App, private readonly folder: TFolder, private readonly receiver: boolean,
    private readonly enabled: () => boolean, private readonly lock: () => boolean, private readonly release: () => void) {
    super(app);
  }
  onClose(): void { this.closed = true; }
  private footer() { return this.contentEl.createDiv({ cls: "modal-button-container" }); }
  private message(text: string) { return this.contentEl.createEl("p", { text, attr: { role: "status" } }); }
  onOpen(): void {
    this.modalEl.addClass("y-ai-email-batch", "y-ai-cleanup");
    this.setTitle(this.receiver ? "Create email sync code" : "Clean up original emails");
    if (this.receiver) {
      this.contentEl.createEl("strong", { text: this.folder.path });
      this.message("Use this on the receiving device. Check saved notes, linked attachments and table pages in this folder. Original emails are not needed.");
      this.message("Create one Markdown file in Yoofloe/Email checks with fingerprints and a timestamp. It can sync. It contains no mail text, names or paths. No emails will be removed.");
      const row = this.footer();
      button(row, "Cancel", () => this.close());
      button(row, "Create code", () => void this.scan(), "mod-cta");
    } else void this.scan();
  }
  private async scan() {
    if (!this.live() || this.running || !this.lock()) { if (!this.running) this.close(); return; }
    this.running = true;
    const body = this.contentEl;
    body.empty();
    const status = this.message("Verifying saved files…");
    const progress = (n: number) => status.setText("Checking file " + n);
    button(this.footer(), "Cancel", () => this.close());
    try {
      if (this.receiver) {
        const result = await publishCopyCheck(this.app, this.folder, this.live, progress);
        if (!this.live()) return;
        body.empty();
        body.createEl("strong", { text: result.count + " checked · " + result.skipped + " skipped" });
        if (result.code) {
          body.createEl("code", { cls: "y-ai-check-code", text: result.code });
          this.message("Wait for this check to sync. Enter the code on the original device within 24 hours. Keep a separate backup.");
          this.message(result.path);
          this.message("You can remove the check file after use.");
        } else this.message("No complete copies found. Check the email folder, attachments and sync settings.");
        button(this.footer(), "Done", () => this.close());
      } else {
        const plan = await inspectOriginals(this.app, this.folder, this.live, progress);
        if (this.live()) this.review(plan, new Set(), false);
      }
    } catch {
      if (this.live()) {
        body.empty();
        this.message("Could not verify files. Wait for sync, check the folder and try again.");
        button(this.footer(), "Close", () => this.close());
      }
    } finally { this.running = false; this.release(); }
  }

  private review(plan: CleanupPlan, selected: Set<CleanupItem>, logos: boolean) {
    this.setTitle("Clean up original emails");
    const body = this.contentEl;
    body.empty();
    const available = plan.items.filter(item => !item.proof.omittedLogos || logos);
    const heading = body.createEl("strong", { text: this.folder.path });
    heading.addClass("y-ai-note-path");
    this.message(available.length + " eligible · " + (plan.kept.length + plan.items.length - available.length) +
      " kept. Only selected .eml originals will change.");
    if (plan.items.some(item => item.proof.omittedLogos)) {
      toggle(body, "Include emails with intentionally excluded logos", logos, checked => {
        if (!checked) for (const item of selected) if (item.proof.omittedLogos) selected.delete(item);
        this.review(plan, selected, checked);
      });
    }
    const panel = body.createDiv({ cls: "y-ai-email-batch-panel" });
    if (!plan.items.length) this.message(plan.kept.length ? "Review the reasons under Kept." : "No original emails in this folder.");
    const actions = this.footer();
    button(actions, "Cancel", () => this.close());
    const all = available.length ? button(actions, "Select all", () => {
      if (selected.size === available.length) selected.clear(); else for (const item of available) selected.add(item);
      this.review(plan, selected, logos);
    }) : null;
    const next = available.length ? button(actions, "Review", () => this.confirm(plan, selected, logos), "mod-cta") : null;
    const update = () => {
      if (!all || !next) return;
      all.setText(selected.size === available.length ? "Clear selection" : "Select all eligible");
      next.setText("Review · " + selected.size);
      next.disabled = !selected.size;
    };
    more(panel, available, (row, item) => {
      const { source, assets, omittedLogos, partial } = item.proof;
      toggle(row, source.path, selected.has(item), checked => {
        if (checked) selected.add(item); else selected.delete(item);
        update();
      });
      row.createSpan({ text: "Verified · " + assets.length + " linked files" +
        (partial ? " · Earlier partial tables, original workbook verified" : "") +
        (omittedLogos ? " · " + omittedLogos + " graphics omitted" : "") });
    });
    kept(panel, [...plan.kept, ...plan.items.filter(item => !logos && item.proof.omittedLogos).map(item =>
      ({ path: item.proof.source.path, reason: "Signature graphics excluded. Requires separate approval." }))]);
    update();
  }

  private confirm(plan: CleanupPlan, selected: Set<CleanupItem>, logos: boolean) {
    if (!this.live() || !selected.size || this.running) return;
    this.setTitle("Review selected originals");
    const body = this.contentEl, items = [...selected];
    body.empty();
    const bytes = items.reduce((sum, item) => sum + item.proof.source.size, 0);
    const size = bytes < 1024 ? bytes + " B" : bytes < 1048576 ? (bytes / 1024).toFixed(1) + " KiB" : (bytes / 1048576).toFixed(2) + " MiB";
    body.createEl("strong", { text: items.length + " selected · " + size });
    this.message("Removal may sync to other devices. Markdown is a readable copy and may omit original headers, formatting and link destinations.");
    if (items.some(item => item.proof.omittedLogos)) this.message("Some signature graphics were excluded and will be lost.");
    const panel = body.createDiv({ cls: "y-ai-email-batch-panel" });
    more(panel, items, (row, item) => row.createSpan({ text: item.proof.source.path }));
    let action: CleanupAction = "trash";
    const options = body.createDiv({ cls: "y-ai-cleanup-actions" });
    const extra = body.createDiv();
    const row = this.footer();
    button(row, "Back", () => this.review(plan, selected, logos));
    const final = button(row, "Move to vault trash", () => {
      if (action === "delete" && (!checked.checked || !code.value)) return;
      void this.apply(items, action, code.value, logos);
    }, "mod-warning");
    const code = extra.createEl("input", { type: "text",
      attr: { "aria-label": "Email sync code", placeholder: "XXXX-XXXX-XXXX", maxlength: "18", autocomplete: "off", spellcheck: "false" } });
    const checked = toggle(extra, "I have a backup. Permanently delete these originals.", false, () => {
      final.disabled = !checked.checked || !code.value.trim();
    });
    code.addEventListener("input", () => { final.disabled = !checked.checked || !code.value.trim(); });
    const note = extra.createEl("p", { text: "On the receiving device, create an email sync code for this folder. Wait for the check file to sync, then enter the code here." });
    extra.prepend(note);
    const choose = (mode: CleanupAction) => {
      action = mode;
      checked.checked = false;
      extra.hidden = mode === "trash";
      final.disabled = mode === "delete";
      final.setText(mode === "trash" ? "Move to vault trash" : "Verify and delete forever");
      trash.setAttribute("aria-pressed", String(mode === "trash"));
      remove.setAttribute("aria-pressed", String(mode === "delete"));
    };
    const trash = button(options, "Vault trash", () => choose("trash"));
    const remove = button(options, "Permanent", () => choose("delete"));
    choose("trash");
  }
  private async apply(items: CleanupItem[], action: CleanupAction, code: string, logos: boolean) {
    if (!this.live() || this.running || !this.lock()) return;
    this.running = true;
    let stopped = false;
    const body = this.contentEl;
    body.empty();
    const status = this.message("Checking approval and files…");
    const stop = button(this.footer(), "Stop", () => { stopped = true; stop.disabled = true; });
    try {
      const run = await planRemoval(this.app, this.folder, items, action, code, logos, () => this.live() && !stopped);
      const result = await run((i, path) => status.setText(i + " of " + items.length + " · " + path));
      const summary = result.completed + (action === "trash" ? " moved to trash" : " deleted") +
        " · " + result.problems.length + " to review · " + result.untouched + " untouched";
      if (!this.live()) { if (this.enabled()) new Notice(summary); return; }
      body.empty();
      body.createEl("strong", { text: summary, attr: { role: "status" } });
      kept(body.createDiv({ cls: "y-ai-email-batch-panel" }), result.problems);
    } catch {
      if (!this.live()) return;
      body.empty();
      this.message(stopped ? "Stopped." : action === "delete" ?
        "Verification failed. Check the code, device, expiry and selected files. Scan again after sync." :
        "Could not verify the selected files. Scan again.");
    } finally { this.running = false; this.release(); }
    if (this.live()) button(this.footer(), "Done", () => this.close());
  }
}
