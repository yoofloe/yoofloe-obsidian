import { App, MarkdownView, Modal, Notice, setIcon } from "obsidian";
import { allowedPath, MODE_LABELS, SCOPE_LABELS, WRITE_SCOPE_LABELS } from "./agent-policy";
import type { AiWorkspace } from "./workspace";
import type { SelectionReference } from "./selection-reference";
import { ToolSession, type Approval } from "./tool-session";
import { showChange } from "./vault-change-review-modal";
import { renderDiscovery } from "./discovery-view";
import { renderProductivity } from "./productivity-view";
import { renderStudy } from "./study-view";
import { renderLibraryTool, renderWriting, restoreDraft } from "./writing-view";
import { writingTools } from "./smart-actions";

import { entries, matchesTool, sections, type ToolMode, type WritingDraft } from "./tool-library";
export type { ToolMode } from "./tool-library";

class ToolConfirmation extends Modal {
  private allow = false;
  private finished = false;
  private readonly hide = () => { if (this.contentEl.ownerDocument.hidden) this.close(); };
  constructor(app: App, private readonly request: Approval, private readonly done: (approved: boolean) => void) {
    super(app);
    this.modalEl.addClass("y-tools-modal", "y-tools-confirm", "y-ai-change-review");
  }
  onOpen() {
    const req = this.request, el = this.contentEl;
    this.setTitle(req.kind === "send" ? "Review before sending" : "Review before saving");
    el.ownerDocument.addEventListener("visibilitychange", this.hide);
    const body = el.createDiv({ cls: "y-tools-preview" });
    if (req.kind === "send") {
      body.createEl("strong", { text: req.model + " · One paid OpenAI request" });
      body.createEl("p", { cls: "y-tools-hint", text: "Only the instructions and input below are sent. No web search or automatic retry. Closing a sent request cannot prevent charges." });
      for (const [label, value] of [["Input", req.input], ["Instructions", req.instruction]]) {
        body.createEl("h4", { text: label + " · " + value.length.toLocaleString() + " characters" });
        body.createEl("pre", { text: value });
      }
    } else if (req.kind === "write") {
      req.changes.forEach((change, i) => showChange(body, change, i));
    } else {
      body.createEl("strong", { text: req.path });
      body.createEl("p", { text: "Create a new canvas file. Manage it in Obsidian. This file is outside chat recovery." });
      body.createEl("pre", { text: req.json });
    }
    const row = el.createDiv({ cls: "y-tools-row y-tools-confirm-actions" });
    row.createEl("button", { text: "Cancel" }).addEventListener("click", () => this.close());
    const apply = row.createEl("button", { cls: "mod-cta", text: req.kind === "send" ? "Send once" : req.kind === "canvas" ? "Create canvas" : "Apply changes" });
    apply.addEventListener("click", () => {
      if (this.finished || !apply.isConnected || el.ownerDocument.hidden) return;
      this.allow = true;
      apply.disabled = true;
      this.close();
    });
  }
  onClose() {
    this.contentEl.ownerDocument.removeEventListener("visibilitychange", this.hide);
    if (this.finished) return;
    this.finished = true;
    this.done(this.allow && !this.contentEl.ownerDocument.hidden);
    this.contentEl.empty();
  }
}

