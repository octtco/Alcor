/**
 * Zero-dependency, XSS-safe lightweight Markdown & Unified Diff renderer
 * tailored for the Personal Agent Local Research Lab UI.
 */

export function escapeHtml(raw) {
  return String(raw ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderInline(escapedLine) {
  return escapedLine
    .replace(/`([^`]+)`/g, '<code class="md-inline-code">$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\*([^*]+)\*/g, "<em>$1</em>")
    .replace(
      /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
      '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>'
    );
}

export function renderMarkdownHtml(source) {
  const text = String(source ?? "");
  if (!text.trim()) return "";

  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let inCode = false;
  let codeLang = "";
  let codeLines = [];
  let inUl = false;
  let inOl = false;
  let tableRows = [];

  const flushLists = () => {
    if (inUl) {
      out.push("</ul>");
      inUl = false;
    }
    if (inOl) {
      out.push("</ol>");
      inOl = false;
    }
  };

  const flushTable = () => {
    if (tableRows.length === 0) return;
    const rows = tableRows;
    tableRows = [];
    if (rows.length === 1) {
      out.push(`<p>${renderInline(escapeHtml(rows[0]))}</p>`);
      return;
    }
    const parseCells = (row) =>
      row
        .trim()
        .replace(/^\||\|$/g, "")
        .split("|")
        .map((c) => renderInline(escapeHtml(c.trim())));
    const headerCells = parseCells(rows[0]);
    const hasSep = /^\|?[\s:-]+(\|[\s:-]+)+\|?$/.test(rows[1].trim());
    const bodyStart = hasSep ? 2 : 1;
    let html = '<div class="md-table-wrap"><table class="md-table"><thead><tr>';
    for (const h of headerCells) html += `<th>${h}</th>`;
    html += "</tr></thead><tbody>";
    for (let i = bodyStart; i < rows.length; i += 1) {
      const cells = parseCells(rows[i]);
      html += "<tr>";
      for (const c of cells) html += `<td>${c}</td>`;
      html += "</tr>";
    }
    html += "</tbody></table></div>";
    out.push(html);
  };

  for (const rawLine of lines) {
    if (rawLine.trimStart().startsWith("```")) {
      flushLists();
      flushTable();
      if (!inCode) {
        inCode = true;
        codeLang = rawLine.trimStart().slice(3).trim();
        codeLines = [];
      } else {
        const langBadge = codeLang ? `<span class="md-code-lang">${escapeHtml(codeLang)}</span>` : "";
        out.push(
          `<div class="md-code-block">${langBadge}<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre></div>`
        );
        inCode = false;
        codeLang = "";
        codeLines = [];
      }
      continue;
    }

    if (inCode) {
      codeLines.push(rawLine);
      continue;
    }

    const trimmed = rawLine.trim();
    if (trimmed.startsWith("|") && trimmed.endsWith("|") && trimmed.includes("|")) {
      flushLists();
      tableRows.push(rawLine);
      continue;
    } else {
      flushTable();
    }

    if (!trimmed) {
      flushLists();
      continue;
    }

    if (/^---+$/.test(trimmed)) {
      flushLists();
      out.push('<hr class="md-hr" />');
      continue;
    }

    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      flushLists();
      const level = Math.min(4, headingMatch[1].length + 1);
      out.push(`<h${level} class="md-h">${renderInline(escapeHtml(headingMatch[2]))}</h${level}>`);
      continue;
    }

    if (trimmed.startsWith("> ")) {
      flushLists();
      out.push(`<blockquote class="md-quote">${renderInline(escapeHtml(trimmed.slice(2)))}</blockquote>`);
      continue;
    }

    const ulMatch = /^[-*+]\s+(.+)$/.exec(trimmed);
    if (ulMatch) {
      if (inOl) {
        out.push("</ol>");
        inOl = false;
      }
      if (!inUl) {
        out.push('<ul class="md-list">');
        inUl = true;
      }
      out.push(`<li>${renderInline(escapeHtml(ulMatch[1]))}</li>`);
      continue;
    }

    const olMatch = /^\d+\.\s+(.+)$/.exec(trimmed);
    if (olMatch) {
      if (inUl) {
        out.push("</ul>");
        inUl = false;
      }
      if (!inOl) {
        out.push('<ol class="md-list">');
        inOl = true;
      }
      out.push(`<li>${renderInline(escapeHtml(olMatch[1]))}</li>`);
      continue;
    }

    flushLists();
    out.push(`<p class="md-p">${renderInline(escapeHtml(rawLine))}</p>`);
  }

  if (inCode) {
    out.push(`<div class="md-code-block"><pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre></div>`);
  }
  flushLists();
  flushTable();
  return out.join("\n");
}

export function renderDiffHtml(diffText) {
  const raw = String(diffText ?? "").trim();
  if (!raw) {
    return '<div class="diff-empty">（无行级差异或首次创建快照）</div>';
  }
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  const rendered = lines.map((line) => {
    let cls = "diff-ctx";
    if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("@@")) {
      cls = "diff-meta";
    } else if (line.startsWith("+")) {
      cls = "diff-add";
    } else if (line.startsWith("-")) {
      cls = "diff-del";
    }
    return `<div class="diff-line ${cls}">${escapeHtml(line) || "&nbsp;"}</div>`;
  });
  return `<div class="diff-viewer">${rendered.join("")}</div>`;
}
