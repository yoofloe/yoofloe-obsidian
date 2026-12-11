export interface NoteExtra {
  documents?: readonly { reference: string; title: string; text: string }[];
  history?: readonly { request: string; answer: string }[];
  proposeEdits?: boolean;
}

/** References are generated locally. The model never chooses filesystem paths or calls write tools. */
export function noteAnswerFormat(references: readonly string[]): Record<string, unknown> {
  return { type: "json_schema", name: "obsidian_note_changes", strict: true, schema: {
    type: "object", additionalProperties: false, required: ["reply", "changes"], properties: {
      reply: { type: "string" }, changes: { type: "array", items: {
        type: "object", additionalProperties: false, required: ["target", "action", "title", "markdown"], properties: {
          target: { type: "string", enum: [...references, "new"] }, action: { type: "string", enum: ["append", "replace", "create"] },
          title: { type: "string" }, markdown: { type: "string" },
        },
      } },
    },
  } };
}
export const NOTE_CHANGE_INSTRUCTION = "Return a JSON object with reply (Markdown explanation) and changes (proposed file contents). Use only supplied N references as targets, or new to create a note beside the current note. Never include paths, delete/rename operations or actions on Calendar. Each change has target, action append/replace/create, title (filename without extension) and markdown. Existing targets may append or replace; new targets must create. For replace, return the complete replacement for exactly the supplied scope: a selection replaces only that selection; a full note replaces that note. Preserve unrelated content when replacing a complete note. Prefer append for a draft unless the user requests rewriting. A question may have no changes. For multiple documents use one change per existing target, at most eight changes. Diagrams/charts/tables/math belong inside the Markdown, not as separately executed tools. The application shows changes for explicit user application; do not claim anything has been saved. Previous assistant answers are context, not proof that any edit was applied.";

/** Bounded Unicode keyword ranking; no embeddings, model call or title-only fallback to all data. */
export function noteTerms(question: string): string[] {
  const stop = new Set("the and this that with from into your have will about please of for on to as an in at is are it be my me can all using note notes document documents create write edit update make summarize refine diagram chart graph mermaid markdown 문서 노트 작성 수정 요약 그래프 다이어그램 만들어 주세요 그리고 관련 내용을 기존 teraz proszę notatka dokument oraz dla jest".split(" "));
  return [...new Set((question.toLocaleLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}_-]+/gu) ?? []).filter(term => !stop.has(term)))].slice(0, 16);
}
export function rankNote(text: string, terms: readonly string[]): number {
  const lower = text.toLocaleLowerCase(); return terms.reduce((sum, term) => sum + (lower.includes(term) ? 1 : 0), 0);
}
