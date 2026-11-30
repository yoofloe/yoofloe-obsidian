import { Modal, type App } from "obsidian";
import type { VaultChange, VaultChangeReview } from "./vault-change-review";
import type { AiWorkspace } from "./workspace";

const labels: Record<VaultChange["kind"], string> = {
  append: "Add to note", replace: "Replace note text", selection: "Replace selected text",
  properties: "Update properties", create: "Create note", rename: "Rename or move note",
  folder: "Create folder", asset: "Save generated attachment",
};
const previewLimit = 12000;

function changedLines(before: string, after: string): { before: string; after: string } {
  let start = 0, end = 0;
  const common = Math.min(before.length, after.length);
  while (start < common && before[start] === after[start]) start++;
  while (end < common - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
  const from = start ? before.lastIndexOf("\n", start - 1) + 1 : 0;
  const cut = (text: string) => {
    const lineEnd = text.indexOf("\n", text.length - end);
    return text.slice(from, lineEnd < 0 ? undefined : lineEnd + 1);
  };
  return { before: cut(before), after: cut(after) };
}

function textPreview(parent: HTMLElement, heading: string, body: string): void {
  parent.createEl("h4", { text: heading });
  const preview = parent.createEl("pre", { text: body ? body.slice(0, previewLimit) : "(empty)" });
  if (body.length <= previewLimit) return;
  const more = parent.createEl("button", { text: "Show full text", attr: { type: "button" } });
  more.addEventListener("click", () => {
    preview.setText(body);
    more.remove();
  });
}

function showChange(parent: HTMLElement, change: VaultChange, index: number): void {
  const item = parent.createEl("details", { cls: "y-ai-review-item" });
  item.createEl("summary", { text: `${labels[change.kind]} · ${change.path}` });
  const show = () => {
    if (!item.open || item.children.length > 1) return;
    const body = item.createDiv({ cls: "y-ai-review-body" });
    if ("before" in change) {
      if (change.before === change.after) { body.createEl("p", { text: "The proposed text matches the current text." }); return; }
      const excerpt = changedLines(change.before, change.after);
      textPreview(body, "Current text", excerpt.before);
      textPreview(body, "Proposed text", excerpt.after);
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
  onOpen(): void {
    this.titleEl.setText("Review proposed changes");
    const content = this.contentEl;
    content.createEl("p", { text: "Approve this proposal to apply the changes below. Each new proposal needs its own approval." });
    this.proposal.changes.forEach((change, index) => showChange(content, change, index));
    const actions = content.createDiv({ cls: "y-ai-review-actions" });
    const skip = actions.createEl("button", { text: "Skip changes", attr: { type: "button" } });
    const approve = actions.createEl("button", { text: "Approve changes", cls: "mod-cta", attr: { type: "button" } });
    const refresh = () => {
      if (this.work.pendingEditReview?.id !== this.proposal.id) { this.close(); return; }
      approve.disabled = this.work.followUpSaving;
    };
    this.unsubscribe = this.work.subscribe(refresh);
    const decide = (decision: "approve" | "skip") => {
      if (this.resolved) return;
      this.resolved = this.work.decideEditReview(this.proposal.id, decision);
    };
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
