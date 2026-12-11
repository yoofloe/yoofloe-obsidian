import type { Component } from "obsidian";

/** Keep the Markdown table and its associations when the columns need more space. */
export function fitChatTables(result: HTMLElement, rendering: Component): void {
  const tables = new Map<HTMLElement, { columns: string[]; cells: HTMLTableCellElement[] }>();
  for (const table of Array.from(result.querySelectorAll("table"))) {
    let wrapper = table.parentElement;
    if (!wrapper?.classList.contains("table-wrapper")) {
      wrapper = (wrapper ?? result).createDiv({ cls: "table-wrapper" });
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
    const cells = rows.flatMap(row => Array.from(row.cells));
    for (const cell of cells) cell.setAttribute("role", "cell");
    tables.set(wrapper, { columns, cells });
  }
  if (!tables.size) return;
  const win = result.ownerDocument.defaultView;
  const fit = () => {
    // Keep about three characters plus padding in each column at the current text size.
    const minimum = Math.max(40, 3 * (parseFloat(win?.getComputedStyle(result).fontSize ?? "") || 16));
    const changes = Array.from(tables, ([wrapper, data]) => ({ wrapper, data, width: wrapper.clientWidth }));
    for (const { wrapper, data, width } of changes) {
      const stacked = width < data.columns.length * minimum;
      if (!width || wrapper.classList.contains("is-stacked") === stacked) continue;
      wrapper.classList.toggle("is-stacked", stacked);
      for (const cell of data.cells) {
        if (stacked) {
          // Generated labels stay out of copied text, including partial selections.
          const label = cell.createSpan({ cls: "y-ai-cell-label", attr: {
            "aria-hidden": "true", "data-label": data.columns[cell.cellIndex]
          } });
          cell.prepend(label);
        } else cell.querySelector(":scope > .y-ai-cell-label")?.remove();
      }
    }
  };
  fit();
  if (!win?.ResizeObserver) return;
  const observer = new win.ResizeObserver(fit);
  observer.observe(result);
  rendering.register(() => observer.disconnect());
}
