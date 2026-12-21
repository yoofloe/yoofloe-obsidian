import { App, Modal, Notice } from "obsidian";
import { MODE_LABELS, SCOPE_LABELS, WRITE_SCOPE_LABELS } from "./agent-policy";
import { requestSuggestion, type RequestGoal } from "./smart-actions";
import type { AiWorkspace, WorkspaceSource } from "./workspace";

type GuideActions = { access: () => void; choose: () => void; task: () => void; trash: () => void };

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

function language(work: AiWorkspace) {
  const ko = /[가-힣]/.test(work.followUpDraft || work.prompt || work.chat.at(-1)?.request || work.title) ||
    typeof activeDocument !== "undefined" && activeDocument.documentElement.lang.startsWith("ko");
  return (en: string, korean: string) => ko ? korean : en;
}

function connected(work: AiWorkspace, readOnly: boolean): void {
  const t = language(work), path = work.source?.path ?? work.title;
  new Notice(readOnly ? t(`Connected “${path}” for reading. Select the note title to check edit access.`,
    `‘${path}’을 읽기 전용으로 연결했어요. 편집하려면 상단의 노트 제목을 누르세요.`)
    : t(`Connected “${path}” for the next message. Earlier replies stay in this chat.`,
      `다음 메시지부터 ‘${path}’에 연결돼요. 이전 대화와 입력문은 그대로 유지됩니다.`));
}

function switchHelp(app: App, work: AiWorkspace, source: WorkspaceSource, actions: GuideActions, changed = false): void {
  const t = language(work), paused = work.canContinue, running = work.busy;
  const trash = !work.settingsLocked && !!work.agent?.pendingTrash.length;
  const { modal, body, action } = guide(app, t("Note connection unchanged", "노트 연결을 변경하지 않았어요"));
  if (work.source) body.createEl("p", { cls: "y-ai-guide-muted", text: t("Connected · ", "현재 연결 · ") + work.source.path });
  body.createEl("strong", { text: t("Requested · ", "연결하려던 노트 · ") + source.path });
  const task = paused ? work.task : null;
  const step = task ? t(`Choose “${task.resumeAction.label}” or “${task.hasPendingResponse ? "Cancel response" : "Finish here"}” first. Then use the opened note.`,
    `일시 정지된 작업에서 ‘${task.resumeAction.label}’ 또는 ‘${task.hasPendingResponse ? "Cancel response" : "Finish here"}’를 선택하세요. 작업이 끝나면 ‘Use opened note’를 다시 누르세요.`) :
    running ? t("The current task is using its original note. Wait for it to finish or choose Stop, then use the opened note again.",
      "작업 중에는 노트를 바꿀 수 없어요. 작업을 마치거나 Stop으로 중지한 뒤 ‘Use opened note’를 다시 누르세요.") :
    trash ? t("Review the pending move to Trash or choose Keep notes. Then use the opened note again.",
      "휴지통 이동 요청을 검토하거나 ‘Keep notes’를 선택한 뒤 다시 연결하세요.") :
    work.editingFollowUpId ? t("Choose Queue to save your edits or close the follow-up editor with ×. Then switch notes.",
      "편집 중인 메시지는 Queue로 저장하거나 ×로 편집을 닫은 뒤 다시 연결하세요.") :
    changed ? t("The note, draft or access changed. Check the target again before switching.",
      "노트나 입력 자료, 접근 설정이 바뀌었어요. 연결할 노트를 다시 확인하세요.") :
    work.noteSwitchBlock || work.message;
  body.createEl("p", { text: step, cls: "y-ai-guide-option" });
  if (running || paused) action(t("Show task", "작업 보기"), actions.task, true);
  else if (trash) action(t("Review Trash", "휴지통 검토"), actions.trash, true);
  else if (work.editingFollowUpId) action(t("Back to draft", "입력창으로"), actions.task, true);
  else if (!work.settingsLocked && !work.followUpSaving) {
    if (changed && work.nextSource) body.createEl("p", { text: t("Now open · ", "현재 열린 노트 · ") + work.nextSource.path });
    action(t("Choose note", "노트 선택"), actions.choose, true);
    action(t("Access settings", "접근 설정"), actions.access);
  }
  action(t("Close", "닫기"), () => {});
  modal.open();
}

/** Both the toolbar and the compact menu use the same permission check and recovery path. */
export function useOpenedNote(app: App, work: AiWorkspace, source: WorkspaceSource, actions: GuideActions): void {
  if (work.nextSource !== source || work.noteSwitchBlock) {
    switchHelp(app, work, source, actions, work.nextSource !== source);
    return;
  }
  const state = work.noteGuide(source);
  if (!state.access.readable || state.choice?.previous) {
    showNoteGuide(app, work, source, actions, state);
    return;
  }
  if (work.attachNote(source)) connected(work, state.access.kind !== "edit");
  else switchHelp(app, work, source, actions);
}

