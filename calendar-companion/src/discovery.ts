import { containsCredential, vaultPath } from "./agent-policy";
import type { ToolFile } from "./tool-context";

const stop = new Set("this that they from into which with their about have your then where when what were would could should there these note notes document documents and the how was are for you our why what please 관련 노트 문서 그리고 대한 또는 무엇 언제 어떻게 왜 찾아줘 알려줘 oraz przy jest które ten tego dla przez".split(" "));
const words = (value: string) => value.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const useful = (word: string) => !stop.has(word) && (word.length >= 3 || /[^\p{ASCII}]/u.test(word) || /^\d{2,}$/.test(word));

/** Keep the literal phrase as a fallback for short identifiers and punctuation. */
export function queryTerms(query: string): string[] {
  const tokens = words(query).filter(useful).map(word =>
    word.length > 2 && /^[가-힣]+$/.test(word) ? word.replace(/[은는을를이가의에]$/, "") : word);
  return [...new Set(tokens.filter(useful))].slice(0, 12);
}

export function relatedTerms(title: string, text: string): string[] {
  const counts = new Map<string, number>();
  const sample = text.length <= 24000 ? text : text.slice(0, 16000) + "\n" + text.slice(-8000);
  for (const word of words(sample)) {
    if (word.length <= 60 && useful(word) && !/^\d+$/.test(word)) counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  const significant = [...counts].sort((a, b) => b[1] - a[1]).map(([word]) => word);
  return [...new Set([...queryTerms(title), ...significant])].slice(0, 12);
}

export interface Passage {
  line: number;
  last: number;
  excerpt: string;
  terms: string[];
  score: number;
}

/** One bounded, verbatim window per note, with one-based editor positions. */
export function findPassage(text: string, terms: readonly string[], query = ""): Passage | null {
  const phrase = query.trim().toLowerCase();
  if (!text.trim() || (!terms.length && !phrase) || containsCredential(text)) return null;
  let start = 0, line = 1, best = 0, focus = 0, first = 0, number = 1;
  let matched: string[] = [];
  const lower = text.toLowerCase();
  if (!((phrase && lower.includes(phrase)) || terms.some(term => lower.includes(term)))) return null;
  while (start < text.length) {
    const newline = text.indexOf("\n", start);
    const end = newline < 0 ? text.length : newline;
    if (start === end) { start++; line++; continue; }
    const value = text.slice(start, end).toLowerCase();
    const exact = phrase ? value.indexOf(phrase) : -1;
    const hits = terms.filter(term => value.includes(term));
    const score = (exact < 0 ? 0 : 20) + hits.length;
    if (score > best) {
      best = score;
      number = line;
      first = start;
      matched = hits;
      const at = exact >= 0 ? exact : Math.min(...hits.map(term => value.indexOf(term)));
      focus = Math.min(end, start + at);
      if (best === terms.length + (phrase ? 20 : 0)) break;
    }
    start = end + 1;
    line++;
  }
  if (!best) return null;
  // Avoid allocating an array of lines for long notes or generated tables.
  const from = Math.max(first, focus - 90);
  const window = text.slice(from, from + 480).split("\n", 3);
  while (window.length > 1 && !window.at(-1)?.trim()) window.pop();
  return { line: number, last: number + window.length - 1, excerpt: window.join("\n").trim(), terms: matched, score: best };
}

export function linkGraph(paths: string[], source: string | undefined, resolved: Record<string, Record<string, number>>) {
  const allowed = new Set(paths), connected = new Set<string>(), outgoing = new Set<string>(), incoming = new Set<string>();
  let partial = false;
  for (const path of paths) {
    const links = resolved[path];
    if (!links) continue;
    // Bound raw index work separately from the per-note allowance for usable links.
    let inspected = 0, count = 0;
    for (const target in links) {
      if (++inspected > 2048) { partial = true; break; }
      if (!allowed.has(target) || target === path || !Object.hasOwn(links, target)) continue;
      if (++count > 200) { partial = true; break; }
      connected.add(path);
      connected.add(target);
      if (path === source) outgoing.add(target);
      if (target === source) incoming.add(path);
    }
  }
  return { connected, outgoing, incoming, partial };
}

/** Do not rewrite markup, anchors, frontmatter or code. Only link one clear mention. */
export function linkProposal(text: string, target: ToolFile): { after: string; label: string } | null {
  const title = target.title;
  if (!title.trim() || containsCredential(text + "\n" + target.path) ||
      /[[\]#^|%<>\r\n]/.test(title + target.path) || !target.path.endsWith(title + ".md")) return null;
  try { vaultPath(target.path); } catch { return null; }
  const path = target.path.slice(0, -3);
  const link = path === title ? "[[" + title + "]]" : "[[" + path + "|" + title + "]]";
  const lower = text.toLowerCase();
  if ([path, title].some(name => [name, name + ".md"].some(alias =>
    ["]", "|", "#"].some(suffix => lower.includes("[[" + alias.toLowerCase() + suffix))))) return null;
  const lines = text.split("\n", 50001);
  if (lines.length > 50000) return null;
  let offset = 0, fence = "", yaml = lines[0]?.trim() === "---", comment = false, html = false, math = false;
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    const start = offset;
    offset += raw.length + 1;
    if (yaml) { if (index && /^(---|\.\.\.)$/.test(line)) yaml = false; continue; }
    if (fence) { if (line.startsWith(fence) && !line.slice(fence.length).split(fence[0]).join("").trim()) fence = ""; continue; }
    if (html || line.includes("<!--")) { html = line.lastIndexOf("<!--") > line.lastIndexOf("-->") || (html && !line.includes("-->")); continue; }
    if (line.includes("$$")) { if (line.split("$$").length % 2 === 0) math = !math; continue; }
    if (math) continue;
    const marker = /^(~{3,}|\x60{3,})/.exec(line)?.[0];
    if (marker) { fence = marker; continue; }
    if (line.includes("%%")) { if (line.split("%%").length % 2 === 0) comment = !comment; continue; }
    if (comment || /^[#>|]/.test(line) || /^(?: {4}|\t)/.test(raw) || /[[\]<>|\x60$\\]|:\/\//.test(raw)) continue;
    const at = raw.indexOf(title);
    if (at < 0 || /[\p{L}\p{N}_!#]/u.test(raw[at - 1] ?? "") || /[\p{L}\p{N}_]/u.test(raw[at + title.length] ?? "")) continue;
    return { label: "Link mention", after: text.slice(0, start + at) + link + text.slice(start + at + title.length) };
  }
  if (fence || yaml || comment || html || math) return null;
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  return { label: "Append link", after: text + (text.endsWith("\n") ? newline : newline + newline) + "- " + link + newline };
}

/** Approximate wording overlap on small samples, never a proof of equality. */
export function phraseSample(text: string): Set<string> {
  const samples = text.length <= 15000 ? [text] :
    [text.slice(0, 5000), text.slice(Math.floor(text.length / 2), Math.floor(text.length / 2) + 5000), text.slice(-5000)];
  const set = new Set<string>();
  for (const sample of samples) {
    const terms = words(sample).slice(0, 1500);
    for (let i = 2; i < terms.length; i++) set.add(terms[i - 2] + " " + terms[i - 1] + " " + terms[i]);
  }
  return set;
}

export function phraseSimilarity(a: Set<string>, b: Set<string>): number {
  const small = a.size < b.size ? a : b, large = small === a ? b : a;
  if (small.size < 8 || small.size * 2 < large.size) return 0;
  let common = 0;
  for (const item of small) if (large.has(item)) common++;
  return Math.floor(100 * 2 * common / (small.size + large.size));
}
