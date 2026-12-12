import { parseYaml } from "obsidian";
import type { ToolContext, ToolFile } from "./tool-context";
import { draftMarkdown, eligible, folderIndex, localDate, localEntries, MAX_ENTRIES, MAX_SOURCES, moveTarget, prepareSuggestions, proposedProperties, reportRange, scanSource, suggestedDestination, suggestLocal, type Entry, type Period, type ProductivityMode, type Source, type Suggestion } from "./productivity";

function hint(parent: HTMLElement, text: string): HTMLElement {
  return parent.createEl("p", { cls: "y-tools-hint", text });
}

function field(parent: HTMLElement, name: string, value: string): HTMLInputElement {
  const label = parent.createEl("label", { cls: "y-product-field", text: name });
  const control = label.createEl("input", { cls: "y-tools-input", type: "text" });
  control.value = value;
  return control;
}

function readProperties(raw: string): Record<string, unknown> {
  const text = raw.replace(/^\uFEFF/, "");
  if (!/^---[ \t]*\r?\n/.test(text)) return {};
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (!frontmatter || frontmatter[1].length > 32000) throw Error("Check this note’s existing properties first.");
  const found: unknown = parseYaml(frontmatter[1]);
  if (found === null) return {};
  if (!found || typeof found !== "object" || Array.isArray(found)) throw Error("Existing properties must be a mapping.");
  return found as Record<string, unknown>;
}

