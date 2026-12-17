import { Modal, Notice, TFile, type App, type TFolder } from "obsidian";
import type { MailFormat } from "./eml-format";
import { planEmailFormatting, type FormatItem, type FormatPlan } from "./eml-reformat";

function button(parent: HTMLElement, label: string, run: () => void, primary = false): HTMLButtonElement {
  const b = parent.createEl("button", { text: label, cls: primary ? "mod-cta" : "", attr: { type: "button" } });
  b.addEventListener("click", run);
  return b;
}

function paged(parent: HTMLElement, count: number, render: (box: HTMLElement, index: number) => void): void {
  const pageSize = 12;
  const list = parent.createDiv();
  const nav = parent.createDiv({ cls: "y-ai-email-choices" });
  const page = (start: number) => {
    list.empty();
    nav.empty();
    const end = Math.min(count, start + pageSize);
    for (let i = start; i < end; i++) render(list.createDiv({ cls: "y-ai-email-batch-row" }), i);
    if (count > pageSize) {
      button(nav, "Previous", () => page(start - pageSize)).disabled = !start;
      nav.createSpan({ text: (start + 1) + "–" + end + " of " + count });
      button(nav, "Next", () => page(end)).disabled = end === count;
      parent.scrollTop = 0;
    }
  };
  page(0);
}

function skipped(parent: HTMLElement, rows: FormatPlan["skipped"]): void {
  if (!rows.length) return;
  const details = parent.createEl("details");
  details.createEl("summary", { text: "Skipped · " + rows.length });
  paged(details, rows.length, (row, index) => {
    row.createEl("strong", { text: rows[index].path });
    row.createSpan({ text: rows[index].reason });
  });
}

export class EmailReformat extends Modal {
  private closed = false;
  private running = false;
  private readonly current = () => this.enabled() && (!this.closed || this.running);
  constructor(app: App, private readonly target: TFile | TFolder, private readonly format: MailFormat,
    private readonly enabled: () => boolean, private readonly lock: () => boolean, private readonly release: () => void,
    private readonly restore = false) { super(app); }

  onClose(): void { this.closed = true; }
  onOpen(): void {
    this.modalEl.addClass("y-ai-email-batch");
    this.setTitle(this.restore ? "Restore email formatting" : "Improve email formatting");
    const status = this.contentEl.createEl("p", { text: "Checking saved notes…", attr: { role: "status" } });
    button(this.contentEl, "Cancel", () => this.close());
    void planEmailFormatting(this.app, this.target, this.format, this.current, this.restore).then(plan => {
      if (this.current()) this.showPlan(plan);
    }).catch(() => { status.setText("Could not check these notes. Wait for sync and try again."); });
  }

  private showPlan(plan: FormatPlan): void {
    const { items } = plan, body = this.contentEl;
    body.empty();
    body.createEl("strong", { text: this.target.path });
    if (!items.length) {
      body.createEl("p", { text: this.restore ? "No matching backups. Use the same device, original path and unchanged formatted note." :
        "No email notes ready. Check the original folder, save edits and wait for sync." });
      skipped(body, plan.skipped);
      button(body, "Done", () => this.close());
      return;
    }
    body.createEl("p", { text: this.restore ? "Restore the saved Markdown for each selected note. Attachments stay in place." :
      "Check the changes first. Plain text backups are saved in the plugin folder and may sync. Restore works at the same path until the note changes." });
    const panel = body.createDiv({ cls: "y-ai-email-batch-panel" });
    const actions = body.createDiv({ cls: "modal-button-container" });
    const single = this.target instanceof TFile;
    const selected = new Set<FormatItem>(single ? items : []);
    const paint = () => {
      panel.empty();
      paged(panel, items.length, (row, index) => {
        const item = items[index];
        if (!single) {
          const label = row.createEl("label");
          const check = label.createEl("input", { type: "checkbox" });
          check.checked = selected.has(item);
          label.createSpan({ text: " " + item.path });
          check.addEventListener("change", () => {
            if (check.checked) selected.add(item); else selected.delete(item);
            update();
          });
        }
        const details = row.createEl("details");
        details.createEl("summary", { text: "Preview changes" });
        const content = details.createDiv();
        details.addEventListener("toggle", () => {
          content.empty();
          if (!details.open) return;
          for (const other of Array.from(panel.querySelectorAll<HTMLDetailsElement>(".y-ai-email-batch-row > details"))) if (other !== details) other.open = false;
          content.setText("Loading…");
          void this.preview(item, content).catch(() => { content.setText("Could not open this preview."); });
        });
        if (single) details.open = true;
      });
      skipped(panel, plan.skipped);
    };
    button(actions, "Cancel", () => this.close());
    const all = single ? null : button(actions, "Select all", () => {
      if (selected.size === items.length) selected.clear(); else for (const item of items) selected.add(item);
      paint();
      update();
    });
    const approve = button(actions, "", () => {
      if (!this.current() || this.running || !selected.size || !this.lock()) return;
      this.running = true;
      void this.apply(items.filter(item => selected.has(item))).catch(() => {
        if (this.enabled()) new Notice("Check the last note and its backup before continuing.");
        this.close();
      }).finally(() => { this.running = false; this.release(); });
    }, true);
    const update = () => {
      all?.setText(selected.size === items.length ? "Clear selection" : "Select all");
      approve.disabled = !selected.size;
      approve.setText((this.restore ? "Restore" : "Apply formatting") + (single ? "" : " · " + selected.size));
    };
    paint();
    update();
  }

