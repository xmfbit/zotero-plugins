(function (root) {
  "use strict";

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function getKatex(explicit) {
    if (explicit && typeof explicit.renderToString === "function") return explicit;
    if (root && root.katex && typeof root.katex.renderToString === "function") return root.katex;
    if (typeof katex !== "undefined" && katex && typeof katex.renderToString === "function") return katex;
    return null;
  }

  function renderTexToHtml(tex, displayMode, katexImpl) {
    const clean = String(tex || "").trim();
    if (!clean) return "";
    const k = getKatex(katexImpl);
    let innerHtml;
    if (k) {
      try {
        innerHtml = k.renderToString(clean, {
          displayMode: Boolean(displayMode),
          throwOnError: false,
          strict: false,
          trust: false,
          output: "htmlAndMathml",
        });
      }
      catch {
        innerHtml = `<code>${escapeHtml(clean)}</code>`;
      }
    }
    else {
      innerHtml = `<code>${escapeHtml(clean)}</code>`;
    }

    const encodedTex = escapeHtml(clean);
    if (displayMode) {
      return (
        `<div class="pc-math-block" data-tex="${encodedTex}">` +
        `<button type="button" class="pc-copy-tex" title="Copy LaTeX">TeX</button>` +
        `<div class="pc-math-scroll">${innerHtml}</div>` +
        `</div>`
      );
    }
    return `<span class="pc-math-inline" data-tex="${encodedTex}">${innerHtml}</span>`;
  }

  function sanitizeUrl(rawUrl) {
    const url = String(rawUrl || "").trim();
    if (/^(?:https?:\/\/|zotero:\/\/)/i.test(url)) {
      return url;
    }
    return "";
  }

  /**
   * Stash fenced code blocks and inline code spans before math or markdown parsing.
   */
  function stashCode(text, stashFn) {
    // 1. Fenced code blocks: ```lang\n...\n```
    let out = text.replace(/(^|\n)(`{3,}|~{3,})([^\n]*)\n([\s\S]*?)\n\2(?=\n|$)/g, (_m, lead, _fence, lang, code) => {
      const langLabel = String(lang || "").trim();
      const badge = langLabel ? `<span class="pc-code-lang">${escapeHtml(langLabel)}</span>` : "";
      const html =
        `<div class="pc-code-block">` +
        `<div class="pc-code-head">${badge}<button type="button" class="pc-copy-code">Copy</button></div>` +
        `<pre><code>${escapeHtml(code)}</code></pre>` +
        `</div>`;
      return `${lead}${stashFn(html, true)}`;
    });

    // Unclosed trailing fenced code block during streaming
    out = out.replace(/(^|\n)(`{3,})([^\n]*)\n([\s\S]*)$/g, (_m, lead, _fence, lang, code) => {
      const langLabel = String(lang || "").trim();
      const badge = langLabel ? `<span class="pc-code-lang">${escapeHtml(langLabel)}</span>` : "";
      const html =
        `<div class="pc-code-block">` +
        `<div class="pc-code-head">${badge}<button type="button" class="pc-copy-code">Copy</button></div>` +
        `<pre><code>${escapeHtml(code)}</code></pre>` +
        `</div>`;
      return `${lead}${stashFn(html, true)}`;
    });

    // 2. Inline code spans (`...` or ``...``)
    out = out.replace(/(`+)([^\n`]+?)\1/g, (_m, _ticks, code) => {
      return stashFn(`<code class="pc-inline-code">${escapeHtml(code)}</code>`, false);
    });

    return out;
  }

  /**
   * Extract and render all LaTeX math delimiters BEFORE markdown processing:
   * $$...$$, \[...\], \begin{align|equation|gather|multline|cases}...\end{...}, \(...\), $...$
   */
  function stashMath(text, katexImpl, stashFn, renderMathHtml) {
    const render =
      typeof renderMathHtml === "function"
        ? renderMathHtml
        : (tex, displayMode) => renderTexToHtml(tex, displayMode, katexImpl);

    let out = text;

    // 1. Display math: $$ ... $$ (single or multi-line)
    out = out.replace(/(^|[^\\])\$\$([\s\S]+?)\$\$/g, (_m, prefix, tex) => {
      return `${prefix}${stashFn(render(tex, true), true)}`;
    });

    // 2. Display math: \[ ... \] (single or multi-line, not preceded by \)
    out = out.replace(/(^|[^\\])\\\[([\s\S]+?)\\\]/g, (_m, prefix, tex) => {
      return `${prefix}${stashFn(render(tex, true), true)}`;
    });

    // 3. Standalone LaTeX math environments
    out = out.replace(
      /\\begin\{(equation\*?|align\*?|aligned\*?|gather\*?|gathered\*?|multline\*?|cases|bmatrix|pmatrix|vmatrix)\}([\s\S]+?)\\end\{\1\}/g,
      (full) => stashFn(render(full, true), true)
    );

    // 4. Inline math: \( ... \)
    out = out.replace(/(^|[^\\])\\\(([\s\S]+?)\\\)/g, (_m, prefix, tex) => {
      return `${prefix}${stashFn(render(tex, false), false)}`;
    });

    // 5. Inline math: $ ... $ (currency-safe)
    out = out.replace(
      /(^|[^\\$\d])\$(?!\s)((?:[^\n\s$]|[^\n\s$][^\n$]*?[^\n\s$]))\$(?!\d|\$)/g,
      (_m, prefix, tex) => {
        return `${prefix}${stashFn(render(tex, false), false)}`;
      }
    );

    return out;
  }

  /**
   * Auto-link page citations ([p. 3], 第 3 页, Page 3) and library item citations ([item:ABCD1234])
   * on non-HTML-tag segments.
   */
  function linkCitationsInHtml(html) {
    return html
      .split(/(<[^>]+>)/g)
      .map((part) => {
        if (!part || part.startsWith("<")) return part;
        let p = part;
        p = p.replace(/\[p\.?\s*(\d+)(?:\s*[-–]\s*\d+)?\]/gi, (m, page) => {
          return `<a href="#" class="pc-page-ref" data-page="${page}">${m}</a>`;
        });
        p = p.replace(/\(p\.?\s*(\d+)(?:\s*[-–]\s*\d+)?\)/gi, (m, page) => {
          return `<a href="#" class="pc-page-ref" data-page="${page}">${m}</a>`;
        });
        p = p.replace(/(第\s*(\d+)\s*页|\bPage\s+(\d+)\b)/gi, (m, _whole, zhPage, enPage) => {
          const page = zhPage || enPage;
          return `<a href="#" class="pc-page-ref" data-page="${page}">${m}</a>`;
        });
        p = p.replace(/\[item:([A-Z0-9]{8})\]/gi, (m, key) => {
          return `<a href="#" class="pc-item-ref" data-item-key="${key.toUpperCase()}">${m}</a>`;
        });
        p = p.replace(/zotero:\/\/select\/library\/items\/([A-Z0-9]{8})/gi, (m, key) => {
          return `<a href="#" class="pc-item-ref" data-item-key="${key.toUpperCase()}">[item:${key.toUpperCase()}]</a>`;
        });
        return p;
      })
      .join("");
  }

  function renderInlineMarkdown(escapedLine) {
    let s = escapedLine;
    // Links: [text](url)
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label, rawUrl) => {
      const safe = sanitizeUrl(rawUrl.replace(/&amp;/g, "&"));
      if (!safe) return `${label} (${rawUrl})`;
      if (safe.startsWith("zotero://select/library/items/")) {
        const keyMatch = safe.match(/items\/([A-Z0-9]{8})/i);
        if (keyMatch) {
          return `<a href="#" class="pc-item-ref" data-item-key="${keyMatch[1].toUpperCase()}">${label}</a>`;
        }
      }
      return `<a href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
    });

    // Bold **...** or __...__
    s = s.replace(/\*\*([^\n*]+?)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/(^|[^\w])__([^\n_]+?)__(?=[^\w]|$)/g, "$1<strong>$2</strong>");

    // Strikethrough ~~...~~
    s = s.replace(/~~([^\n~]+?)~~/g, "<del>$1</del>");

    // Italic *...* or _..._
    s = s.replace(/(^|[^*])\*([^*\n]+?)\*(?!\*)/g, "$1<em>$2</em>");
    s = s.replace(/(^|[^\w])_([^_\n]+?)_(?=[^\w]|$)/g, "$1<em>$2</em>");

    return linkCitationsInHtml(s);
  }

  function splitTableRow(line) {
    const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
    return trimmed.split("|").map((c) => c.trim());
  }

  function isTableSeparator(line) {
    const trimmed = line.trim();
    if (!trimmed.includes("|")) return false;
    const cells = splitTableRow(trimmed);
    return cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/.test(c));
  }

  function parseAlignments(sepLine) {
    return splitTableRow(sepLine).map((c) => {
      if (c.startsWith(":") && c.endsWith(":")) return "center";
      if (c.endsWith(":")) return "right";
      return "left";
    });
  }

  function renderMarkdown(rawText, { katexImpl, renderMathHtml } = {}) {
    const text = String(rawText || "").replace(/\r\n/g, "\n");
    if (!text.trim()) return "";

    const tokens = [];
    const stash = (html, isBlock) => {
      const id = tokens.length;
      tokens.push({ html, isBlock });
      return isBlock ? `\n@@PC_BLK_${id}@@\n` : `@@PC_INL_${id}@@`;
    };

    let processed = stashCode(text, stash);
    processed = stashMath(processed, katexImpl, stash, renderMathHtml);

    const lines = processed.split("\n");
    const out = [];
    let i = 0;

    const isBlockTokenLine = (l) => /^\s*@@PC_BLK_(\d+)@@\s*$/.test(l);
    const isHeading = (l) => /^\s{0,3}(#{1,6})\s+(.+)$/.test(l);
    const isHr = (l) => /^\s{0,3}(?:-\s*){3,}$|^\s{0,3}(?:\*\s*){3,}$|^\s{0,3}(?:_\s*){3,}$/.test(l);
    const isQuote = (l) => /^\s{0,3}>\s?/.test(l);
    const isUl = (l) => /^\s*[-*+]\s+/.test(l);
    const isOl = (l) => /^\s*\d+\.\s+/.test(l);

    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) {
        i++;
        continue;
      }

      const blkMatch = line.match(/^\s*@@PC_BLK_(\d+)@@\s*$/);
      if (blkMatch) {
        out.push(`@@PC_BLK_${blkMatch[1]}@@`);
        i++;
        continue;
      }

      const hMatch = line.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*$/);
      if (hMatch) {
        const level = hMatch[1].length;
        out.push(`<h${level}>${renderInlineMarkdown(escapeHtml(hMatch[2]))}</h${level}>`);
        i++;
        continue;
      }

      if (isHr(line)) {
        out.push("<hr/>");
        i++;
        continue;
      }

      // GFM Table
      if (
        i + 1 < lines.length &&
        line.includes("|") &&
        isTableSeparator(lines[i + 1])
      ) {
        const headers = splitTableRow(line);
        const aligns = parseAlignments(lines[i + 1]);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].trim() && lines[i].includes("|") && !isBlockTokenLine(lines[i])) {
          rows.push(splitTableRow(lines[i]));
          i++;
        }
        const ths = headers
          .map((h, idx) => `<th style="text-align:${aligns[idx] || "left"}">${renderInlineMarkdown(escapeHtml(h))}</th>`)
          .join("");
        const trs = rows
          .map((r) => {
            const tds = headers
              .map((_, idx) => `<td style="text-align:${aligns[idx] || "left"}">${renderInlineMarkdown(escapeHtml(r[idx] || ""))}</td>`)
              .join("");
            return `<tr>${tds}</tr>`;
          })
          .join("");
        out.push(`<div class="pc-table-wrap"><table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`);
        continue;
      }

      // Blockquote
      if (isQuote(line)) {
        const qLines = [];
        while (i < lines.length && isQuote(lines[i])) {
          qLines.push(lines[i].replace(/^\s{0,3}>\s?/, ""));
          i++;
        }
        const innerHtml = renderInlineMarkdown(escapeHtml(qLines.join("\n"))).replace(/\n/g, "<br/>");
        out.push(`<blockquote><p>${innerHtml}</p></blockquote>`);
        continue;
      }

      // Lists
      if (isUl(line) || isOl(line)) {
        const ordered = isOl(line);
        const tag = ordered ? "ol" : "ul";
        const items = [];
        while (i < lines.length && (ordered ? isOl(lines[i]) : isUl(lines[i]))) {
          const itemText = lines[i].replace(ordered ? /^\s*\d+\.\s+/ : /^\s*[-*+]\s+/, "");
          const itemParts = [renderInlineMarkdown(escapeHtml(itemText))];
          i++;
          while (
            i < lines.length &&
            lines[i].trim() &&
            !isUl(lines[i]) &&
            !isOl(lines[i]) &&
            !isHeading(lines[i]) &&
            !isQuote(lines[i]) &&
            !isHr(lines[i]) &&
            !isBlockTokenLine(lines[i])
          ) {
            itemParts.push(renderInlineMarkdown(escapeHtml(lines[i].trim())));
            i++;
          }
          items.push(`<li>${itemParts.join("<br/>")}</li>`);
        }
        out.push(`<${tag}>${items.join("")}</${tag}>`);
        continue;
      }

      // Paragraph
      const pLines = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !isBlockTokenLine(lines[i]) &&
        !isHeading(lines[i]) &&
        !isHr(lines[i]) &&
        !isQuote(lines[i]) &&
        !isUl(lines[i]) &&
        !isOl(lines[i]) &&
        !(i + 1 < lines.length && lines[i].includes("|") && isTableSeparator(lines[i + 1]))
      ) {
        pLines.push(renderInlineMarkdown(escapeHtml(lines[i])));
        i++;
      }
      if (pLines.length) {
        out.push(`<p>${pLines.join("<br/>")}</p>`);
      }
    }

    let html = out.join("\n");
    // Restore stashed tokens (iterate twice in case of nesting)
    for (let pass = 0; pass < 2; pass++) {
      html = html.replace(/@@PC_(?:BLK|INL)_(\d+)@@/g, (_m, idStr) => {
        const entry = tokens[Number(idStr)];
        return entry ? entry.html : "";
      });
    }
    return html;
  }

  /**
   * Convert Markdown with LaTeX math into Zotero Note Editor HTML
   * (`<pre class="math">$$...$$</pre>` and `<span class="math">$...$</span>`).
   */
  function convertMarkdownToZoteroNoteHtml(rawText) {
    return renderMarkdown(rawText, {
      renderMathHtml(tex, displayMode) {
        const clean = String(tex || "").trim();
        if (!clean) return "";
        return displayMode
          ? `<pre class="math">$$${escapeHtml(clean)}$$</pre>`
          : `<span class="math">$${escapeHtml(clean)}$</span>`;
      },
    });
  }

  const PaperChatMarkdown = {
    escapeHtml,
    renderMarkdown,
    convertMarkdownToZoteroNoteHtml,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = PaperChatMarkdown;
  }
  if (root) {
    root.PaperChatMarkdown = PaperChatMarkdown;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