export function renderProductivity(panel: HTMLElement, ctx: ToolContext, mode: ProductivityMode): void {
  const isReport = mode === "report";
  const organize = mode === "inbox" || mode === "properties";
  const selectedText = (file: ToolFile) => Boolean(ctx.selection && file.path === ctx.source?.path);
  const files = ctx.files();
  const selected = new Set<string>();
  const root = panel.createDiv({ cls: "y-productivity" });
  const current = () => ctx.current() && panel.contains(root);
  let busy = false;
  const perform = async (run: () => Promise<void>) => {
    if (busy || !current()) return;
    busy = true;
    const controls = Array.from(root.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLSelectElement>("button:enabled, input:enabled, select:enabled"));
    for (const control of controls) control.disabled = true;
    root.setAttribute("aria-busy", "true");
    try { await run(); }
    catch (error) { if (current()) ctx.status(error instanceof Error ? error.message : "Could not finish the action."); }
    finally {
      busy = false;
      root.removeAttribute("aria-busy");
      for (const control of controls) control.disabled = false;
      if (current()) sync();
    }
  };
  const button = (parent: HTMLElement, label: string, run: () => Promise<void>, primary = false) => {
    const control = parent.createEl("button", { text: label, cls: primary ? "mod-cta" : "", attr: { type: "button" } });
    control.addEventListener("click", () => { void perform(run); });
    return control;
  };
  const intro = {
    inbox: "Find a title and an existing destination for each note. Review moves individually. Links are not rewritten.",
    properties: "Add tags, a category and a summary. Existing values are kept. Review each note separately.",
    report: "Choose notes by last modified date. Local previews show an excerpt and open tasks. AI can summarize the selected excerpts.",
    tasks: "Collect open checkboxes locally or use AI to identify other commitments. Save a separate checklist and keep the original notes.",
  };
  hint(root, intro[mode]);
  let period: Period = "week", day = localDate(new Date());
  let periodLabel = "", candidates: ToolFile[] = [];
  if (isReport) {
    const row = root.createDiv({ cls: "y-tools-row" });
    const picker = row.createEl("select", { attr: { "aria-label": "Report period" } });
    for (const [value, text] of [["day", "Day"], ["week", "Week"], ["month", "Month"]]) picker.createEl("option", { value, text });
    picker.value = period;
    const date = row.createEl("input", { type: "date", attr: { "aria-label": "Date in period" } });
    date.value = day;
    date.addEventListener("change", () => { day = date.value; reset(); });
    picker.addEventListener("change", () => { period = picker.value as Period; reset(); });
  }
  const span = hint(root, "");
  const sources = root.createEl("details", { cls: "y-tools-card" });
  const header = sources.createEl("summary");
  const search = sources.createEl("input", { type: "search", cls: "y-tools-input",
    placeholder: "Filter by title or path", attr: { "aria-label": "Filter notes" } });
  const tools = sources.createDiv({ cls: "y-tools-row" });
  const addVisible = tools.createEl("button", { text: "Select recent", attr: { type: "button" } });
  const clear = tools.createEl("button", { text: "Clear", attr: { type: "button" } });
  const count = tools.createSpan({ cls: "y-tools-hint", attr: { role: "status" } });
  const list = sources.createDiv({ cls: "y-tools-list y-product-files" });
  const actions = root.createDiv({ cls: "y-tools-row" });
  const local = button(actions, "Preview locally", () => preview(false), true);
  const ai = button(actions, isReport ? "Summarize with AI" : mode === "tasks" ? "Extract with AI" : "Suggest with AI", () => preview(true));
  const result = root.createDiv({ cls: "y-product-result" });
  function sync() {
    local.disabled = ai.disabled = !selected.size || busy;
    clear.disabled = selected.size === 0;
    addVisible.disabled = selected.size >= MAX_SOURCES || !candidates.length;
    count.setText(selected.size + " / " + MAX_SOURCES);
    header.setText(selected.size === 1 ? [...selected][0] : selected.size ? selected.size + " notes selected" : "Choose notes");
    list.querySelectorAll<HTMLInputElement>("input").forEach(box => {
      box.checked = selected.has(box.value);
      box.disabled = busy || !box.checked && selected.size >= MAX_SOURCES;
    });
  }
  function filtered() {
    const query = search.value.trim().toLowerCase();
    return query ? candidates.filter(file => file.path.toLowerCase().includes(query)) : candidates;
  }
  function showList() {
    list.empty();
    const matches = filtered();
    if (!matches.length) hint(list, "No matching notes.");
    for (const file of matches.slice(0, 40)) {
      const row = list.createEl("label", { cls: "y-product-choice" });
      const box = row.createEl("input", { type: "checkbox", value: file.path });
      row.createSpan({ text: file.path + (selectedText(file) ? " · selection" : "") });
      box.addEventListener("change", () => {
        if (box.checked && selected.size < MAX_SOURCES) selected.add(file.path);
        else selected.delete(file.path);
        result.empty(); sync();
      });
    }
    if (matches.length > 40) hint(list, "Showing 40 of " + matches.length + ". Narrow the filter to see more.");
    sync();
  }
  function reset() {
    selected.clear(); result.empty(); search.value = "";
    try {
      const range = isReport ? reportRange(period, day) : undefined;
      periodLabel = range?.label ?? "";
      candidates = eligible(files, range).filter(file => !(organize && selectedText(file)));
      const focus = candidates.find(file => file.path === ctx.source?.path);
      if (focus) selected.add(focus.path);
      const note = organize && ctx.selection ? " Attach a whole note to change it." : "";
      span.setText((periodLabel ? periodLabel + " · " : "") + candidates.length + " permitted notes · choose up to " + MAX_SOURCES + "." + note);
    } catch { candidates = []; span.setText("Choose a valid date."); }
    sources.open = !selected.size || isReport;
    showList();
  }
  search.addEventListener("input", showList);
  clear.addEventListener("click", () => { selected.clear(); result.empty(); sync(); });
  addVisible.addEventListener("click", () => {
    for (const file of filtered()) {
      if (selected.size === MAX_SOURCES) break;
      selected.add(file.path);
    }
    result.empty(); sync();
  });
  reset();

  function proposal(source: Source, before: string, suggestion: Suggestion, index: ReturnType<typeof folderIndex>) {
    const path = source.file.path;
    const card = result.createDiv({ cls: "y-tools-card" });
    card.createEl("strong", { text: path });
    const applied = (message: string) => {
      if (!current()) return;
      selected.delete(path);
      if (mode === "inbox") candidates = candidates.filter(file => file.path !== path);
      card.empty(); hint(card, message); showList();
    };
    if (mode === "inbox") {
      if (suggestion.category) hint(card, "Category · " + suggestion.category);
      const target = field(card, "New path", suggestedDestination(source.file, suggestion, index));
      button(card, "Review move", async () => {
        const next = moveTarget(target.value, path);
        await ctx.move(path, before, next);
        applied("Moved to " + next);
      });
      return;
    }
    let existing: Record<string, unknown>;
    try { existing = readProperties(before); }
    catch { hint(card, "Check the format of this note’s properties before editing."); return; }
    const tags = field(card, "Tags to add, separated by commas", suggestion.tags.join(", "));
    const category = "category" in existing ? null : field(card, "Category", suggestion.category);
    const summary = "summary" in existing ? null : field(card, "Summary", suggestion.summary);
    if (!category || !summary) hint(card, "Existing category or summary will be kept.");
    button(card, "Review properties", async () => {
      const values = proposedProperties(existing, { title: "", tags: tags.value.split(","), category: category?.value ?? "", summary: summary?.value ?? "" });
      await ctx.properties(path, before, values);
      applied("Updated properties · " + path);
    });
  }

  function showEntries(entries: Entry[]) {
    if (!entries.length) { hint(result, "No matching entries in the selected material."); return; }
    const choices = entries.slice(0, MAX_ENTRIES);
    const checked = new Set(choices);
    if (choices.length < entries.length) hint(result, "Showing the first 60 entries. Choose fewer notes for the rest.");
    const title = isReport ? "Report " + periodLabel : "Tasks " + localDate(new Date());
    const filename = field(result, "New note name", title);
    const row = result.createDiv({ cls: "y-tools-row" });
    const save = button(row, "Review new note", async () => {
      const base = filename.value.trim().replace(/\.md$/i, "");
      if (!base || /[\\/]/.test(base)) throw Error("Enter a note name without a folder.");
      await ctx.create(base + ".md", draftMarkdown(base, choices.filter(item => checked.has(item))));
      if (current()) { result.empty(); hint(result, "Created " + base + ".md"); }
    }, true);
    const tally = row.createSpan({ cls: "y-tools-hint", attr: { role: "status" } });
    const refresh = () => { save.disabled = !checked.size; tally.setText(checked.size + " selected"); };
    refresh();
    for (const entry of choices) {
      const card = result.createDiv({ cls: "y-tools-card" });
      const label = card.createEl("label", { cls: "y-product-choice" });
      const checkbox = label.createEl("input", { type: "checkbox" });
      checkbox.checked = true;
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) checked.add(entry);
        else checked.delete(entry);
        refresh();
      });
      label.createSpan({ text: (isReport && entry.task ? "Task · " : "") + entry.text });
      const file = entry.source.file;
      const selection = selectedText(file);
      button(card, file.title + (selection ? " · selection line " : " · line ") + entry.line, () => ctx.open(file.path, entry.line));
    }
  }

  async function preview(useAi: boolean) {
    const input = candidates.filter(file => selected.has(file.path));
    if (!input.length || input.length > MAX_SOURCES) return;
    const scans: Source[] = [], originals: string[] = [];
    result.empty();
    ctx.status("Reading selected notes…");
    for (const file of input) {
      if (!current()) return;
      const text = await ctx.read(file.path);
      if (!current()) return;
      scans.push({ ...scanSource(file, text), selection: selectedText(file) });
      if (organize) originals.push(text);
    }
    let proposals: Suggestion[] = [], entries: Entry[] = [];
    let partial = scans.some(s => s.partial);
    if (useAi) {
      const prompt = prepareSuggestions(scans, mode);
      const answer = await ctx.ask(prompt.instruction, prompt.data, input.map(file => file.path));
      if (!current()) return;
      ({ proposals, entries } = prompt.parse(answer));
      partial = prompt.partial;
    } else if (organize) proposals = scans.map(suggestLocal);
    else entries = localEntries(scans, isReport);
    if (!current()) return;
    sources.open = false;
    ctx.status(useAi ? "AI suggestions ready. Check each result before saving." : "Local preview ready. No AI request was sent.");
    if (partial) hint(result, "Some notes were excerpted. Review the sources before relying on coverage.");
    if (organize) {
      const index = mode === "inbox" ? folderIndex(files) : [];
      scans.forEach((source, i) => proposal(source, originals[i], proposals[i], index));
    } else {
      if (isReport) hint(result, scans.length + " notes · " + scans.reduce((n, s) => n + s.open, 0) + " open · " + scans.reduce((n, s) => n + s.done, 0) + " done");
      showEntries(entries);
    }
  }
}
