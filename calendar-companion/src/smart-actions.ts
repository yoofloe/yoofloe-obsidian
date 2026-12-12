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
