// Keep a logical block across Markdown re-renders without retaining detached DOM.
const blocks = ".y-ai-result :is(p, tr, h1, h2, h3, h4, h5, h6, pre, li), .y-ai-request-text";
export interface ReadingPosition { turn: string; index: number; offset: number }

export function locateReadingPosition(messages: HTMLElement): ReadingPosition | undefined {
  const box = messages.getBoundingClientRect();
  if (!box.height || !box.width) return;
  const doc = messages.ownerDocument;
  const left = Math.max(0, box.left), right = Math.min(box.right, doc.documentElement.clientWidth);
  const y = box.top + Math.min(box.height / 2, 20);
  // A split pane can be clipped during a resize. Hit-test only the visible
  // part and fall back to geometry when a menu or the gap between rows wins.
  const block = doc.elementFromPoint((left + right) / 2, y)?.closest(blocks);
  const owner = block?.closest<HTMLElement>("[data-turn-id]");
  const article = owner && messages.contains(owner) ? owner
    : Array.from(messages.querySelectorAll<HTMLElement>("[data-turn-id]")).find(item => {
      const rect = item.getBoundingClientRect();
      return rect.top <= y && rect.bottom >= y;
    });
  if (!article?.dataset.turnId) return;
  const items = article.querySelectorAll(blocks);
  let index = 0;
  if (block && owner === article) index = Array.from(items).indexOf(block);
  else {
    let end = items.length;
    while (index < end) {
      const middle = Math.floor((index + end) / 2);
      if (items[middle].getBoundingClientRect().bottom < y) index = middle + 1;
      else end = middle;
    }
  }
  const visible = items[index];
  if (!visible) return;
  return { turn: article.dataset.turnId, index, offset: visible.getBoundingClientRect().top - box.top };
}

export function restoredScrollTop(messages: HTMLElement, position?: ReadingPosition): number | undefined {
  if (!position || position.index < 0) return;
  const article = Array.from(messages.querySelectorAll<HTMLElement>("[data-turn-id]"))
    .find(item => item.dataset.turnId === position.turn);
  const block = article?.querySelectorAll(blocks)[position.index];
  if (!block) return;
  return messages.scrollTop + block.getBoundingClientRect().top - messages.getBoundingClientRect().top - position.offset;
}