  private async preview(item: FormatItem, content: HTMLElement): Promise<void> {
    const pair = await item.preview();
    if (!this.current() || !content.isConnected || !content.parentElement?.hasAttribute("open")) return;
    if (!pair) { content.setText("The note or backup changed. Review again."); return; }
    // Text only: reviewing an email must not render embeds or request external images.
    const step = 1200;
    let after = true, raw = false;
    const show = (start: number) => {
      content.empty();
      const controls = content.createDiv({ cls: "y-ai-email-choices" });
      const toggle = (label: string, selected: boolean, run: () => void) =>
        button(controls, label, run, selected).setAttribute("aria-pressed", String(selected));
      toggle("Before", !after, () => { after = false; show(0); });
      toggle("After", after, () => { after = true; show(0); });
      toggle("Markdown", raw, () => { raw = !raw; show(start); });
      const value = after ? pair.after : pair.before, length = value.length;
      const text = value.slice(start, start + step) + (length > start + step ? "…" : "");
      const preview = content.createDiv({ cls: "y-ai-email-preview" });
      if (raw) preview.setText(text);
      else {
        const plain = (line: string) => line.replace(/^- \*\*/, "• ").replaceAll("**", "")
          .replace(/&#(\d{1,3});/g, (_, code: string) => String.fromCharCode(Number(code)));
        const rows = text.split(/\r?\n/);
        for (let i = 0; i < rows.length; i++) {
          const row = rows[i];
          if (/^<!-- yoofloe-(?:email|layout|omitted-logos):.*-->$/.test(row)) continue;
          const fold = /^> \[!(?:note|info|quote)\]- (.*)$/.exec(row);
          if (fold) {
            const details = preview.createEl("details");
            details.createEl("summary", { text: plain(fold[1]) });
            while (rows[i + 1]?.startsWith(">")) details.createDiv({ text: plain(rows[++i].replace(/^> ?/, "")) });
          } else if (/^#{1,3} /.test(row)) preview.createEl("strong", { text: plain(row.replace(/^#{1,3} /, "")) });
          else if (!row) preview.createEl("br");
          else preview.createDiv({ text: plain(row) });
        }
      }
      if (length <= step) return;
      const nav = content.createDiv({ cls: "y-ai-email-choices" });
      button(nav, "Previous part", () => show(start - step)).disabled = !start;
      button(nav, "Next part", () => show(start + step)).disabled = start + step >= length;
      content.scrollIntoView({ block: "nearest" });
    };
    show(0);
  }

  private async apply(items: FormatItem[]): Promise<void> {
    const body = this.contentEl;
    body.empty();
    const status = body.createEl("p", { attr: { role: "status" } });
    let count = 0, stopped = false;
    const stop = button(body, "Stop after current note", () => { stopped = true; stop.disabled = true; });
    const problems: FormatPlan["skipped"] = [];
    for (const item of items) {
      if (this.closed || !this.current() || stopped) break;
      status.setText("Updating " + (count + problems.length + 1) + " of " + items.length + " · " + item.path);
      const result = await item.apply().catch(() => "review");
      if (result === "ok") count++;
      else {
        problems.push({ path: item.path, reason: result === "stale" ? "Note or backup changed. Review again." :
          result === "backup" ? "Backup failed. Check free space and permissions." : "Check the saved note and its backup." });
        if (result !== "stale") break;
      }
    }
    const summary = count + (this.restore ? " restored" : " updated") + " · " + problems.length + " to review · " +
      (items.length - count - problems.length) + " untouched";
    if (this.closed) { if (this.enabled()) new Notice(summary); return; }
    body.empty();
    body.createEl("strong", { text: summary, attr: { role: "status" } });
    if (count && !this.restore) body.createEl("p", { text: "Restore email formatting is available until a note is edited or moved." });
    skipped(body, problems);
    button(body, "Done", () => this.close(), true);
  }
}
