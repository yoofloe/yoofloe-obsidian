export interface ChangeSection {
  title: string;
  before: string;
  after: string;
}

// Bounded line alignment for display only. Approval always applies the original
// immutable proposal, including line endings, never a reconstructed preview.
export function changeSections(before: string, after: string): ChangeSection[] {
  if (before === after) return [];
  const fallback = () => [{ title: "Full replacement", before, after }];
  if (before.length + after.length > 1_000_000) return fallback();
  const a = before.split("\n", 50001), b = after.split("\n", 50001);
  if (a.length > 50000 || b.length > 50000) return fallback();
  let endA = a.length, endB = b.length;
  let i = 0, j = 0;
  while (i < endA && j < endB && a[i] === b[j]) { i++; j++; }
  while (endA > i && endB > j && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const spans: { from: number; to: number; nextFrom: number; nextTo: number }[] = [];
  while (i < endA || j < endB) {
    if (i < endA && j < endB && a[i] === b[j]) { i++; j++; continue; }
    const from = i, nextFrom = j;
    // Search a small window for a common line. Large rewrites stay together.
    let distance = 97, dx = endA - i, dy = endB - j;
    if (spans.length < 63) {
      const positions = new Map<string, number>();
      for (let k = Math.min(endB - j - 1, 96); k >= 0; k--) positions.set(b[j + k], k);
      for (let k = 0; i + k < endA && k < distance; k++) {
        const offset = positions.get(a[i + k]);
        if (offset !== undefined && k + offset < distance) {
          distance = k + offset;
          dx = k;
          dy = offset;
        }
      }
    }
    i += dx;
    j += dy;
    const previous = spans.at(-1);
    if (previous && from - previous.to <= 4) {
      previous.to = i;
      previous.nextTo = j;
    } else spans.push({ from, to: i, nextFrom, nextTo: j });
  }
  const excerpt = (lines: string[], start: number, end: number) =>
    lines.slice(Math.max(0, start - 2), end + 2).join("\n");
  const location = (start: number, end: number) => end > start + 1 ? `lines ${start + 1}–${end}` : `line ${start + 1}`;
  return spans.map(({ from, to, nextFrom, nextTo }) => ({
    title: from === to ? "Add at " + location(nextFrom, nextTo)
      : (nextFrom === nextTo ? "Remove " : "Edit ") + location(from, to),
    before: excerpt(a, from, to),
    after: excerpt(b, nextFrom, nextTo),
  }));
}

/** Keep the first changed character on screen even after a long, unchanged line. */
export function reviewPreview(body: string, other = "", limit = 12000): string {
  if (body.length <= limit) return body;
  let offset = 0;
  while (offset < body.length && offset < other.length && body[offset] === other[offset]) offset++;
  const start = Math.min(body.length - limit, Math.max(0, offset - 240));
  const end = start + limit;
  return (start ? "… " : "") + body.slice(start, end) + (end < body.length ? " …" : "");
}
