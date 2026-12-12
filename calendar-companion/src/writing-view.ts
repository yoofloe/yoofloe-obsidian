import type { AiWorkspace } from "./workspace";
import type { ToolSession } from "./tool-session";
import type { ToolContext, ToolFile } from "./tool-context";
import { commandEditor } from "./command-editor";
import { allowedPath } from "./agent-policy";
import type { WritingDraft, DraftSource } from "./tool-library";
import { todayLabel, unfinished, writingInstruction, writingTools, type WritingMode } from "./smart-actions";

function button(parent: HTMLElement, label: string, ctx: ToolContext, action: () => void | Promise<void>, primary = false) {
  const b = parent.createEl("button", { text: label, cls: primary ? "mod-cta" : "", attr: { type: "button" } });
  b.addEventListener("click", () => {
    if (b.disabled || !ctx.current()) return;
    b.disabled = true;
    void Promise.resolve().then(action).catch((error: unknown) => ctx.status(error instanceof Error ? error.message : "The action failed."))
      .finally(() => { if (ctx.current() && b.isConnected) b.disabled = false; });
  });
  return b;
}
function field(parent: HTMLElement, label: string, placeholder: string, multiple = false) {
  const wrap = parent.createEl("label", { cls: "y-tools-field", text: label });
  const control = multiple ? wrap.createEl("textarea") : wrap.createEl("input", { type: "text" });
  control.addClass("y-tools-input");
  control.placeholder = placeholder;
  return control;
}

function sourcePicker(parent: HTMLElement, ctx: ToolContext, title: string) {
  const files = ctx.files().filter(file => file.path !== ctx.source?.path);
  const search = field(parent, title, "Filter notes by path");
  const select = parent.createEl("select", { cls: "y-tools-input", attr: { "aria-label": title } });
  const update = () => {
    select.empty();
    select.createEl("option", { value: "", text: files.length ? "Choose a note" : "No other notes in scope" });
    const query = search.value.toLowerCase();
    for (const file of files.filter(item => item.path.toLowerCase().includes(query)).slice(0, 60))
      select.createEl("option", { value: file.path, text: file.path });
  };
  search.addEventListener("input", update);
  update();
  return select;
}

function showDraft(parent: HTMLElement, ctx: ToolSession, title: string, text: string, original?: string, replace = false,
  work?: AiWorkspace, draft?: WritingDraft) {
  parent.empty();
  const head = parent.createDiv({ cls: "y-tools-row y-result-head" });
  head.createEl("strong", { text: draft?.title ?? title });
  if (draft && original === undefined)
    head.createEl("small", { cls: "y-tools-hint", text: "The source or selection changed. In-place editing is disabled." });
  const result = field(parent, "Result", "", true);
  result.value = text;
  result.addClass("y-tools-output");
  button(head, "Copy", ctx, async () => {
    const clipboard = parent.ownerDocument.defaultView?.navigator.clipboard;
    if (!clipboard) throw Error("Select the text to copy this result.");
    await clipboard.writeText(result.value);
    ctx.status("Copied.");
  });
  const source = ctx.source;
  if (source && original !== undefined && ctx.editableSource) {
    if (replace) button(head, ctx.selection ? "Replace selection" : "Replace note", ctx, () => ctx.replace(source.path, original, result.value, draft?.sources[1]), true);
    button(head, ctx.selection ? "Insert after selection" : "Append to note", ctx, () => {
      if (!result.value.trim()) throw Error("Enter some text to add.");
      return ctx.append(source.path, original, result.value, draft?.sources[1]);
    }, !replace);
  }
  let name: HTMLInputElement | undefined;
  if (ctx.canCreate) {
    const save = parent.createDiv({ cls: "y-tools-row" });
    name = save.createEl("input", { cls: "y-tools-input", type: "text", attr: { "aria-label": "New note filename", maxlength: "128" } });
    name.value = draft?.name ?? filename(title);
    button(save, "Save new note", ctx, () => ctx.create(name?.value ?? "", result.value));
  }
  if (work && draft) {
    const saved = parent.createDiv({ cls: "y-tools-row y-result-memory" });
    const hint = saved.createEl("small", { cls: "y-tools-hint", attr: { role: "status" } });
    const forget = button(saved, "Discard", ctx, () => {
      if (confirm.isConnected && !confirm.hidden) return;
      confirm.hidden = false;
      cancel.focus();
    });
    const confirm = saved.createDiv({ cls: "y-tools-row" });
    confirm.hidden = true;
    const cancel = button(confirm, "Keep", ctx, () => { confirm.hidden = true; forget.focus(); });
    button(confirm, "Discard draft", ctx, () => {
      work.writingDrafts.forget(draft);
      parent.empty();
      ctx.status("Draft discarded. Saved notes are unchanged.");
    });
    const keep = () => {
      if (!ctx.current()) return;
      draft.text = result.value;
      if (name) draft.name = name.value;
      const kept = work.writingDrafts.remember(draft);
      hint.setText(kept ? "Recent drafts · 30 min in memory" : "Not kept in recent drafts. Copy this result before leaving.");
    };
    result.addEventListener("input", keep);
    name?.addEventListener("input", keep);
    if (draft.updated) hint.setText("Recent drafts · 30 min in memory");
    else keep();
  }
  head.scrollIntoView({ block: "start" });
}

