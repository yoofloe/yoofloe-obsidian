import type { AiWorkspace } from "./workspace";
import type { ToolContext } from "./tool-context";
import { COMMAND_LIMIT, readCommands, type SavedAction } from "./smart-actions";

export interface CommandEditor {
  instruction(): string;
  name(): string;
  dirty(): boolean;
}

/** Only rebuild the choices. A paid result or an edited draft elsewhere in the panel must survive. */
export function commandEditor(panel: HTMLElement, ctx: ToolContext, work: AiWorkspace, saved?: number): CommandEditor {
  const commands = panel.createEl("select", { cls: "y-tools-input", attr: { "aria-label": "Saved commands" } });
  const title = panel.createEl("label", { cls: "y-tools-field", text: "Command name" })
    .createEl("input", { type: "text", cls: "y-tools-input", placeholder: "For example, meeting notes" });
  title.maxLength = 50;
  const prompt = panel.createEl("label", { cls: "y-tools-field", text: "Instructions" })
    .createEl("textarea", { cls: "y-tools-input", placeholder: "Describe the result you want" });
  prompt.maxLength = 3000;
  const actions = panel.createDiv({ cls: "y-tools-row" });
  const save = actions.createEl("button", { text: "Save command", attr: { type: "button" } });
  const remove = actions.createEl("button", { text: "Remove…", attr: { type: "button" } });
  const hint = panel.createEl("small", { cls: "y-tools-hint" });
  const snapshot = () => work.savedActions.map(action => ({ ...action }));
  let choices = snapshot();
  let selected: number | undefined;
  let busy = false;
  let pending: HTMLElement | null = null;
  const current = () => commands.isConnected && ctx.current();
  const dirty = () => title.value !== (choices[selected ?? -1]?.name ?? "") ||
    prompt.value !== (choices[selected ?? -1]?.instruction ?? "");
  const clear = () => { pending?.remove(); pending = null; };
  const enabled = () => {
    commands.disabled = title.disabled = prompt.disabled = busy;
    save.disabled = busy || !dirty();
    remove.disabled = busy || selected === undefined;
  };
  const valid = () => {
    if (busy || !current()) return false;
    if (choices.length === work.savedActions.length && choices.every((action, i) =>
      action.name === work.savedActions[i].name && action.instruction === work.savedActions[i].instruction)) return true;
    clear();
    ctx.status("Saved commands changed. Copy your edits and reopen this tool.");
    return false;
  };
  const select = (index?: number) => {
    clear();
    const entry = choices[index ?? -1];
    selected = entry ? index : undefined;
    commands.value = selected === undefined ? "" : String(selected);
    title.value = entry?.name ?? "";
    prompt.value = entry?.instruction ?? "";
    enabled();
  };
  const refresh = (index?: number) => {
    commands.empty();
    commands.createEl("option", { value: "", text: "New command" });
    choices.forEach((action, i) => commands.createEl("option", { value: String(i), text: action.name }));
    hint.setText(choices.length + " / " + COMMAND_LIMIT + " saved on this device. Saving makes no API request.");
    select(index);
  };
  const confirm = (question: string, label: string, apply: () => void) => {
    clear();
    const box = actions.createDiv({ cls: "y-tools-row", attr: { role: "group", "aria-label": question } });
    pending = box;
    box.createSpan({ text: question });
    const cancel = box.createEl("button", { text: "Cancel", attr: { type: "button" } });
    cancel.addEventListener("click", () => {
      if (pending !== box) return;
      clear();
      commands.focus();
    });
    box.createEl("button", { text: label, cls: "mod-warning", attr: { type: "button" } }).addEventListener("click", () => {
      if (pending !== box || !valid()) return;
      clear();
      apply();
    });
    cancel.focus();
  };
  const persist = async (next: SavedAction[], index?: number) => {
    busy = true;
    clear();
    enabled();
    try {
      await work.saveActions(next);
      if (!current()) return;
      choices = snapshot();
      refresh(index);
      ctx.status(index === undefined ? "Command removed." : "Command saved on this device.");
    } catch (error) {
      if (current()) ctx.status(error instanceof Error ? error.message : "The change could not be saved.");
    } finally {
      busy = false;
      if (current()) enabled();
    }
  };
  for (const field of [title, prompt]) field.addEventListener("input", () => { clear(); enabled(); });
  commands.addEventListener("change", () => {
    const next = commands.value === "" ? undefined : Number(commands.value);
    commands.value = selected === undefined ? "" : String(selected);
    clear();
    if (!valid() || selected === next || next !== undefined && !choices[next]) return;
    if (dirty()) {
      confirm("Discard unsaved command edits and switch?", "Discard and switch", () => { select(next); commands.focus(); });
    } else select(next);
  });
  save.addEventListener("click", () => {
    if (!valid() || !dirty()) return;
    clear();
    const [entry] = readCommands([{ name: title.value, instruction: prompt.value }]);
    if (!entry) {
      ctx.status("Enter a name and instructions without credentials.");
      return;
    }
    const key = entry.name.normalize("NFC").toLowerCase();
    if (choices.some((item, i) => i !== selected && item.name.normalize("NFC").toLowerCase() === key)) {
      ctx.status("That command name is already in use.");
      title.focus();
      return;
    }
    if (selected === undefined && choices.length >= COMMAND_LIMIT) {
      ctx.status("Remove a saved command before adding another.");
      return;
    }
    const next = [...choices], index = selected ?? choices.length;
    next[index] = entry;
    void persist(next, index);
  });
  remove.addEventListener("click", () => {
    if (!valid() || selected === undefined) return;
    const at = selected;
    confirm("Remove “" + choices[at].name + "”" + (dirty() ? " and discard unsaved command edits?" : "?"),
      "Remove", () => { void persist(choices.filter((_, i) => i !== at)); });
  });
  refresh(saved);
  return { instruction: () => prompt.value, name: () => title.value.trim(), dirty };
}
