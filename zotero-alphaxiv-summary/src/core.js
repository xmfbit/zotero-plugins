(function (root) {
  "use strict";

  const MODERN_ID_RE = /\b(\d{4}\.\d{4,5})(?:v\d+)?\b/i;
  const LEGACY_ARCHIVE_RE = /\b([a-z-]+(?:\.[a-z]{2})?\/\d{7})(?:v\d+)?\b/i;
  const ARXIV_DOI_RE = /10\.48550\/arXiv\.([^\s,;]+)/i;
  const PAPER_URL_RE = /https?:\/\/(?:(?:export\.)?arxiv\.org|(?:www\.)?alphaxiv\.org)\/(?:abs|pdf|overview|html|e-print)\/([^?\s#]+?)(?:\.pdf|\.md)?(?:[?#]|$)/i;
  const ARXIV_PREFIX_RE = /\barXiv\s*:\s*([^\s,\];]+)/i;

  function normalizeBaseId(rawId) {
    if (!rawId) return null;
    const s = String(rawId)
      .trim()
      .replace(/^arXiv:/i, "")
      .replace(/\.(?:pdf|md)$/i, "");
    let m = s.match(MODERN_ID_RE);
    if (m) return m[1];
    m = s.match(LEGACY_ARCHIVE_RE);
    if (m) return m[1].toLowerCase();
    return null;
  }

  function extractArxivBaseId(fields) {
    if (!fields || typeof fields !== "object") return null;

    if (fields.archiveID) {
      const id = normalizeBaseId(fields.archiveID);
      if (id) return id;
    }
    if (fields.DOI) {
      const m = String(fields.DOI).match(ARXIV_DOI_RE);
      if (m) {
        const id = normalizeBaseId(m[1]);
        if (id) return id;
      }
    }
    if (fields.url) {
      const m = String(fields.url).match(PAPER_URL_RE);
      if (m) {
        const id = normalizeBaseId(m[1]);
        if (id) return id;
      }
    }
    if (fields.extra) {
      const extra = String(fields.extra);
      const pm = extra.match(ARXIV_PREFIX_RE);
      if (pm) {
        const id = normalizeBaseId(pm[1]);
        if (id) return id;
      }
      const um = extra.match(PAPER_URL_RE);
      if (um) {
        const id = normalizeBaseId(um[1]);
        if (id) return id;
      }
      const dm = extra.match(ARXIV_DOI_RE);
      if (dm) {
        const id = normalizeBaseId(dm[1]);
        if (id) return id;
      }
    }
    return null;
  }

  function escapeHtml(text) {
    return String(text || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function parseHtmlImgTag(tagStr) {
    if (!tagStr) return null;
    const srcMatch = tagStr.match(/\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i);
    const rawSrc = srcMatch ? (srcMatch[1] ?? srcMatch[2] ?? srcMatch[3] ?? "").trim() : "";
    if (!/^https?:\/\/[^\s"'<>]+$/i.test(rawSrc)) {
      return null;
    }
    const altMatch = tagStr.match(/\balt\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i);
    const alt = altMatch ? (altMatch[1] ?? altMatch[2] ?? altMatch[3] ?? "").trim() : "";
    return { src: rawSrc, alt };
  }

  function extractImageUrls({ overviewData, rawMarkdown }) {
    const text = (overviewData && overviewData.overview) || rawMarkdown || "";
    if (!text) return [];
    const seen = new Set();
    const urls = [];
    const addUrl = (u) => {
      if (u && /^https?:\/\/[^\s"'<>]+$/i.test(u) && !seen.has(u)) {
        seen.add(u);
        urls.push(u);
      }
    };

    const mdRe = /!\[[^\]]*\]\((https?:\/\/[^\s)]+)\)/g;
    let m;
    while ((m = mdRe.exec(text)) !== null) {
      addUrl(m[1]);
    }

    const htmlRe = /<img\b[^>]*>/gi;
    while ((m = htmlRe.exec(text)) !== null) {
      const parsed = parseHtmlImgTag(m[0]);
      if (parsed) addUrl(parsed.src);
    }

    return urls;
  }

  function lookupImageEntry(imageMap, url) {
    if (!imageMap || !url) return null;
    if (typeof imageMap.get === "function") return imageMap.get(url) || null;
    return imageMap[url] || null;
  }

  function renderImageHtml(url, alt, imageMap) {
    const entry = lookupImageEntry(imageMap, url);
    if (entry && entry.attachmentKey) {
      const altAttr = alt ? ` alt="${escapeHtml(alt)}"` : "";
      return `<img data-attachment-key="${escapeHtml(entry.attachmentKey)}"${altAttr} />`;
    }
    const label = alt && alt.trim() ? alt.trim() : "查看原图";
    return `<em>[配图]</em> <a href="${escapeHtml(url)}">${escapeHtml(label)}</a>`;
  }

  function renderInlineMarkdown(text, imageMap) {
    if (!text) return "";
    const placeholders = [];
    const stash = (html) => {
      const idx = placeholders.length;
      placeholders.push(html);
      return `\u0000PH${idx}\u0000`;
    };

    let work = String(text);

    // Inline code spans first
    work = work.replace(/`([^`]+)`/g, (_, code) => stash(`<code>${escapeHtml(code)}</code>`));

    // Inline math: $$...$$, \(...\), and $...$ before HTML escaping and italic/bold parsing
    work = work.replace(/\$\$([^\n]+?)\$\$/g, (_, tex) => {
      const clean = tex.trim();
      return clean ? stash(`<span class="math">$${escapeHtml(clean)}$</span>`) : "";
    });
    work = work.replace(/\\\(([^\n]+?)\\\)/g, (_, tex) => {
      const clean = tex.trim();
      return clean ? stash(`<span class="math">$${escapeHtml(clean)}$</span>`) : "";
    });
    work = work.replace(
      /(^|[^\\$])\$(?!\s)((?:\\.|[^$\\\n])*?[^\s$\\]|[^\s$\\])\$(?![0-9$])/g,
      (full, prefix, tex) => {
        const clean = tex.trim();
        if (!clean) return full;
        return `${prefix}${stash(`<span class="math">$${escapeHtml(clean)}$</span>`)}`;
      }
    );

    // Raw HTML <img ...> tags
    work = work.replace(/<img\b[^>]*>/gi, (tag) => {
      const parsed = parseHtmlImgTag(tag);
      if (!parsed) return "";
      return stash(renderImageHtml(parsed.src, parsed.alt, imageMap));
    });

    // Markdown images ![alt](https://...)
    work = work.replace(/!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/g, (_, alt, href) => {
      return stash(renderImageHtml(href, alt, imageMap));
    });

    // Markdown links [label](https://...)
    work = work.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, href) => {
      return stash(`<a href="${escapeHtml(href)}">${escapeHtml(label)}</a>`);
    });

    // Escape remaining raw text
    work = escapeHtml(work);

    // Bold and italic
    work = work.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    work = work.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");

    // Restore placeholders
    work = work.replace(/\u0000PH(\d+)\u0000/g, (_, idx) => placeholders[Number(idx)] || "");
    return work;
  }

  function isTableSeparator(line) {
    return /^\s*\|?(?:\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?\s*$/.test(line);
  }

  function splitTableRow(line) {
    let trimmed = line.trim();
    if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
    if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1);
    return trimmed.split("|").map((c) => c.trim());
  }

  function markdownToZoteroHtml(md, imageMap) {
    if (!md) return "";
    const lines = String(md).replace(/\r\n?/g, "\n").split("\n");
    const out = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      if (!line.trim()) {
        i++;
        continue;
      }

      // Display math blocks: single-line $$...$$ or \[...\] or multi-line $$ / \[ ... $$ / \]
      const singleDollarDisplay = line.match(/^\s*\$\$(.+?)\$\$\s*$/);
      if (singleDollarDisplay) {
        const tex = singleDollarDisplay[1].trim();
        if (tex) out.push(`<pre class="math">$$${escapeHtml(tex)}$$</pre>`);
        i++;
        continue;
      }
      const singleBracketDisplay = line.match(/^\s*\\\[(.+?)\\\]\s*$/);
      if (singleBracketDisplay) {
        const tex = singleBracketDisplay[1].trim();
        if (tex) out.push(`<pre class="math">$$${escapeHtml(tex)}$$</pre>`);
        i++;
        continue;
      }
      if (/^\s*\$\$\s*$/.test(line)) {
        const mathLines = [];
        i++;
        while (i < lines.length && !/^\s*\$\$\s*$/.test(lines[i])) {
          mathLines.push(lines[i]);
          i++;
        }
        if (i < lines.length) i++;
        const tex = mathLines.join("\n").trim();
        if (tex) out.push(`<pre class="math">$$${escapeHtml(tex)}$$</pre>`);
        continue;
      }
      if (/^\s*\\\[\s*$/.test(line)) {
        const mathLines = [];
        i++;
        while (i < lines.length && !/^\s*\\\]\s*$/.test(lines[i])) {
          mathLines.push(lines[i]);
          i++;
        }
        if (i < lines.length) i++;
        const tex = mathLines.join("\n").trim();
        if (tex) out.push(`<pre class="math">$$${escapeHtml(tex)}$$</pre>`);
        continue;
      }

      // Fenced code block
      const fenceMatch = line.match(/^\s*```(.*)$/);
      if (fenceMatch) {
        const codeLines = [];
        i++;
        while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
          codeLines.push(lines[i]);
          i++;
        }
        if (i < lines.length) i++;
        out.push(`<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
        continue;
      }

      // Horizontal rule
      if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
        out.push("<hr/>");
        i++;
        continue;
      }

      // Heading (# .. #### -> h2 .. h5)
      const hMatch = line.match(/^\s*(#{1,5})\s+(.+?)\s*#*$/);
      if (hMatch) {
        const level = Math.min(6, hMatch[1].length + 1);
        out.push(`<h${level}>${renderInlineMarkdown(hMatch[2], imageMap)}</h${level}>`);
        i++;
        continue;
      }

      // Table
      if (line.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
        const headers = splitTableRow(line);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].includes("|") && lines[i].trim() !== "") {
          rows.push(splitTableRow(lines[i]));
          i++;
        }
        const ths = headers.map((h) => `<th>${renderInlineMarkdown(h, imageMap)}</th>`).join("");
        const trs = rows
          .map((r) => `<tr>${r.map((c) => `<td>${renderInlineMarkdown(c, imageMap)}</td>`).join("")}</tr>`)
          .join("");
        out.push(`<table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>`);
        continue;
      }

      // Blockquote
      if (/^\s*>\s?/.test(line)) {
        const quoteLines = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
          quoteLines.push(lines[i].replace(/^\s*>\s?/, ""));
          i++;
        }
        out.push(`<blockquote><p>${renderInlineMarkdown(quoteLines.join(" "), imageMap)}</p></blockquote>`);
        continue;
      }

      // Unordered list
      if (/^\s*[-*+]\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
          items.push(`<li>${renderInlineMarkdown(lines[i].replace(/^\s*[-*+]\s+/, ""), imageMap)}</li>`);
          i++;
        }
        out.push(`<ul>${items.join("")}</ul>`);
        continue;
      }

      // Ordered list
      if (/^\s*\d+[.)]\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
          items.push(`<li>${renderInlineMarkdown(lines[i].replace(/^\s*\d+[.)]\s+/, ""), imageMap)}</li>`);
          i++;
        }
        out.push(`<ol>${items.join("")}</ol>`);
        continue;
      }

      // Paragraph
      const paraLines = [];
      while (
        i < lines.length &&
        lines[i].trim() !== "" &&
        !/^\s*(?:#{1,5}\s+|```|>\s?|[-*+]\s+|\d+[.)]\s+|---+|\*\*\*+|\$\$|\\\[)/.test(lines[i])
      ) {
        if (lines[i].includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
          break;
        }
        paraLines.push(lines[i].trim());
        i++;
      }
      if (paraLines.length) {
        out.push(`<p>${renderInlineMarkdown(paraLines.join(" "), imageMap)}</p>`);
      }
    }

    return out.join("\n");
  }

  function isAlphaXivNoteHtml(html, baseId) {
    if (!html || typeof html !== "string") return false;
    if (baseId) {
      const escaped = baseId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (new RegExp(`data-alphaxiv-id=["']${escaped}["']`, "i").test(html)) {
        return true;
      }
    }
    return /data-alphaxiv-id=/i.test(html) || /\[alphaXiv AI (?:总结|Summary)\]/i.test(html);
  }

  function renderBulletSection(heading, items) {
    if (!Array.isArray(items) || items.length === 0) return "";
    const lis = items
      .filter((x) => x && String(x).trim())
      .map((x) => `<li>${renderInlineMarkdown(String(x).trim())}</li>`)
      .join("");
    if (!lis) return "";
    return `<h3>${escapeHtml(heading)}</h3>\n<ul>${lis}</ul>`;
  }

  function renderSummaryNoteHtml({ baseId, paperMeta, overviewData, rawMarkdown, lang, options, imageMap }) {
    const opts = Object.assign({ includeFullOverview: true, includeCitations: true }, options || {});
    const isZh = lang === "zh";
    const meta = paperMeta || {};
    const od = overviewData || {};
    const sum = od.summary || {};
    const titles = od.summarySectionTitles || {};

    const paperTitle = od.title || meta.title || `arXiv:${baseId}`;
    const prefix = isZh ? "[alphaXiv AI 总结]" : "[alphaXiv AI Summary]";
    const absUrl = `https://www.alphaxiv.org/abs/${baseId}`;
    const ovUrl = `https://www.alphaxiv.org/overview/${baseId}`;

    const parts = [];
    parts.push(`<h1>${escapeHtml(prefix)} ${escapeHtml(paperTitle)}</h1>`);

    const metaBits = [
      `<strong>arXiv:</strong> <code>${escapeHtml(baseId)}</code>` +
        (meta.versionLabel ? ` (${escapeHtml(meta.versionLabel)})` : ""),
      `<strong>${isZh ? "语言" : "Lang"}:</strong> ${escapeHtml(lang || "en")}`,
    ];
    if (typeof meta.citationsCount === "number" && meta.citationsCount > 0) {
      metaBits.push(`<strong>${isZh ? "引用数" : "Citations"}:</strong> ${meta.citationsCount}`);
    }
    metaBits.push(`<a href="${escapeHtml(absUrl)}">alphaXiv 论文页</a>`);
    metaBits.push(`<a href="${escapeHtml(ovUrl)}">alphaXiv AI Overview</a>`);
    parts.push(`<p>${metaBits.join(" · ")}</p>`);

    if (overviewData) {
      if (sum.summary) {
        const sumLabel = titles.summary || (isZh ? "AI 核心摘要" : "Executive Summary");
        parts.push(`<h2>${escapeHtml(sumLabel)}</h2>`);
        parts.push(`<blockquote><p>${renderInlineMarkdown(sum.summary)}</p></blockquote>`);
      }

      const problemTitle = titles.problem || (isZh ? "研究问题 (Problem)" : "Problem");
      const methodTitle = titles.method || (isZh ? "核心方法 (Method)" : "Method");
      const resultsTitle = titles.results || (isZh ? "主要结果 (Results)" : "Results");
      const insightsTitle = titles.takeaways || (isZh ? "关键要点 (Takeaways)" : "Key Insights");

      for (const sec of [
        renderBulletSection(problemTitle, sum.originalProblem),
        renderBulletSection(methodTitle, sum.solution),
        renderBulletSection(resultsTitle, sum.results),
        renderBulletSection(insightsTitle, sum.keyInsights),
      ]) {
        if (sec) parts.push(sec);
      }

      const absText = od.abstract || meta.abstract;
      if (absText) {
        const absLabel = titles.abstract || (isZh ? "论文摘要 (Abstract)" : "Abstract");
        parts.push(`<h2>${escapeHtml(absLabel)}</h2>`);
        parts.push(`<p>${renderInlineMarkdown(absText)}</p>`);
      }

      if (opts.includeFullOverview && od.overview) {
        parts.push("<hr/>");
        parts.push(`<h2>${isZh ? "深度导读 (Overview)" : "Full Overview"}</h2>`);
        parts.push(markdownToZoteroHtml(od.overview, imageMap));
      }

      if (opts.includeCitations && Array.isArray(od.citations) && od.citations.length > 0) {
        const citTitle =
          (od.overviewSectionTitles && od.overviewSectionTitles.relevantCitations) ||
          (isZh ? "相关核心引用" : "Relevant Citations");
        parts.push("<hr/>");
        parts.push(`<h2>${escapeHtml(citTitle)}</h2>`);
        const citLis = od.citations
          .map((c) => {
            const t = c.title ? `<strong>${escapeHtml(c.title)}</strong>` : "";
            const fc = c.fullCitation ? ` — ${escapeHtml(c.fullCitation)}` : "";
            const just = c.justification ? `<br/><em>${renderInlineMarkdown(c.justification)}</em>` : "";
            return `<li>${t}${fc}${just}</li>`;
          })
          .join("");
        parts.push(`<ul>${citLis}</ul>`);
      }
    }
    else if (rawMarkdown) {
      if (meta.abstract) {
        parts.push(`<h2>${isZh ? "论文摘要 (Abstract)" : "Abstract"}</h2>`);
        parts.push(`<p>${renderInlineMarkdown(meta.abstract)}</p>`);
      }
      parts.push("<hr/>");
      parts.push(markdownToZoteroHtml(rawMarkdown, imageMap));
    }

    const versionAttr = escapeHtml(meta.versionId || meta.versionLabel || "");
    return `<div data-schema-version="9" data-alphaxiv-id="${escapeHtml(baseId)}" data-alphaxiv-lang="${escapeHtml(lang || "en")}" data-alphaxiv-version="${versionAttr}">\n${parts.join("\n")}\n</div>`;
  }

  function pickAbstractForItem(paperMeta, overviewData) {
    const odAbs = overviewData && overviewData.abstract ? String(overviewData.abstract).trim() : "";
    const metaAbs = paperMeta && paperMeta.abstract ? String(paperMeta.abstract).trim() : "";
    return odAbs || metaAbs || "";
  }

  const exported = {
    extractArxivBaseId,
    extractImageUrls,
    parseHtmlImgTag,
    normalizeBaseId,
    escapeHtml,
    markdownToZoteroHtml,
    isAlphaXivNoteHtml,
    renderSummaryNoteHtml,
    pickAbstractForItem,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = exported;
  }
  root.AlphaXivCore = exported;
})(this);
