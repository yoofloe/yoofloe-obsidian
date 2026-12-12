import { Modal, type App } from "obsidian";
import type { VaultChange, VaultChangeReview } from "./vault-change-review";
import type { AiWorkspace } from "./workspace";
import { changeSections, reviewPreview } from "./change-sections";

const labels: Record<VaultChange["kind"], string> = {
  append: "Add to note", replace: "Replace note text", selection: "Replace selected text",
  properties: "Update properties", create: "Create note", rename: "Rename or move note",
  folder: "Create folder", asset: "Save generated attachment",
};

function textPreview(parent: HTMLElement, heading: string, body: string, other = ""): void {
  parent.createEl("h4", { text: heading });
  const shown = reviewPreview(body, other);
  const preview = parent.createEl("pre", { text: shown || "(empty)" });
  if (shown === body) return;
  const more = parent.createEl("button", { text: "Show full text", attr: { type: "button" } });
  more.addEventListener("click", () => {
    preview.setText(body);
    more.remove();
  });
}

export function showChange(parent: HTMLElement, change: VaultChange, index: number): void {
  const item = parent.createEl("details", { cls: "y-ai-review-item" });
  item.createEl("summary", { text: `${labels[change.kind]} · ${change.path}` });
  const show = () => {
    if (!item.open || item.children.length > 1) return;
    const body = item.createDiv({ cls: "y-ai-review-body" });
    if ("before" in change) {
      if (change.before === change.after) { body.createEl("p", { text: "The proposed text matches the current text." }); return; }
      const sections = changeSections(change.before, change.after);
      for (const [position, section] of sections.entries()) {
        const panel = body.createEl("details", { cls: "y-ai-change-section" });
        panel.createEl("summary", { text: `${position + 1} of ${sections.length} · ${section.title}` });
        const expand = () => {
          if (!panel.open || panel.children.length > 1) return;
          textPreview(panel, "Current text", section.before, section.after);
          textPreview(panel, "Proposed text", section.after, section.before);
        };
        panel.open = position === 0;
        expand();
        panel.addEventListener("toggle", expand);
      }
      const full = body.createEl("details");
      full.createEl("summary", { text: "Compare full text" });
      full.addEventListener("toggle", () => {
        if (!full.open || full.children.length > 1) return;
        full.createEl("h4", { text: "Current text" });
        full.createEl("pre", { text: change.before || "(empty)" });
        full.createEl("h4", { text: "Proposed text" });
        full.createEl("pre", { text: change.after || "(empty)" });
      });
    } else if (change.kind === "create") textPreview(body, "New note text", change.after);
    else if (change.kind === "rename") body.createEl("p", { text: `New path → ${change.target}` });
    else if (change.kind === "folder") body.createEl("p", { text: "Create an empty folder at this path." });
    else if (change.kind === "asset") body.createEl("p", { text: `${change.name} · ${change.bytes.toLocaleString()} bytes` });
  };
  item.open = index === 0;
  show();
  item.addEventListener("toggle", show);
}

export class VaultChangeReviewModal extends Modal {
  private unsubscribe?: () => void;
  private resolved = false;
  constructor(app: App, private readonly work: AiWorkspace, private readonly proposal: VaultChangeReview, private readonly closed: () => void) {
    super(app);
    this.modalEl.addClass("y-ai-change-review");
  }
  get reviewId(): string { return this.proposal.id; }
  onOpen(): void {
    this.titleEl.setText("Review proposed changes");
    const content = this.contentEl;
    content.createEl("p", { text: "Review all changes together. Skip to stop this task and keep earlier edits." });
    this.proposal.changes.forEach((change, index) => showChange(content, change, index));
    const editor = content.createDiv({ cls: "y-ai-revise" });
    editor.hidden = true;
    const input = editor.createEl("textarea", { attr: { rows: "3", "aria-label": "How should the proposal change?", placeholder: "What should change?" } });
    const feedback = editor.createEl("p", { attr: { role: "status" }, text: "Sending a revision may use another paid request. The next proposal needs approval." });
    const actions = content.createDiv({ cls: "y-ai-review-actions" });
    const skip = actions.createEl("button", { text: "Skip & stop", attr: { type: "button" } });
    const revise = actions.createEl("button", { text: "Revise", attr: { type: "button" } });
    const count = this.proposal.changes.length;
    const approve = actions.createEl("button", { text: `Approve ${count} change${count === 1 ? "" : "s"}`, cls: "mod-cta", attr: { type: "button" } });
    const send = actions.createEl("button", { text: "Send revision", cls: "mod-cta", attr: { type: "button" } });
    send.hidden = true;
    const refresh = () => {
      if (this.work.pendingEditReview?.id !== this.proposal.id) { this.close(); return; }
      approve.disabled = revise.disabled = skip.disabled = this.work.followUpSaving;
      send.disabled = this.work.followUpSaving || !input.value.trim();
      input.disabled = this.work.followUpSaving;
    };
    this.unsubscribe = this.work.subscribe(refresh);
    const decide = (decision: "approve" | "skip") => {
      if (this.resolved) return;
      this.resolved = this.work.decideEditReview(this.proposal.id, decision);
    };
    revise.addEventListener("click", () => {
      editor.hidden = !editor.hidden;
      approve.hidden = !editor.hidden;
      send.hidden = editor.hidden;
      revise.setText(editor.hidden ? "Revise" : "Back");
      if (!editor.hidden) input.focus();
      refresh();
    });
    input.value = this.proposal.revisionDraft ?? "";
    if (input.value) {
      editor.hidden = send.hidden = false;
      approve.hidden = true;
      revise.setText("Back");
    }
    input.addEventListener("input", () => {
      this.proposal.revisionDraft = input.value;
      refresh();
    });
    send.addEventListener("click", () => {
      if (this.resolved || editor.hidden) return;
      void this.work.reviseEditReview(this.proposal.id, input.value).then(message => {
        if (message && feedback.isConnected) feedback.setText(message);
      });
    });
    skip.addEventListener("click", () => decide("skip"));
    approve.addEventListener("click", () => decide("approve"));
    refresh();
  }
  onClose(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.contentEl.empty();
    this.closed();
  }
}
