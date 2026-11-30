import type { Component } from "obsidian";

/** Keep the Markdown table and its associations when the columns need more space. */
export function fitChatTables(result: HTMLElement, rendering: Component): void {
  const tables = new Map<HTMLElement, number>();
  for (const table of Array.from(result.querySelectorAll("table"))) {
    let wrapper = table.parentElement;
    if (!wrapper?.classList.contains("table-wrapper")) {
      wrapper = result.ownerDocument.createElement("div");
      table.before(wrapper);
      wrapper.append(table);
    }
    wrapper.classList.add("y-ai-table");
    const headings = Array.from(table.tHead?.rows[0]?.cells ?? []);
    const rows = Array.from(table.tBodies).flatMap(body => Array.from(body.rows));
    if (!headings.length || !rows.length || rows.some(row => row.cells.length !== headings.length)) continue;
    const rowWidths = Array.from(table.rows).flatMap(row => Array.from(row.cells));
    if (rowWidths.some(cell => cell.colSpan !== 1 || cell.rowSpan !== 1)) continue;
    const columns = headings.map(heading => heading.textContent?.trim() || `Column ${heading.cellIndex + 1}`);
    table.setAttribute("role", "table");
    table.tHead?.setAttribute("role", "rowgroup");
    for (const body of Array.from(table.tBodies)) body.setAttribute("role", "rowgroup");
    for (const row of Array.from(table.rows)) row.setAttribute("role", "row");
    for (const heading of headings) {
      heading.setAttribute("role", "columnheader");
      heading.scope = "col";
    }
    for (const row of rows) for (const cell of Array.from(row.cells)) {
      cell.setAttribute("role", "cell");
      const label = result.ownerDocument.createElement("span");
      label.className = "y-ai-cell-label";
      label.setAttribute("aria-hidden", "true");
      label.textContent = columns[cell.cellIndex];
      cell.prepend(label);
    }
    tables.set(wrapper, headings.length);
  }
  if (!tables.size) return;
  const win = result.ownerDocument.defaultView;
  const fit = () => {
    // Keep about three characters plus padding in each column at the current text size.
    const minimum = Math.max(40, 3 * (parseFloat(win?.getComputedStyle(result).fontSize ?? "") || 16));
    for (const [wrapper, columns] of tables) {
      if (wrapper.clientWidth) wrapper.classList.toggle("is-stacked", wrapper.clientWidth < columns * minimum);
    }
  };
  fit();
  if (!win?.ResizeObserver) return;
  const observer = new win.ResizeObserver(fit);
  observer.observe(result);
  rendering.register(() => observer.disconnect());
}
