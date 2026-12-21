import { MarkdownView, Notice, setIcon, setTooltip, type App } from "obsidian";
import { containsCredential } from "./agent-policy";
import { InputIssue } from "./input-issue";
import type { AiWorkspace } from "./workspace";

type RecoveryActions = { choose: () => void; access: () => void; retry: () => void; focusDraft: () => void };

// Opening a stale link by name can create a new empty note. Resolve an existing file instead.
export async function openReferenceNote(app: App, path: string): Promise<void> {
  const file = app.vault.getFileByPath(path);
  if (!file || file.path !== path) throw new InputIssue("referenceMissing");
  const leaf = app.workspace.getLeavesOfType("markdown").find(item => item.view instanceof MarkdownView && item.view.file === file);
  if (leaf) await app.workspace.revealLeaf(leaf);
  else await app.workspace.getLeaf("tab").openFile(file);
}

/** No request, permission change or note write is performed by these controls. */
export function showInputRecovery(panel: HTMLElement, app: App, work: AiWorkspace, error: unknown,
    followUp: boolean, actions: RecoveryActions): void {
  const kind = error instanceof InputIssue ? error.kind : undefined;
  const ko = /[가-힣]/.test((followUp ? work.followUpDraft : work.prompt) || work.title) ||
    panel.ownerDocument.documentElement.lang.startsWith("ko");
  const t = (en: string, korean: string) => ko ? korean : en;
  const ref = work.reference, source = work.source, revision = work.referenceRevision;
  const conversation = work.library.active;
  const current = () => panel.isConnected && work.current && work.library.active === conversation &&
    work.referenceRevision === revision && work.reference === ref && work.source === source;
  const canEdit = () => current() && work.canChangeReference && !work.addingAttachments;
  const referenceIssue = ref && (kind === "selectionChanged" || kind === "noteChanged" ||
    kind === "review" || kind === "referenceMissing" || kind === "referenceExcluded" || kind === "referenceCredential");
  const hasImages = referenceIssue && (!work.editingFollowUpId && work.attachments.some(file => file.referenceId === ref.id) ||
    work.followUpAttachments.some(file => file.referenceId === ref.id));
  const canSelect = !work.settingsLocked && !work.editingFollowUpId;
  // A text-only steer sends the direction to the existing task. Queue prepares a new request
  // with the connected note, which may have changed since that task started.
  const queueOnly = followUp && kind === "credential" && !ref && !work.followUpAttachments.length &&
    !containsCredential(work.followUpDraft);
  // A debounced estimate must not replace a button under a pointer or keyboard focus.
  const key = JSON.stringify([kind, ko, followUp, queueOnly, revision, ref?.id, source?.path, canSelect, hasImages, work.canChangeReference, work.addingAttachments]);
  const rechecking = panel.hasAttribute("aria-busy");
  panel.removeAttribute("aria-busy");
  if (kind && panel.dataset.issue === key) {
    if (rechecking) new Notice(t("Still blocked. Follow the steps next to your draft.", "아직 해결되지 않았어요. 입력창의 안내를 따라 주세요."));
    return;
  }
  panel.dataset.issue = key;
  if (queueOnly) panel.dataset.blocked = "queue";
  else if (kind && (!followUp || referenceIssue || kind === "credential")) panel.dataset.blocked = "all";
  else delete panel.dataset.blocked;
  panel.empty();
  panel.hidden = false;
  panel.lang = ko ? "ko" : "en";
  const copy = panel.createDiv({ cls: "y-ai-fix-copy", attr: { role: "status", "aria-atomic": "true" } });
  const title = copy.createDiv({ cls: "y-ai-fix-title" });
  setIcon(title.createSpan({ attr: { "aria-hidden": "true" } }), "triangle-alert");
  const heading = title.createEl("strong");
  const detail = copy.createDiv({ cls: "y-ai-fix-step" });
  const buttons = panel.createDiv({ cls: "y-ai-fix-actions" });
  const explain = (reason: string, next: string, path?: string) => {
    heading.setText(reason);
    if (path) {
      const label = title.createSpan({ cls: "y-ai-fix-note", text: path.split("/").at(-1)?.replace(/\.md$/i, "") });
      setTooltip(label, path);
    }
    detail.setText(next);
  };
  const button = (label: string, run: () => void, disabled = false) => {
    const b = buttons.createEl("button", { text: label, cls: buttons.childElementCount ? "" : "mod-cta", attr: { type: "button" } });
    b.disabled = disabled;
    b.addEventListener("click", () => { if (b.isConnected && current()) run(); });
    return b;
  };
  const retry = () => button(t("Check again", "다시 확인"), () => {
    panel.setAttribute("aria-busy", "true");
    actions.retry();
  });
  if (referenceIssue) {
    const whole = ref.wholeNote === true;
    const remove = whole ? t("Remove reference", "참조 해제") : t("Remove selection", "선택 해제");
    const unavailable = kind === "referenceMissing" || kind === "referenceExcluded" || kind === "referenceCredential";
    const reason = kind === "referenceCredential" ? t("Possible key in reference", "참조에 키로 보이는 내용이 있어요") :
      kind === "referenceMissing" ? t("Reference unavailable", "참조 노트를 찾을 수 없어요") :
      kind === "referenceExcluded" ? t("Reference excluded", "참조가 허용 범위 밖이에요") :
      kind === "review" ? t("Reference needs updating", "참조를 다시 지정해 주세요") :
      whole ? t("Note changed", "노트가 변경됐어요") : t("Note changed since selection", "선택 후 노트가 변경됐어요");
    const step = kind === "referenceCredential" ? t("Remove the reference or select text without keys before sending.", "참조를 해제하거나 키가 없는 구절을 다시 선택한 뒤 보내세요.") :
      unavailable ? t("Remove this reference, then check your draft.", "참조를 해제한 뒤 입력문을 확인하세요.") :
      whole ? t("Refresh the whole note or remove it, then send.", "노트 전체를 최신본으로 갱신하거나 참조를 해제한 뒤 보내세요.") :
      canSelect ? t("Select the text again or remove the selection, then send.", "구절을 다시 선택하거나 선택을 해제한 뒤 보내세요.") :
      t("Remove the selection for this follow-up or reselect after the task ends.", "선택을 해제하거나 작업이 끝난 뒤 구절을 다시 선택하세요.");
    explain(reason, step, ref.path);
    if (hasImages) detail.appendText(t(" Images made from it will also be removed.", " 이 참조로 만든 이미지도 함께 빠집니다."));
    if (unavailable) retry();
    else if (whole) {
      const refresh = button(t("Refresh note", "최신본 사용"), () => {
        if (!canEdit()) return;
        refresh.disabled = true;
        void work.useWholeNoteReference(ref, revision).then(changed => {
          if (changed) actions.focusDraft();
          else if (current()) actions.retry();
        }).catch(e => {
          if (!current()) return;
          detail.setText(e instanceof Error ? e.message : t("Could not refresh. Try again or remove the reference.", "갱신할 수 없어요. 다시 시도하거나 참조를 해제하세요."));
        }).finally(() => { if (current()) refresh.disabled = !canEdit(); });
      }, !canEdit());
    } else if (canSelect) {
      button(t("Open note", "노트 열기"), () => {
        if (!canEdit() || work.settingsLocked || !work.noteAccess(ref.path).identity) {
          actions.retry(); return;
        }
        void openReferenceNote(app, ref.path).then(() => {
          if (current()) new Notice(t("Highlight the passage, then click Yoofloe (sparkles) in the note header. Check the selection and send.", "구절을 선택한 뒤 노트 상단의 반짝이 아이콘으로 Yoofloe를 여세요. 선택한 내용을 확인하고 보내세요."), 8000);
        }).catch(() => {
          if (current()) {
            detail.setText(t("Open the note in Obsidian and select the text again.", "옵시디언에서 노트를 직접 열고 구절을 다시 선택하세요."));
            actions.retry();
          }
        });
      }, !canEdit());
    }
    button(remove, () => {
      if (!canEdit()) return;
      work.removeReference();
      actions.focusDraft();
    }, !canEdit());
    return;
  }
  if (kind === "sourceMissing" || kind === "sourceExcluded") {
    explain(kind === "sourceMissing" ? t("Connected note unavailable", "연결된 노트를 찾을 수 없어요") :
      t("Note access blocked", "노트 접근이 제한됐어요"),
      canSelect ? t("Choose a different note or disconnect this one, then send.", "다른 노트를 고르거나 연결을 해제한 뒤 보내세요.") :
        t("Finish the current task before changing notes.", "작업이 끝나면 연결된 노트를 변경하세요."), source?.path);
    if (canSelect) {
      button(t("Choose note", "노트 선택"), actions.choose);
      button(t("Disconnect", "연결 해제"), () => { if (work.attachNote(null)) actions.focusDraft(); });
    } else retry();
  } else if (kind === "folders") {
    explain(t("Invalid folder path", "폴더 경로를 확인해 주세요"), t("Use vault-relative paths in Access settings.", "접근 설정에서 보관함 기준의 상대 경로를 입력하세요."));
    if (canSelect) button(t("Access settings", "접근 설정"), actions.access);
    else retry();
  } else if (kind === "credential") {
    explain(t("Possible private key", "키로 보이는 내용이 있어요"), queueOnly ?
      t("Remove keys from the note or context before queuing. Steer uses only this message.", "대기열에 넣으려면 노트나 참조 자료에서 키를 지우세요. Steer는 입력한 문장만 추가합니다.") :
      t("Remove keys from your message or choose a note without them before sending.", "입력문에서 키를 지우거나 키가 없는 노트를 선택한 뒤 보내세요."));
    if (canSelect) button(t("Choose note", "노트 선택"), actions.choose);
    retry();
  } else {
    const message = error instanceof Error && !containsCredential(error.message) ? error.message : "";
    explain(rechecking ? t("Still unable to estimate input", "다시 확인했지만 계산할 수 없어요") :
      t("Input estimate unavailable", "입력량을 계산할 수 없어요"),
      message || t("Check the draft and attachments, then try again.", "입력문과 첨부 파일을 확인한 뒤 다시 시도하세요."));
    retry();
  }
}
