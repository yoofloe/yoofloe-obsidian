import { App, Modal, Notice } from "obsidian";
import { MODE_LABELS, SCOPE_LABELS, WRITE_SCOPE_LABELS } from "./agent-policy";
import { requestSuggestion, type RequestGoal } from "./smart-actions";
import type { AiWorkspace, WorkspaceSource } from "./workspace";

type GuideActions = { access: () => void; choose: () => void };

function guide(app: App, title: string) {
  const modal = new Modal(app);
  modal.modalEl.addClass("y-ai-guide");
  modal.modalEl.setAttribute("aria-label", title);
  modal.setTitle(title);
  const body = modal.contentEl.createDiv({ cls: "y-ai-guide-body" });
  const actions = modal.contentEl.createDiv({ cls: "y-ai-guide-actions" });
  const action = (label: string, run: () => void, primary = false) => {
    const button = actions.createEl("button", { text: label, cls: primary ? "mod-cta" : "", attr: { type: "button" } });
    button.addEventListener("click", () => { modal.close(); run(); });
    return button;
  };
  return { modal, body, action };
}

function connected(work: AiWorkspace, readOnly: boolean): void {
  new Notice(readOnly ? `Connected “${work.title}” for reading. Select the note title to check edit access.`
    : `Connected “${work.title}” for the next message. Earlier replies stay in this chat.`);
}

/** Both the toolbar and the compact menu use the same permission check and recovery path. */
export function useOpenedNote(app: App, work: AiWorkspace, source: WorkspaceSource, actions: GuideActions): void {
  if (work.nextSource !== source) { new Notice("The opened note changed. Check the note title and try again."); return; }
  const block = work.noteSwitchBlock;
  if (block) { new Notice(block); return; }
  const guide = work.noteGuide(source);
  if (!guide.access.readable) { showNoteGuide(app, work, source, actions, guide); return; }
  if (work.attachNote(source)) connected(work, guide.access.kind !== "edit");
  else new Notice(work.message);
}

export function showNoteGuide(app: App, work: AiWorkspace, source: WorkspaceSource, actions: GuideActions,
    { access, choice } = work.noteGuide(source)): void {
  const opened = source === work.nextSource;
  const { modal, body, action } = guide(app, opened ? "Couldn’t connect this note" : "Connected note");
  body.createEl("strong", { text: source.path, cls: "y-ai-note-path" });
  body.createEl("p", { text: access.hint });
  if (opened && work.source) body.createEl("p", { text: `Still connected to “${work.source.path}”.`, cls: "y-ai-guide-muted" });
  if (!opened && work.nextSource) body.createEl("p", { text: `Opened in Obsidian · ${work.nextSource.path}`, cls: "y-ai-guide-muted" });
  if (choice) {
    const summary = choice.edit ? "Set reading and editing to Current note." :
      work.mode === "ask" ? "Set reading to Current note. Ask only stays on." : "Set reading to Current note. Only new documents can be changed.";
    body.createEl("p", { text: `${summary} This choice is saved. The working folder stays the same.`, cls: "y-ai-guide-option" });
    if (choice.edit && work.mode === "all") body.createEl("p", { text: "All actions stays on. Yoofloe can rename this note or propose moving it to trash." });
    action("Use Current note", () => {
      if (choice.apply()) connected(work, !choice.edit);
      else new Notice("The note, task or access changed. Check the current note and try again.");
    }, true);
  }
  if (!work.settingsLocked) {
    action("Access settings", actions.access);
    if (!choice || !opened) action("Choose note", actions.choose);
  }
  action(opened ? "Cancel" : "Done", () => {});
  modal.open();
}

export function showRequestGuide(app: App, work: AiWorkspace, actions: GuideActions, insert: (text: string) => void): void {
  const { modal, body, action } = guide(app, "How to ask");
  const initial = work.prompt, conversation = work.library.active, source = work.source;
  const ko = /[가-힣]/.test(initial || work.title) || body.ownerDocument.documentElement.lang.startsWith("ko");
  body.createEl("p", { text: "Name the target, describe the task and specify what to keep or return." });
  const goal = body.createEl("select", { attr: { "aria-label": "Request goal" } });
  for (const [value, text] of [["review", "Review in chat"], ["edit", "Edit this note"], ["create", "Create a new note"]])
    goal.createEl("option", { value, text });
  if (work.mode !== "ask" && work.writeScope === "new") goal.value = "create";
  const preview = body.createEl("p", { cls: "y-ai-guide-option", attr: { "aria-live": "polite", tabindex: "0", lang: ko ? "ko" : "en" } });
  const scopes = [source?.path ?? "No connected note", MODE_LABELS[work.mode]];
  if (work.mode !== "ask" && work.readScope === work.writeScope) scopes.push(SCOPE_LABELS[work.readScope]);
  else {
    scopes.push(`Read · ${SCOPE_LABELS[work.readScope]}`);
    if (work.mode !== "ask") scopes.push(`Write · ${WRITE_SCOPE_LABELS[work.writeScope]}`);
  }
  body.createEl("p", { cls: "y-ai-guide-muted y-ai-note-path", text: scopes.join("  /  ") });
  const help = body.createEl("p", { attr: { role: "status" } });
  const accessState = () => JSON.stringify([work.mode, work.readScope, work.writeScope, work.outputFolder, work.excluded, work.referenceRevision]);
  const originalAccess = accessState();
  const note = source && work.noteAccess(source.path);
  let suggestion = "";
  const use = action("Use draft", () => {
    const target = source && work.noteAccess(source.path);
    if (!work.current || work.library.active !== conversation || work.source !== source || work.prompt !== initial ||
        work.noteSwitchBlock || originalAccess !== accessState() || !suggestion ||
        target?.identity !== note?.identity || target?.kind !== note?.kind) {
      new Notice("The draft, access or note changed. Open the guide again.");
      return;
    }
    insert(suggestion);
  }, true);
  const access = action("Access settings", actions.access);
  const choose = action("Choose note", actions.choose);
  action("Cancel", () => {});
  const update = () => {
    const selected = goal.value as RequestGoal;
    const needsNote = selected !== "create" && !note;
    suggestion = requestSuggestion(selected, initial, ko);
    preview.setText(suggestion);
    preview.scrollTop = 0;
    let reason = work.noteSwitchBlock;
    if (!reason) {
      if (suggestion.length > 32000) reason = "Shorten your draft to make room for the suggestion.";
      else if (needsNote) reason = "Choose a note to use this example.";
      else if (selected === "create") {
        if (work.mode === "ask" || work.writeScope === "current")
          reason = "To create a note, choose Write and edit and set Write target to New documents.";
      } else if (note && (!note.readable || selected === "edit" && note.kind !== "edit")) reason = note.hint;
    }
    use.disabled = !!reason;
    access.hidden = work.settingsLocked || needsNote;
    choose.hidden = work.settingsLocked || !needsNote && note?.kind !== "missing" && note?.kind !== "protected";
    help.setText(reason || "Review the wording in your draft before sending. No API call is made here.");
  };
  goal.addEventListener("change", update);
  update();
  modal.open();
}
