import { App, MarkdownView, Modal, Notice, setIcon } from "obsidian";
import { MODE_LABELS, SCOPE_LABELS, WRITE_SCOPE_LABELS } from "./agent-policy";
import type { AiWorkspace } from "./workspace";
import type { SelectionReference } from "./selection-reference";
import { ToolSession, type Approval } from "./tool-session";
import { showChange } from "./vault-change-review-modal";
import { renderDiscovery } from "./discovery-view";
import { renderProductivity } from "./productivity-view";
import { renderStudy } from "./study-view";
import { renderLibraryTool, renderWriting } from "./writing-view";
import { writingTools } from "./smart-actions";

const sections = [
  ["Write", [
    ["polish", "pen-line", "Improve writing"], ["shorten", "align-left", "Summarize"],
    ["translate", "languages", "Translate"], ["expand", "unfold-vertical", "Expand"],
    ["continue", "text-cursor", "Continue writing"], ["table", "table-2", "Make a table"],
    ["format", "list", "Clean up formatting"], ["template", "layout-template", "Fill a template"],
    ["quality", "list-checks", "Review quality"], ["custom", "square-terminal", "My commands"]
  ]],
  ["Connect", [
    ["related", "link", "Related notes"], ["search", "search", "Search with sources"],
    ["duplicates", "copy-check", "Find duplicates"], ["compare", "columns-2", "Compare notes"],
    ["index", "list-tree", "Note index"], ["rediscover", "history", "Rediscover notes"]
  ]],
  ["Organize", [
    ["inbox", "inbox", "Smart inbox"], ["properties", "tags", "Tags and properties"],
    ["tasks", "list-todo", "Extract tasks"], ["report", "chart-column", "Activity report"],
    ["daily", "calendar-days", "Daily note"], ["unfinished", "circle-dashed", "Unfinished work"]
  ]],
  ["Study", [
    ["cards", "layers", "Flashcards"], ["quiz", "circle-help", "Quiz"],
    ["glossary", "book-open", "Glossary"], ["canvas", "network", "Concept canvas"]
  ]]
] as const;
export type ToolMode = typeof sections[number][1][number][0];
const entries = sections.flatMap(([, items]) => [...items]);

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
  private suspended = false;
  private expires?: number;
  private resumePage?: () => boolean;
  private jumpNotice?: Notice;
  resume(): void {
    if (this.suspended && !this.active) this.open();
  }
  discard(): void {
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
  private home(focus?: ToolMode): void {
    this.page++;
    this.resumePage = undefined;
    this.setTitle("Note tools");
    const el = this.contentEl;
    el.empty();
    const search = el.createEl("input", { type: "search", cls: "y-tools-input", attr: { placeholder: "Find a tool or command…", "aria-label": "Find a tool or command" } });
    search.value = this.query;
    const library = el.createDiv({ cls: "y-tools-library" });
    const draw = () => {
      this.query = search.value;
      library.empty();
      const add = (title: string, actions: readonly (readonly [ToolMode, string, string])[], custom = false) => {
        let grid: HTMLElement | undefined;
        actions.forEach(([mode, icon, name], i) => {
          if (!(title + " " + name).toLowerCase().includes(this.query.trim().toLowerCase())) return;
          if (!grid) { library.createEl("h3", { text: title }); grid = library.createDiv({ cls: "y-tools-grid" }); }
          const button = grid.createEl("button", { cls: "y-tools-tile", attr: { type: "button", "data-tool": mode } });
          setIcon(button.createSpan({ cls: "y-tools-symbol", attr: { "aria-hidden": "true" } }), icon);
          button.createSpan({ text: name });
          button.addEventListener("click", () => this.show(mode, custom ? i : undefined));
        });
      };
      add("Saved", this.work.savedActions.map(action => ["custom", "star", action.name] as const), true);
      for (const [heading, rows] of sections) add(heading, rows);
      if (!library.children.length) library.createEl("p", { text: "No matching tools." });
    };
    search.addEventListener("input", draw);
    search.addEventListener("keydown", event => {
      if (event.key === "Enter" && !event.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        library.querySelector<HTMLButtonElement>("button")?.click();
      }
    });
    draw();
    if (focus) library.querySelector<HTMLButtonElement>('[data-tool="' + focus + '"]')?.focus();
  }
  private show(mode: ToolMode, saved?: number): void {
    const epoch = ++this.page, el = this.contentEl;
    const current = () => this.active && epoch === this.page;
    el.empty();
    this.setTitle(entries.find(row => row[0] === mode)?.[2] ?? "Note tools");
    const row = el.createDiv({ cls: "y-tools-row y-tools-navigation" });
    const back = row.createEl("button", { text: "All tools" });
    back.addEventListener("click", () => this.home(mode));
    row.createSpan({ cls: "y-tools-hint", text: (this.reference ? "Selection · " : "") + (this.path ?? "No note") });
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
        { current, visible: () => !el.ownerDocument.hidden, status, confirm, open,
          pending: busy => { back.disabled = busy; panel.inert = busy; } });
      this.resumePage = () => ctx.current() && panel.isConnected;
    } catch (error) {
      status(error instanceof Error ? error.message : "Check the selected folder.");
      return;
    }
    void ctx.prepare().then(() => {
      if (!ctx.current()) return;
      if (mode === "related" || mode === "search" || mode === "duplicates") renderDiscovery(panel, ctx, mode);
      else if (mode === "inbox" || mode === "properties" || mode === "report" || mode === "tasks") renderProductivity(panel, ctx, mode);
      else if (mode === "cards" || mode === "quiz" || mode === "glossary" || mode === "canvas") renderStudy(panel, ctx, mode);
      else if (mode === "daily" || mode === "index" || mode === "rediscover" || mode === "unfinished") renderLibraryTool(panel, ctx, mode);
      else if (mode in writingTools) renderWriting(panel, ctx, this.work, mode, saved);
      panel.scrollTop = 0;
      back.focus({ preventScroll: true });
    }).catch((error: unknown) => status(error instanceof Error ? error.message : "The tool could not open."));
  }
}
