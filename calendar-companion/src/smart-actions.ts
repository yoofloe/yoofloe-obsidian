import { containsCredential } from "./agent-policy";

export interface SavedAction { name: string; instruction: string }
export const COMMAND_LIMIT = 24;
export function readCommands(value: unknown): SavedAction[] {
  const commands: SavedAction[] = [];
  if (!Array.isArray(value)) return commands;
  for (const raw of value.slice(0, COMMAND_LIMIT)) {
    if (!raw || typeof raw !== "object") continue;
    const { name, instruction } = raw as Record<string, unknown>;
    if (typeof name !== "string" || typeof instruction !== "string") continue;
    const title = name.trim(), prompt = instruction.trim();
    if (!title || !prompt || title.length > 50 || prompt.length > 3000 || /[\r\n]/.test(title) ||
        containsCredential(title + "\n" + prompt) || commands.some(item => item.name.toLowerCase() === title.toLowerCase())) continue;
    commands.push({ name: title, instruction: prompt });
  }
  return commands;
}

export type RequestGoal = "review" | "edit" | "create";

/** Format a local, editable suggestion. Do not copy filenames or note text into the prompt. */
export function requestSuggestion(goal: RequestGoal, draft: string, ko: boolean): string {
  const examples = ko ? {
    review: ["현재 노트를 검토해 주세요.", "문맥에 맞지 않는 표현을 찾아 주세요.", "원문은 그대로 두고 위치, 문제점, 수정안을 표로 보여 주세요."],
    edit: ["현재 노트에서 다음 부분만 수정해 주세요.", "첫 문단을 간결하게 다듬어 주세요.", "나머지 내용과 서식은 유지하고, 변경한 부분을 요약해 주세요."],
    create: ["새 노트 하나를 만들어 주세요.", "회의 내용을 결정 사항과 후속 작업으로 정리해 주세요.", "기존 문서는 그대로 두고 새 노트의 링크를 알려 주세요."],
  } : {
    review: ["Review the connected note.", "Find inconsistent wording.", "Keep the original unchanged. Show the location, issue and suggested fix in a table."],
    edit: ["Edit only the requested part of the connected note.", "Make the first paragraph more concise.", "Preserve the rest of the text and formatting. Summarize the changes."],
    create: ["Create one new note.", "Summarize the meeting under Decisions and Next steps.", "Keep existing notes unchanged and return a link to the new note."],
  };
  // Only unwrap intact templates. Leave user-edited wording and multiline drafts intact.
  for (const [prefix, example, suffix] of Object.values(examples)) {
    if (draft.startsWith(prefix + "\n") && draft.endsWith("\n" + suffix)) {
      draft = draft.slice(prefix.length + 1, -suffix.length - 1);
      if (draft === example) draft = "";
      break;
    }
  }
  const [target, example, constraint] = examples[goal];
  return [target, draft.trim() ? draft : example, constraint].join("\n");
}

export const writingTools = {
  polish: ["Improve writing", "Fix grammar and clarity. Preserve meaning, technical terms, facts, names, links and tone."],
  shorten: ["Summarize", "Summarize the main points, decisions and open questions concisely. Use only facts in the text."],
  translate: ["Translate", "Translate faithfully into the requested language. Keep proper names and internal link targets."],
  table: ["Make a table", "Organize the supplied facts into a compact Markdown table. Use at most four columns. Preserve units and uncertainty."],
  expand: ["Expand", "Develop the argument using only supplied facts. Label any examples and avoid invented details."],
  continue: ["Continue writing", "Continue in the same style, structure and language. Return only the new continuation. Do not repeat the source."],
  format: ["Clean up formatting", "Normalize Markdown heading levels, lists, tables and whitespace. Preserve text, code, properties and internal links."],
  quality: ["Review quality", "Report unclear wording, typos, omissions, duplication and inconsistent claims. Quote the passage and suggest corrections. Do not rewrite the note."],
  template: ["Fill a template", "Fill the supplied template with the source facts. Keep its structure. Mark unknown values as unanswered."],
  compare: ["Compare notes", "Compare the two documents by topic. Highlight contradictions, possible stale facts and missing information. Cite each note and exact short quotes. Do not infer which is newer."],
  custom: ["My commands", ""],
} as const;
export type WritingMode = keyof typeof writingTools;

export function writingInstruction(mode: WritingMode, direction: string): string {
  const extra = direction.trim();
  if (mode === "translate" && !extra) throw Error("Enter a target language.");
  if (mode === "custom" && !extra) throw Error("Enter your instructions.");
  const detail = mode === "translate" ? "Target language: " + extra : extra;
  return ["Return only the requested Markdown without a surrounding code fence. Keep the original language unless asked to translate.",
    writingTools[mode][1], detail].filter(Boolean).join("\n");
}
export function todayLabel(date: Date): string {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}

export function unfinished(text: string): { line: number; text: string }[] {
  const matches: { line: number; text: string }[] = [];
  const lines = text.split("\n", 6001);
  let fence = "";
  for (let i = 0; i < lines.length && matches.length < 25; i++) {
    const value = lines[i].trim();
    const marker = /^(?:`{3,}|~{3,})/.exec(value)?.[0];
    if (marker) { if (!fence) fence = marker; else if (marker.startsWith(fence)) fence = ""; continue; }
    if (fence) continue;
    const emptyHeading = /^#{1,6}\s/.test(value) && (i + 1 === lines.length ||
      /^#{1,6}\s/.test(lines[i + 1].trim()) || !lines[i + 1].trim() && (!lines[i + 2] || /^#{1,6}\s/.test(lines[i + 2].trim())));
    if (emptyHeading || /^(?:[-*+]\s+\[ \]|(?:TODO|TBD|FIXME)\b|미완성|할 일\s*[:：])/i.test(value))
      matches.push({ line: i + 1, text: value.slice(0, 180) });
  }
  return matches;
}