export class NoteToolsModal extends Modal {
  private page = 0;
  private active = false;
  private confirmation?: ToolConfirmation;
  private query = "";
  private group = "";
  private returnKey = "";
  private scroll = 0;
  private visibilityRevision = 0;
  private beforeLeaving?: (continueAction: () => void) => void;
  private readonly watchVisibility = () => { this.visibilityRevision++; };
  private suspended = false;
  private expires?: number;
  private resumePage?: () => boolean;
  private jumpNotice?: Notice;
  resume(): void {
    if (this.suspended && !this.active) this.open();
  }
  close(): void {
    if (this.beforeLeaving && this.active && !this.suspended && !this.confirmation)
      this.beforeLeaving(() => super.close());
    else super.close();
  }
  discard(): void {
    this.beforeLeaving = undefined;
    this.suspended = false;
    this.clearReturn();
    if (this.active) this.close();
    else { this.resumePage = undefined; this.contentEl.empty(); this.closed(); }
  }
  private clearReturn(): void {
    this.contentEl.ownerDocument.defaultView?.clearTimeout(this.expires);
    this.jumpNotice?.hide();
    this.jumpNotice = undefined;
    this.expires = undefined;
  }
  constructor(app: App, private readonly work: AiWorkspace, private readonly path: string | null,
    private readonly reference: SelectionReference | null, private readonly closed: () => void, private readonly initial?: ToolMode) {
    super(app);
    this.modalEl.addClass("y-tools-modal");
  }
  onOpen() {
    this.active = true;
    this.contentEl.ownerDocument.addEventListener("visibilitychange", this.watchVisibility);
    if (this.suspended) {
      this.suspended = false;
      this.clearReturn();
      if (this.resumePage?.()) return;
    }
    if (this.initial) this.show(this.initial);
    else this.home();
  }
  onClose() {
    this.active = false;
    this.beforeLeaving = undefined;
    this.contentEl.ownerDocument.removeEventListener("visibilitychange", this.watchVisibility);
    if (this.suspended) {
      this.expires = this.contentEl.ownerDocument.defaultView?.setTimeout(() => this.discard(), 120000);
      const note = this.contentEl.ownerDocument.createDocumentFragment();
      const back = note.createEl("button", { text: "Back to results" });
      back.addEventListener("click", () => this.resume());
      this.jumpNotice = new Notice(note, 10000);
      return;
    }
    this.resumePage = undefined;
    this.page++;
    this.confirmation?.close();
    this.closed();
    this.contentEl.empty();
  }
  private drafts(): WritingDraft[] {
    const path = this.path;
    if (!path) return [];
    try {
      const policy = this.work.toolPolicy(path);
      return this.work.writingDrafts.list(this.work.library.active).filter(item =>
        item.sources[0].path === path && (!this.reference || !!item.selection) &&
        item.sources.every(source => allowedPath(policy, source.path, "read") &&
          this.app.vault.getFileByPath(source.path) === source.identity));
    } catch { return []; }
  }
  private home(): void {
    this.beforeLeaving = undefined;
    this.page++;
    this.resumePage = undefined;
    this.setTitle("Note tools");
    const el = this.contentEl;
    el.empty();
    const tools = el.createDiv({ cls: "y-tools-filters" });
    const search = tools.createEl("input", { type: "search", cls: "y-tools-input", attr: {
      placeholder: "Find a tool…", "aria-label": "Find a tool or command", maxlength: "96" } });
    search.value = this.query;
    const groups = tools.createEl("select", { attr: { "aria-label": "Tool category" } });
    groups.createEl("option", { value: "", text: "All" });
    for (const [heading] of sections) groups.createEl("option", { value: heading, text: heading });
    groups.createEl("option", { value: "Saved", text: "Saved" });
    groups.value = this.group;
    const quick = el.createDiv({ cls: "y-tools-quick" });
    const library = el.createDiv({ cls: "y-tools-library" });
    const draw = () => {
      this.query = search.value;
      this.group = groups.value;
      const drafts = this.drafts();
      const all = !this.group && !this.query.trim();
      const pins = all ? this.work.pinnedTools : [];
      quick.empty();
      library.empty();
      if (drafts.length) {
        const recent = quick.createEl("details", { cls: "y-recent-drafts" });
        recent.createEl("summary", { text: "Recent drafts · " + drafts.length });
        const items = recent.createDiv({ cls: "y-draft-items" });
        for (const draft of drafts) {
          const button = items.createEl("button", { cls: "y-draft-open", attr: { type: "button" } });
          button.createSpan({ text: draft.title });
          button.createEl("small", { text: new Date(draft.updated).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) });
          button.addEventListener("click", () => { this.returnKey = "drafts"; this.show("polish", undefined, draft); });
        }
        recent.createEl("small", { cls: "y-tools-hint", text: "Up to 4 drafts · 30 min in memory" });
      }
      const add = (title: string, actions: readonly (readonly [ToolMode, string, string])[], custom = false) => {
        let grid: HTMLElement | undefined;
        actions.forEach(([mode, icon, name], i) => {
          if (!matchesTool(this.query, title, name, custom ? undefined : mode)) return;
          if (!custom && title !== "Pinned" && pins.includes(mode)) return;
          if (!grid) { library.createEl("h3", { text: title }); grid = library.createDiv({ cls: "y-tools-grid" }); }
          const key = custom ? "command-" + name : mode;
          const tile = grid.createEl("button", { cls: "y-tools-tile", attr: { type: "button", "data-tool": mode, "data-entry": key } });
          setIcon(tile.createSpan({ cls: "y-tools-symbol", attr: { "aria-hidden": "true" } }), icon);
          tile.createSpan({ text: name });
          tile.addEventListener("click", () => {
            this.scroll = library.scrollTop;
            this.returnKey = key;
            this.show(mode, custom ? i : undefined);
          });
        });
      };
      if (pins.length) add("Pinned", pins.flatMap(mode => entries.filter(item => item[0] === mode)));
      if (!this.group || this.group === "Saved") {
        const saved = this.work.savedActions;
        add("Saved", (all ? saved.slice(0, 3) : saved).map(action => ["custom", "star", action.name] as const), true);
        if (all && saved.length > 3) library.createEl("button", { cls: "y-tools-more", text: "All saved commands (" + saved.length + ")" })
          .addEventListener("click", () => { groups.value = "Saved"; draw(); });
        if (this.group === "Saved") add("Write", entries.filter(item => item[0] === "custom"));
      }
      for (const [heading, rows] of sections) if (!this.group || this.group === heading) add(heading, rows);
      if (!library.children.length) library.createEl("p", { text: "No matching tools.", attr: { role: "status" } });
      if (!all) quick.createEl("button", { cls: "y-tools-more", text: "Clear filters" }).addEventListener("click", () => {
        groups.value = search.value = "";
        draw();
        search.focus();
      });
      library.scrollTop = 0;
    };
    search.addEventListener("input", draw);
    groups.addEventListener("change", draw);
    search.addEventListener("keydown", event => {
      if (event.isComposing || !["Enter", "ArrowDown"].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      const first = library.querySelector<HTMLButtonElement>(".y-tools-tile");
      if (event.key === "Enter") first?.click();
      else first?.focus();
    });
    draw();
    library.scrollTop = this.scroll;
    const tile = Array.from(library.querySelectorAll<HTMLButtonElement>("[data-entry]")).find(item => item.dataset.entry === this.returnKey);
    const target = this.returnKey === "drafts" ? quick.querySelector<HTMLElement>("summary") : tile;
    if (target) {
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "nearest" });
    }
  }
  private show(mode: ToolMode, saved?: number, draft?: WritingDraft): void {
    const epoch = ++this.page, el = this.contentEl;
    const current = () => this.active && epoch === this.page;
    el.empty();
    this.setTitle(draft ? "Recent draft" : entries.find(row => row[0] === mode)?.[2] ?? "Note tools");
    const row = el.createDiv({ cls: "y-tools-row y-tools-navigation" });
    const back = row.createEl("button", { text: "All tools" });
    let dirty: (() => boolean) | undefined;
    this.beforeLeaving = proceed => {
      if (!current()) return;
      if (!dirty?.()) { proceed(); return; }
      if (el.querySelector(".y-command-warning")) return;
      const warning = row.createDiv({ cls: "y-tools-row y-command-warning" });
      panel.inert = true;
      back.disabled = true;
      warning.createSpan({ text: "Discard unsaved command edits?" });
      const keep = warning.createEl("button", { text: "Keep editing" });
      keep.addEventListener("click", () => {
        if (!current() || !warning.isConnected) return;
        panel.inert = false;
        back.disabled = false;
        warning.remove();
        back.focus();
      });
      warning.createEl("button", { text: "Discard edits" }).addEventListener("click", () => {
        if (current() && warning.isConnected) proceed();
      });
      keep.focus();
    };
    back.addEventListener("click", () => this.beforeLeaving?.(() => this.home()));
    row.createSpan({ cls: "y-tools-hint", text: (this.reference ? "Selection · " : "") + (this.path ?? "No note") });
    if (!draft && saved === undefined) {
      const pin = row.createEl("button", { cls: "y-pin-tool", attr: { type: "button" } });
      const refreshPin = () => {
        const pinned = this.work.pinnedTools.includes(mode);
        pin.setAttribute("aria-label", pinned ? "Unpin tool" : "Pin tool");
        pin.setAttribute("aria-pressed", String(pinned));
        pin.empty();
        setIcon(pin, pinned ? "pin-off" : "pin");
      };
      refreshPin();
      pin.addEventListener("click", () => {
        if (pin.disabled || !current()) return;
        pin.disabled = true;
        void this.work.toggleToolPin(mode).then(() => {
          if (current()) { refreshPin(); status(this.work.pinnedTools.includes(mode) ? "Pinned on this device." : "Tool unpinned."); }
        }).catch((error: unknown) => status(error instanceof Error ? error.message : "The pin could not be saved."))
          .finally(() => { pin.disabled = false; });
      });
    }
    const scope = el.createEl("details", { cls: "y-tools-access" });
    scope.createEl("summary", { text: MODE_LABELS[this.work.mode] + " · Read " + SCOPE_LABELS[this.work.readScope] });
    scope.createEl("p", { text: "Write target · " + (this.work.mode === "ask" ? "Disabled" : WRITE_SCOPE_LABELS[this.work.writeScope]) +
      " · Output folder · " + (this.work.outputFolder || "Vault root") + ". Adjust permissions in Yoofloe settings. Lists use up to 2,000 permitted notes." });
    const panel = el.createDiv({ cls: "y-tools-page" });
    if (this.work.mode === "ask") scope.querySelector("summary")?.appendText(" · Read only");
    else if (this.work.writeScope === "current" && ["cards", "quiz", "glossary", "canvas", "tasks", "report", "index", "daily"].includes(mode))
      scope.querySelector("summary")?.appendText(" · New files disabled");
    const message = el.createDiv({ cls: "y-tools-status", attr: { role: "status", "aria-live": "polite" } });
    const status = (value: string) => { if (current()) message.setText(value); };
    const confirm = (request: Approval) => new Promise<boolean>(resolve => {
      if (!current() || this.confirmation || el.ownerDocument.hidden) { resolve(false); return; }
      this.confirmation = new ToolConfirmation(this.app, request, accepted => {
        this.confirmation = undefined;
        resolve(accepted && current());
      });
      this.confirmation.open();
    });
    const open = async (path: string, line: number) => {
      const file = this.app.vault.getFileByPath(path);
      if (!current() || !file || file.path !== path) throw Error("This note is no longer available.");
      const leaf = this.app.workspace.getLeaf(false);
      this.suspended = true;
      this.close();
      await leaf.openFile(file, { active: true, eState: { line: line - 1 } });
      if (leaf.view instanceof MarkdownView && leaf.view.file === file && leaf.view.getMode() === "source") {
        const pos = { line: Math.min(leaf.view.editor.lastLine(), line - 1), ch: 0 };
        leaf.view.editor.setCursor(pos);
        leaf.view.editor.scrollIntoView({ from: pos, to: pos }, true);
      }
    };
    let ctx: ToolSession;
    try {
      ctx = new ToolSession(this.app, this.work, this.path, this.reference,
        { current, visible: () => !el.ownerDocument.hidden, visibilityRevision: () => this.visibilityRevision, status, confirm, open,
          pending: busy => { back.disabled = busy; panel.inert = busy; } });
      this.resumePage = () => ctx.current() && panel.isConnected;
    } catch (error) {
      status(error instanceof Error ? error.message : "Check the selected folder.");
      return;
    }
    void (draft ? Promise.resolve() : ctx.prepare()).then(async () => {
      if (!ctx.current()) return;
      if (draft) { await restoreDraft(panel, ctx, this.work, draft); return; }
      if (mode === "related" || mode === "search" || mode === "duplicates") renderDiscovery(panel, ctx, mode);
      else if (mode === "inbox" || mode === "properties" || mode === "report" || mode === "tasks") renderProductivity(panel, ctx, mode);
      else if (mode === "cards" || mode === "quiz" || mode === "glossary" || mode === "canvas") renderStudy(panel, ctx, mode);
      else if (mode === "daily" || mode === "index" || mode === "rediscover" || mode === "unfinished") renderLibraryTool(panel, ctx, mode);
      else if (mode in writingTools) dirty = renderWriting(panel, ctx, this.work, mode, saved);
      panel.scrollTop = 0;
      back.focus({ preventScroll: true });
    }).catch((error: unknown) => status(error instanceof Error ? error.message : "The tool could not open."));
  }
}