function filename(title: string): string {
  return title.replace(/[\\/:*?"<>|]/g, "-").slice(0, 105) + ".md";
}

/** Scope and file identity are checked again on entry. Only the original
 * version of a source can be used to apply a restored draft in place. */
export async function restoreDraft(parent: HTMLElement, ctx: ToolSession, work: AiWorkspace, draft: WritingDraft) {
  const primary = draft.sources[0];
  if (!ctx.source || primary.path !== ctx.source.path || !work.writingDrafts.list(work.library.active).includes(draft))
    throw Error("The draft is unavailable or has expired.");
  let original: string | undefined;
  let fresh = ctx.selectionKey === draft.selection;
  for (const source of draft.sources) {
    if (ctx.app.vault.getFileByPath(source.path) !== source.identity ||
        !allowedPath(work.toolPolicy(primary.path), source.path, "read")) throw Error("A source moved or is outside the current read scope.");
    if (fresh) {
      try {
        const value = await ctx.read(source.path);
        if (ctx.reviewDigest(source.path) !== source.digest) fresh = false;
        if (source === primary) {
          original = value;
          if (draft.selection) ctx.selection = value;
        }
      } catch {
        // A stale selection must not prevent copying the previous result.
        fresh = false;
      }
    }
  }
  if (!ctx.current()) return;
  if (!work.writingDrafts.list(work.library.active).includes(draft) ||
      draft.sources.some(source => ctx.app.vault.getFileByPath(source.path) !== source.identity))
    throw Error("The draft expired or its source moved.");
  showDraft(parent, ctx, draft.title, draft.text, fresh ? original : undefined, draft.replace, work, draft);
}

export function renderWriting(panel: HTMLElement, ctx: ToolSession, work: AiWorkspace, mode: WritingMode, saved?: number): (() => boolean) | undefined {
  const extra = mode === "template" || mode === "compare" ? sourcePicker(panel, ctx, mode === "template" ? "Template note" : "Compare with") : null;
  const editor = mode === "custom" ? commandEditor(panel, ctx, work, saved) : undefined;
  const translate = mode === "translate";
  const direction = editor ? null : field(panel, translate ? "Translate into" : "Additional instructions (optional)",
    translate ? "For example, Korean" : "Describe the result you want");
  if (direction) direction.maxLength = 3000;
  const source = ctx.source;
  if (!source) {
    panel.createEl("p", { cls: "y-tools-hint", text: "Open a Markdown note within the read scope to run this action." });
    return editor ? () => editor.dirty() : undefined;
  }
  const run = panel.createDiv({ cls: "y-tools-row" });
  const result = panel.createDiv();
  button(run, "Preview request", ctx, async () => {
    const instruction = writingInstruction(mode, editor?.instruction() ?? direction?.value ?? "");
    const label = editor?.name() || writingTools[mode][0];
    const second = extra?.value;
    if (extra && !second) throw Error("Choose a second note inside the read scope.");
    const before = await ctx.read(source.path);
    let data = before;
    if (second) data = JSON.stringify({ source: before, [mode === "template" ? "template" : "comparison"]: await ctx.read(second) });
    const paths = second ? [source.path, second] : [source.path];
    const sources: DraftSource[] = paths.map(path => {
      const digest = ctx.reviewDigest(path), identity = ctx.app.vault.getFileByPath(path);
      if (!digest || !identity) throw Error("Refresh the source first.");
      return { path, digest, identity };
    });
    const answer = await ctx.ask(instruction, data, paths);
    if (!ctx.current()) return;
    const replace = !["quality", "compare", "continue"].includes(mode);
    const draft: WritingDraft = { title: label, name: filename(source.title + " - " + label), text: answer,
      updated: 0, sources, selection: ctx.selectionKey, conversation: work.library.active, replace };
    showDraft(result, ctx, label, answer, before, replace, work, draft);
  }, true);
  return editor ? () => editor.dirty() : undefined;
}

function link(file: ToolFile) { return "[[" + file.path.slice(0, -3) + "]]"; }
export function renderLibraryTool(panel: HTMLElement, ctx: ToolSession, mode: "index" | "rediscover" | "daily" | "unfinished") {
  const files = ctx.files().sort((a, b) => b.mtime - a.mtime);
  const now = new Date();
  const today = todayLabel(now);
  if (mode === "unfinished") {
    panel.createEl("p", { cls: "y-tools-hint", text: "Find open tasks, empty headings and unfinished sections in the first 6,000 lines of this note." });
    const list = panel.createDiv({ cls: "y-tools-list" });
    button(panel, "Find unfinished work", ctx, async () => {
      if (!ctx.source) throw Error("Open an in-scope Markdown note first.");
      const path = ctx.source.path;
      const rows = unfinished(await ctx.read(path));
      if (!ctx.current()) return;
      list.empty();
      for (const row of rows) button(list, row.line + " · " + row.text, ctx, () => ctx.open(path, row.line));
      ctx.status(rows.length ? "Showing up to 25 matches." : "No matches in the scanned lines.");
    });
    return;
  }
  if (mode === "rediscover") {
    panel.createEl("p", { cls: "y-tools-hint", text: "Past anniversaries and notes untouched for at least 30 days, by last edit." });
    const past = files.filter(f => f.mtime > 0 && now.getTime() - f.mtime >= 30 * 86400000);
    const sameDay = (f: ToolFile) => todayLabel(new Date(f.mtime)).slice(5) === today.slice(5);
    const list = panel.createDiv({ cls: "y-tools-list" });
    const render = (offset: number) => {
      list.empty();
      for (const file of past.slice(offset, offset + 12))
        button(list, todayLabel(new Date(file.mtime)) + " · " + file.path, ctx, () => ctx.open(file.path));
      if (offset + 12 < past.length) button(list, "Show older notes", ctx, () => render(offset + 12));
      else if (!past.length) list.createEl("p", { text: "No older notes in this scope." });
    };
    past.sort((a, b) => Number(sameDay(b)) - Number(sameDay(a)));
    render(0);
    return;
  }
  const filter = field(panel, "Filter by folder or title", "All notes in scope");
  const row = panel.createDiv({ cls: "y-tools-row" }), result = panel.createDiv();
  const daily = mode === "daily";
  const limit = daily ? 8 : 100;
  const count = panel.createEl("p", { cls: "y-tools-hint" });
  const selected = () => files.filter(f => f.path.toLowerCase().includes(filter.value.toLowerCase())).slice(0, limit);
  const refresh = () => count.setText("Using " + selected().length + " most recent matches (up to " + limit + ").");
  filter.addEventListener("input", refresh);
  refresh();
  button(row, daily ? "Prepare daily note" : "Build index", ctx, async () => {
    const sources = selected();
    const lines: string[] = [];
    let incomplete = 0;
    for (const file of sources) {
      if (!daily) { lines.push("- " + link(file)); continue; }
      try {
        const text = await ctx.read(file.path);
        for (const task of unfinished(text).filter(item => /^[-*+]\s+\[ \]/.test(item.text)))
          lines.push(task.text + " · " + link(file));
      } catch { incomplete++; }
      if (!ctx.current()) return;
    }
    const header = daily ? today : "Note index";
    const text = "# " + header + "\n\n" + (daily ? "## Priorities\n\n- [ ] \n\n## Open tasks\n\n" : "") + lines.join("\n") +
      (daily ? "\n\n## Notes\n" : "");
    showDraft(result, ctx, header, text);
    if (incomplete) ctx.status(incomplete + " notes skipped because they could not be read.");
  });
  if (!daily) button(row, "Group with AI", ctx, async () => {
    const group = selected();
    const input = group.map(link).join("\n");
    const text = await ctx.ask("Group these note links into a concise Markdown topic index. Preserve every link exactly once. Do not invent links.", input, group.map(file => file.path), true);
    if (ctx.current()) showDraft(result, ctx, "Topic index", text);
  });
}