export function showNoteGuide(app: App, work: AiWorkspace, source: WorkspaceSource, actions: GuideActions,
    { access, choice } = work.noteGuide(source)): void {
  const opened = source === work.nextSource, t = language(work);
  const title = opened ? access.readable ? t("Switch notes", "연결할 노트 확인") :
    t("Couldn’t connect this note", "이 노트를 연결할 수 없어요") : t("Connected note", "연결된 노트");
  const { modal, body, action } = guide(app, title);
  body.createEl("strong", { text: source.path, cls: "y-ai-note-path" });
  const hints = {
    "read-folder": `읽기 범위가 ‘${work.outputFolder}’ 폴더로 제한돼 있어요. 이 노트를 사용하려면 읽기 범위를 변경하세요.`,
    "write-folder": `읽을 수 있지만 편집은 ‘${work.outputFolder}’ 폴더에서만 가능해요.`,
    protected: "보호되거나 제외된 경로예요. 허용된 다른 마크다운 노트를 선택하세요.",
    missing: "이 노트를 찾을 수 없어요. 다시 열거나 다른 노트를 선택하세요.",
    settings: "접근 설정에서 작업 폴더와 제외 경로를 확인한 뒤 다시 시도하세요.",
    ask: "현재 질문 전용입니다. 편집하려면 접근 설정에서 ‘Write and edit’을 선택하세요.",
    new: "새 문서만 수정할 수 있어요. 이 노트를 편집하려면 접근 설정에서 ‘Write target’을 ‘Current note’로 바꾸세요.",
    edit: "이 노트를 읽고 편집할 수 있어요.",
  };
  body.createEl("p", { text: t(access.hint, hints[access.kind]) });
  if (opened && work.source) body.createEl("p", { text: t("Still connected to · ", "현재 연결 · ") + work.source.path, cls: "y-ai-guide-muted" });
  if (!opened && work.nextSource) body.createEl("p", { text: t("Opened in Obsidian · ", "현재 열린 노트 · ") + work.nextSource.path, cls: "y-ai-guide-muted" });
  if (choice) {
    if (choice.scopeChoice) {
      const summary = choice.edit ? t("Set reading and editing to Current note.", "읽기와 편집 범위를 현재 노트로 변경합니다.") :
        work.mode === "ask" ? t("Set reading to Current note. Ask only stays on.", "읽기 범위만 현재 노트로 바꿉니다. 질문 전용은 유지됩니다.") :
          t("Set reading to Current note. Only new documents can be changed.", "읽기 범위만 현재 노트로 바꿉니다. 새 문서만 수정할 수 있습니다.");
      body.createEl("p", { text: summary + t(" This choice is saved. The working folder stays the same.", " 설정은 저장되며 작업 폴더는 유지됩니다."), cls: "y-ai-guide-option" });
      if (choice.edit && work.mode === "all") body.createEl("p", { text: t("All actions stays on. Yoofloe can rename this note or propose moving it to trash.", "모든 작업 허용이 유지됩니다. 이름 변경이나 휴지통 이동 제안이 가능합니다.") });
    }
    const previous = choice.previous;
    let keep: HTMLInputElement | undefined;
    if (previous) {
      const label = body.createEl("label", { cls: "y-ai-keep-reference" });
      keep = label.createEl("input", { attr: { type: "checkbox" } });
      label.createSpan({ text: t("Include the previous reference · ", "이전 참조도 함께 사용 · ") + previous.path });
      body.createEl("p", { cls: "y-ai-guide-muted", text: t("Leave unchecked to remove the old reference and its images from the draft. Your message stays.",
        "선택하지 않으면 이전 참조와 그 참조로 만든 이미지를 뺍니다. 입력한 문장은 유지돼요.") });
    }
    action(choice.scopeChoice ? t("Use Current note", "현재 노트 사용") : t("Connect note", "노트 연결"), () => {
      if (choice.apply(!!previous && !keep?.checked)) connected(work, !choice.edit);
      else switchHelp(app, work, source, actions, true);
    }, true);
  }
  if (!work.settingsLocked) {
    action(t("Access settings", "접근 설정"), actions.access, !choice && access.kind === "settings");
    if (!choice || !opened) action(t("Choose note", "노트 선택"), actions.choose, !access.readable && !choice && access.kind !== "settings");
  }
  action(opened ? t("Cancel", "취소") : t("Done", "닫기"), () => {});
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
