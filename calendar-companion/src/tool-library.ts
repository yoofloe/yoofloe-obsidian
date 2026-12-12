import { containsCredential } from "./agent-policy";

export const sections = [
  ["Write", [
    ["polish", "pen-line", "Improve writing"], ["shorten", "align-left", "Summarize"],
    ["translate", "languages", "Translate"], ["expand", "unfold-vertical", "Expand"],
    ["continue", "text-cursor", "Continue writing"], ["table", "table-2", "Make a table"],
    ["format", "list", "Clean up formatting"], ["template", "layout-template", "Fill a template"],
    ["quality", "list-checks", "Review quality"], ["custom", "square-terminal", "My commands"]
  ]],
  ["Connect", [
    ["related", "link", "Related notes"], ["search", "search", "Search with sources"],
    ["duplicates", "copy-check", "Find duplicates"], ["compare", "columns-2", "Compare notes"],
    ["index", "list-tree", "Note index"], ["rediscover", "history", "Rediscover notes"]
  ]],
  ["Organize", [
    ["inbox", "inbox", "Smart inbox"], ["properties", "tags", "Tags and properties"],
    ["tasks", "list-todo", "Extract tasks"], ["report", "chart-column", "Activity report"],
    ["daily", "calendar-days", "Daily note"], ["unfinished", "circle-dashed", "Unfinished work"]
  ]],
  ["Study", [
    ["cards", "layers", "Flashcards"], ["quiz", "circle-help", "Quiz"],
    ["glossary", "book-open", "Glossary"], ["canvas", "network", "Concept canvas"]
  ]]
] as const;
export type ToolMode = typeof sections[number][1][number][0];
export const entries = sections.flatMap(([, items]) => [...items]);

// Local search terms only. No indexing of note contents or saved instructions.
const aliases: Record<ToolMode, string> = {
  polish: "글쓰기 교정 다듬기 맞춤법 문법 rewrite grammar", shorten: "요약 정리 summary", translate: "번역 translation",
  expand: "확장 늘리기", continue: "이어쓰기 이어 쓰기", table: "표 테이블", format: "서식 정리 마크다운 markdown",
  template: "양식 템플릿", quality: "검토 품질 오류 모순", custom: "명령 명령어 사용자 정의 프롬프트 prompts",
  related: "관련 노트 연결 내부 링크 고립 backlink unlinked", search: "검색 근거 출처 인용 질문 citations answers",
  duplicates: "중복 유사 찾기", compare: "문서 노트 비교 차이", index: "색인 목차 moc", rediscover: "과거 기록 재발견",
  inbox: "수신함 분류 폴더 파일 이동 이름 rename move", properties: "태그 속성 프로퍼티 yaml",
  tasks: "할일 할 일 추출 체크리스트 todo", report: "보고서 주간 월간 일간 리포트 weekly monthly",
  daily: "일지 오늘 데일리", unfinished: "미완성 미완료", cards: "암기 플래시카드 복습",
  quiz: "문제 퀴즈 테스트 오답", glossary: "단어 용어집 단어장 vocabulary", canvas: "캔버스 개념 지도 마인드맵 mind map"
};

export const pinLimit = 6;
export function readPins(value: unknown): ToolMode[] {
  if (!Array.isArray(value)) return [];
  const pins: ToolMode[] = [];
  for (const id of value.slice(0, 40)) {
    const item = entries.find(([known]) => id === known);
    if (item && !pins.includes(item[0])) pins.push(item[0]);
    if (pins.length === pinLimit) break;
  }
  return pins;
}

export function matchesTool(query: string, group: string, label: string, mode?: ToolMode): boolean {
  const clean = (s: string) => s.normalize("NFKC").toLowerCase();
  const haystack = clean([group, label, mode ? aliases[mode] : ""].join(" "));
  return clean(query).trim().split(/\s+/).every(word => haystack.includes(word));
}

export interface DraftSource {
  path: string;
  identity: object;
  digest: string;
}

export interface WritingDraft {
  title: string;
  name: string;
  text: string;
  conversation: string;
  sources: DraftSource[];
  selection: string;
  replace: boolean;
  updated: number;
}

export const draftLimit = 4;
const lifetime = 30 * 60 * 1000;
const maxCharacters = 128000;

/** A bounded, volatile working set. Never serialized to the workspace or to a provider. */
export class WritingDrafts {
  private drafts: WritingDraft[] = [];
  private timer?: number;
  private schedule(): void {
    if (this.timer !== undefined) window.clearTimeout(this.timer);
    this.timer = undefined;
    const oldest = this.drafts.at(-1);
    if (oldest && typeof window !== "undefined") {
      this.timer = window.setTimeout(() => {
        this.prune();
        this.schedule();
      }, Math.max(1, oldest.updated + lifetime - Date.now()));
    }
  }
  private prune(): void {
    const now = Date.now();
    this.drafts = this.drafts.filter(item => now - item.updated < lifetime);
  }
  remember(item: WritingDraft): boolean {
    this.prune();
    this.drafts = this.drafts.filter(row => row !== item);
    const keep = item.text.length <= maxCharacters && !!item.text.trim() &&
      item.sources.length > 0 && !containsCredential(item.text) && !containsCredential(item.name + "\n" + item.title);
    if (keep) {
      item.updated = Date.now();
      this.drafts.unshift(item);
      this.drafts.length = Math.min(draftLimit, this.drafts.length);
    }
    this.schedule();
    return keep;
  }
  list(conversation: string): WritingDraft[] {
    this.prune();
    return this.drafts.filter(item => item.conversation === conversation);
  }
  forget(item: WritingDraft): void {
    this.drafts = this.drafts.filter(row => row !== item);
    this.schedule();
  }
  clear(conversation?: string): void {
    this.drafts = conversation ? this.drafts.filter(row => row.conversation !== conversation) : [];
    this.schedule();
  }
}
