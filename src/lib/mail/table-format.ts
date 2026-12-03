/**
 * 邮件表格排版：编辑器插入、外部粘贴清洗与列宽/行高调整共用。
 *
 * 所有样式都写内联，保证发信后 Outlook / 网页端仍能保留固定列宽与换行；
 * 这里只处理表格结构，不负责 XSS 清洗（发信前仍走 sanitizeRichMailHtml）。
 */

/** 浅灰边框，避免默认黑色线条过重 */
export const MAIL_TABLE_BORDER = "1px solid #d1d5db";
export const MAIL_TABLE_CELL_PADDING = "6px 8px";

/** 把表格统一成固定布局，避免列宽被长文本撑开 */
export function styleMailTable(table: HTMLTableElement, options?: { width?: string }): void {
  table.style.borderCollapse = "collapse";
  table.style.tableLayout = "fixed";
  table.style.borderSpacing = "0";
  table.style.border = MAIL_TABLE_BORDER;
  if (options?.width) {
    table.style.width = options.width;
  } else if (!table.style.width) {
    table.style.width = "100%";
  }
  // 旧式属性会与内联样式冲突，统一移除
  table.removeAttribute("border");
  table.removeAttribute("cellpadding");
  table.removeAttribute("cellspacing");
}

export function styleMailTableCell(cell: HTMLTableCellElement): void {
  cell.style.border = MAIL_TABLE_BORDER;
  cell.style.padding = MAIL_TABLE_CELL_PADDING;
  cell.style.wordBreak = "break-all";
  cell.style.overflowWrap = "anywhere";
  cell.style.verticalAlign = "top";
  cell.removeAttribute("nowrap");
}

/** 插入表格：整数百分比等分列宽，避免发信端按内容重算 */
export function buildMailTable(rows: number, cols: number): HTMLTableElement {
  const table = document.createElement("table");
  styleMailTable(table, { width: "100%" });
  const tbody = document.createElement("tbody");
  const base = Math.floor(100 / cols);
  const remainder = 100 - base * cols;
  for (let rowIndex = 0; rowIndex < rows; rowIndex += 1) {
    const tr = document.createElement("tr");
    for (let colIndex = 0; colIndex < cols; colIndex += 1) {
      const td = document.createElement("td");
      styleMailTableCell(td);
      td.style.width = `${base + (colIndex < remainder ? 1 : 0)}%`;
      td.appendChild(document.createElement("br"));
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  return table;
}

/** Excel 常见 pt 宽度转成 px；px / % 原样返回 */
function normalizeCssLength(value: string): string {
  const trimmed = value.trim();
  const pt = /^(\d+(?:\.\d+)?)pt$/i.exec(trimmed);
  if (pt) {
    return `${Math.round(Number(pt[1]) * (4 / 3))}px`;
  }
  return trimmed;
}

/**
 * 清洗外部（Word / Excel / 网页）粘贴进来的表格 HTML：
 * - 去掉 Word/Excel 私有标签、style/script、class/id 与 mso-* 声明；
 * - 把 colgroup 列宽、width/height 属性转成 td 内联样式后移除原结构；
 * - 统一成浅色边框、固定布局、长文本自动换行。
 */
export function normalizePastedTableHtml(html: string): string {
  const container = document.createElement("div");
  container.innerHTML = html;

  container
    .querySelectorAll("style,script,meta,link,title,xml")
    .forEach((node) => node.remove());
  // Word/Excel 私有命名空间标签（o:p、v:shape、w:sdt 等）
  container.querySelectorAll("*").forEach((node) => {
    const tag = node.tagName.toLowerCase();
    if (tag.startsWith("o:") || tag.startsWith("v:") || tag.startsWith("w:")) {
      node.remove();
    }
  });
  container.querySelectorAll<HTMLElement>("*").forEach((node) => {
    node.removeAttribute("class");
    node.removeAttribute("id");
    node.removeAttribute("lang");
    node.removeAttribute("dir");
    // 剪贴板 HTML 可能带事件处理器或脚本链接，插入 DOM 前先剥离
    for (const attr of Array.from(node.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith("on")) {
        node.removeAttribute(attr.name);
        continue;
      }
      if (
        (name === "href" || name === "src" || name === "xlink:href") &&
        /^\s*(javascript|vbscript|data:text\/html)/i.test(attr.value)
      ) {
        node.removeAttribute(attr.name);
      }
    }
    for (const prop of Array.from(node.style)) {
      const value = node.style.getPropertyValue(prop);
      if (
        prop.toLowerCase().startsWith("mso-") ||
        /url\s*\(|expression|javascript|@import/i.test(value)
      ) {
        node.style.removeProperty(prop);
      }
    }
  });

  container.querySelectorAll("table").forEach((node) => {
    const table = node as HTMLTableElement;
    const colWidths: string[] = [];
    table.querySelectorAll("colgroup > col").forEach((col) => {
      const width =
        (col as HTMLElement).style.width ||
        (col.getAttribute("width") ? `${col.getAttribute("width")}px` : "");
      if (width) {
        colWidths.push(normalizeCssLength(width));
      }
    });
    table.querySelectorAll("colgroup").forEach((group) => group.remove());

    const rawWidth =
      table.style.width ||
      (table.getAttribute("width") ? `${table.getAttribute("width")}px` : "");
    table.removeAttribute("width");
    table.removeAttribute("height");
    styleMailTable(table, {
      width: rawWidth ? normalizeCssLength(rawWidth) : "100%",
    });

    // 合并单元格时列索引与列宽不再一一对应，保留原宽度以免错位
    const hasSpan = Array.from(table.rows).some((row) =>
      Array.from(row.cells).some((cell) => cell.colSpan > 1 || cell.rowSpan > 1),
    );

    Array.from(table.rows).forEach((row) => {
      row.removeAttribute("style");
      Array.from(row.cells).forEach((cell, index) => {
        const td = cell as HTMLTableCellElement;
        const widthAttr = td.getAttribute("width");
        const heightAttr = td.getAttribute("height");
        if (!td.style.width && widthAttr) {
          td.style.width = normalizeCssLength(`${widthAttr}px`);
        }
        if (!td.style.height && heightAttr) {
          td.style.height = normalizeCssLength(`${heightAttr}px`);
        }
        td.removeAttribute("width");
        td.removeAttribute("height");
        styleMailTableCell(td);
        if (!hasSpan && !td.style.width && colWidths[index]) {
          td.style.width = colWidths[index];
        }
      });
    });
  });

  return container.innerHTML;
}
