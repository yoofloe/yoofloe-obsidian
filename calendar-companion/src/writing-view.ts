import type { AiWorkspace } from "./workspace";
import type { ToolSession } from "./tool-session";
import type { ToolContext, ToolFile } from "./tool-context";
import { COMMAND_LIMIT, todayLabel, unfinished, writingInstruction, writingTools, type WritingMode } from "./smart-actions";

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

function showDraft(parent: HTMLElement, ctx: ToolSession, title: string, text: string, original?: string, replace = false) {
  parent.empty();
  const result = field(parent, "Result", "", true);
  result.value = text;
  result.addClass("y-tools-output");
  const row = parent.createDiv({ cls: "y-tools-row" });
  const source = ctx.source;
  if (source && original !== undefined) {
    if (replace) button(row, ctx.selection ? "Replace selection" : "Replace note", ctx, () => ctx.replace(source.path, original, result.value));
    button(row, ctx.selection ? "Insert after selection" : "Append to note", ctx, () => {
      if (!result.value.trim()) throw Error("Enter some text to add.");
      return ctx.append(source.path, original, result.value);
    });
  }
  button(row, "Copy", ctx, async () => { await navigator.clipboard.writeText(result.value); ctx.status("Copied."); });
  const save = parent.createDiv({ cls: "y-tools-row" });
  const name = save.createEl("input", { cls: "y-tools-input", type: "text", attr: { "aria-label": "New note filename" } });
  name.value = title.replace(/[\\/:*?"<>|]/g, "-").slice(0, 105) + ".md";
  button(save, "Save new note", ctx, () => ctx.create(name.value, result.value));
  result.focus({ preventScroll: true });
  result.scrollIntoView({ block: "nearest" });
}

export function renderWriting(panel: HTMLElement, ctx: ToolSession, work: AiWorkspace, mode: WritingMode, saved?: number): void {
  let index = saved;
  const extra = mode === "template" || mode === "compare" ? sourcePicker(panel, ctx, mode === "template" ? "Template note" : "Compare with") : null;
  let name: HTMLInputElement | HTMLTextAreaElement | undefined;
  let commands: HTMLSelectElement | undefined;
  if (mode === "custom") {
    commands = panel.createEl("select", { cls: "y-tools-input", attr: { "aria-label": "Saved commands" } });
    commands.createEl("option", { text: "New command", value: "" });
    work.savedActions.forEach((item, i) => commands?.createEl("option", { value: String(i), text: item.name }));
    commands.value = index === undefined ? "" : String(index);
    name = field(panel, "Command name", "For example, meeting notes");
    name.maxLength = 50;
  }
  const translate = mode === "translate";
  const direction = field(panel, translate ? "Translate into" : mode === "custom" ? "Instructions" : "Additional instructions (optional)",
    translate ? "For example, Korean" : "Describe the result you want", mode === "custom");
  direction.maxLength = 3000;
  if (commands && name) {
    const populate = () => {
      const current = index === undefined ? undefined : work.savedActions[index];
      if (name) name.value = current?.name ?? "";
      direction.value = current?.instruction ?? "";
    };
    populate();
    commands.addEventListener("change", () => {
      index = commands?.value ? Number(commands.value) : undefined;
      populate();
    });
    const actions = panel.createDiv({ cls: "y-tools-row" });
    button(actions, "Save command", ctx, async () => {
      const next = [...work.savedActions];
      const at = index ?? next.length;
      next[at] = { name: name?.value ?? "", instruction: direction.value };
      await work.saveActions(next);
      if (ctx.current()) { panel.empty(); renderWriting(panel, ctx, work, mode, at); ctx.status("Command saved on this device."); }
    });
    button(actions, "Remove…", ctx, () => {
      const at = index;
      if (at === undefined) throw Error("Choose a saved command.");
      const confirm = actions.createDiv({ cls: "y-tools-row" });
      confirm.createSpan({ text: "Remove “" + work.savedActions[at].name + "”?" });
      button(confirm, "Cancel", ctx, () => confirm.remove());
      button(confirm, "Remove", ctx, async () => {
        await work.saveActions(work.savedActions.filter((_, i) => i !== at));
        if (ctx.current()) { panel.empty(); renderWriting(panel, ctx, work, mode); ctx.status("Command removed."); }
      });
    });
    panel.createEl("small", { cls: "y-tools-hint", text: "Up to " + COMMAND_LIMIT + " commands on this device. Saving does not call OpenAI." });
  }
  const source = ctx.source;
  if (!source) {
    panel.createEl("p", { cls: "y-tools-hint", text: "Open a Markdown note within the read scope to run this action." });
    return;
  }
  const run = panel.createDiv({ cls: "y-tools-row" });
  const result = panel.createDiv();
  button(run, "Preview request", ctx, async () => {
    const instruction = writingInstruction(mode, direction.value);
    const second = extra?.value;
    if (extra && !second) throw Error("Choose a second note inside the read scope.");
    const before = await ctx.read(source.path);
    let data = before;
    if (second) data = JSON.stringify({ source: before, [mode === "template" ? "template" : "comparison"]: await ctx.read(second) });
    const answer = await ctx.ask(instruction, data);
    if (ctx.current()) showDraft(result, ctx, source.title + " - " + writingTools[mode][0], answer, before,
      !["quality", "compare", "continue"].includes(mode));
  }, true);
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
    const input = selected().map(link).join("\n");
    const text = await ctx.ask("Group these note links into a concise Markdown topic index. Preserve every link exactly once. Do not invent links.", input);
    if (ctx.current()) showDraft(result, ctx, "Topic index", text);
  });
}
