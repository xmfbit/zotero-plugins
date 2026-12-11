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

  function parseHtmlImgAttributes(tagStr) {
    if (!tagStr) return null;
    const srcMatch = tagStr.match(/\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i);
    const rawSrc = srcMatch ? (srcMatch[1] ?? srcMatch[2] ?? srcMatch[3] ?? "").trim() : "";
    if (!rawSrc) return null;
    const altMatch = tagStr.match(/\balt\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i);
    const alt = altMatch ? (altMatch[1] ?? altMatch[2] ?? altMatch[3] ?? "").trim() : "";
    return { src: rawSrc, alt };
  }

  function parseHtmlImgTag(tagStr) {
    const attrs = parseHtmlImgAttributes(tagStr);
    if (!attrs || !/^https?:\/\/[^\s"'<>]+$/i.test(attrs.src)) {
      return null;
    }
    return attrs;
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
    return (
      /data-alphaxiv-id=/i.test(html) ||
      /data-summary-source=/i.test(html) ||
      /\[(?:alphaXiv AI 总结|alphaXiv AI Summary|AI 导读|AI Paper Guide)\]/i.test(html)
    );
  }

  function decodeBasicEntities(text) {
    return String(text || "")
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'")
      .replace(/\s+/g, " ")
      .trim();
  }

  function stripHtmlTags(html) {
    return decodeBasicEntities(String(html || "").replace(/<[^>]+>/g, " "));
  }

  function resolveHtmlUrl(rawSrc, baseHref, baseId) {
    const src = String(rawSrc || "").trim();
    if (!src) return "";
    if (/^data:image\//i.test(src) || /^https?:\/\//i.test(src)) {
      return src;
    }
    const defaultBase = baseId
      ? `https://arxiv.org/html/${encodeURIComponent(String(baseId))}`
      : "https://arxiv.org/html/";
    let base = defaultBase;
    if (baseHref) {
      try {
        const resolvedBase = new URL(baseHref, defaultBase).href;
        // Avoid doubling version segment if src already starts with <baseId>vN/
        const verMatch = baseId && src.match(/^([0-9]+\.[0-9]+(?:v\d+)?)\//i);
        if (!verMatch || !resolvedBase.includes(verMatch[1])) {
          base = resolvedBase;
        }
      }
      catch {}
    }
    try {
      return new URL(src, base).href;
    }
    catch {
      return "";
    }
  }

  function parseArxivHtmlFigures(htmlText, baseId) {
    if (!htmlText || typeof htmlText !== "string") return [];
    const baseMatch = htmlText.match(/<base\b[^>]*href=["']([^"']+)["'][^>]*>/i);
    const baseHref = baseMatch ? baseMatch[1] : "";

    const figures = [];
    const seenUrls = new Set();
    const figRegex = /<figure\b[^>]*>([\s\S]*?)<\/figure>/gi;
    let match;

    while ((match = figRegex.exec(htmlText)) !== null) {
      const figHtml = match[1];
      const capMatch = figHtml.match(/<figcaption\b[^>]*>([\s\S]*?)<\/figcaption>/i);
      const caption = capMatch ? stripHtmlTags(capMatch[1]) : "";

      const imgRegex = /<img\b[^>]*>/gi;
      let imgMatch;
      while ((imgMatch = imgRegex.exec(figHtml)) !== null) {
        const parsedImg = parseHtmlImgAttributes(imgMatch[0]);
        if (!parsedImg || !parsedImg.src) continue;

        const rawUrl = parsedImg.src;
        if (/^data:image\//i.test(rawUrl) && rawUrl.length < 2000) continue;

        const resolvedUrl = resolveHtmlUrl(rawUrl, baseHref, baseId);
        if (!resolvedUrl) continue;
        if (/static\.arxiv\.org/i.test(resolvedUrl)) continue;
        if (/\.svg(?:[?#]|$)/i.test(resolvedUrl) || /^data:image\/svg/i.test(resolvedUrl)) continue;
        if (seenUrls.has(resolvedUrl)) continue;

        seenUrls.add(resolvedUrl);
        figures.push({
          ref: `HTML_FIG_${figures.length + 1}`,
          url: resolvedUrl,
          alt: parsedImg.alt || "",
          caption,
        });
      }
    }
    return figures;
  }

  function normalizeBbox(bbox, pad = 0.015) {
    if (!bbox) return null;
    let x1;
    let y1;
    let x2;
    let y2;

    if (Array.isArray(bbox) && bbox.length === 4) {
      const nums = bbox.map(Number);
      if (nums.some((n) => !Number.isFinite(n))) return null;
      const maxVal = Math.max(...nums);
      const scale = maxVal > 1.5 && maxVal <= 1000 ? 1000 : 1;
      [x1, y1, x2, y2] = nums.map((n) => n / scale);
    }
    else if (typeof bbox === "object") {
      if (bbox.x1 != null && bbox.y1 != null && bbox.x2 != null && bbox.y2 != null) {
        x1 = Number(bbox.x1);
        y1 = Number(bbox.y1);
        x2 = Number(bbox.x2);
        y2 = Number(bbox.y2);
      }
      else if (bbox.x != null && bbox.y != null && (bbox.w != null || bbox.width != null)) {
        x1 = Number(bbox.x);
        y1 = Number(bbox.y);
        x2 = x1 + Number(bbox.w != null ? bbox.w : bbox.width);
        y2 = y1 + Number(bbox.h != null ? bbox.h : bbox.height);
      }
      else {
        return null;
      }
      const maxVal = Math.max(x1, y1, x2, y2);
      if (![x1, y1, x2, y2].every(Number.isFinite)) return null;
      if (maxVal > 1.5 && maxVal <= 1000) {
        x1 /= 1000;
        y1 /= 1000;
        x2 /= 1000;
        y2 /= 1000;
      }
    }
    else {
      return null;
    }

    if (x2 < x1) [x1, x2] = [x2, x1];
    if (y2 < y1) [y1, y2] = [y2, y1];

    const p = Number.isFinite(pad) ? Math.max(0, pad) : 0;
    x1 = Math.max(0, Math.min(1, x1 - p));
    y1 = Math.max(0, Math.min(1, y1 - p));
    x2 = Math.max(0, Math.min(1, x2 + p));
    y2 = Math.max(0, Math.min(1, y2 + p));

    if (x2 - x1 < 0.02 || y2 - y1 < 0.02) return null;
    return { x1, y1, x2, y2 };
  }

  function parseLlmJsonOutput(rawText) {
    if (!rawText || typeof rawText !== "string") {
      throw new Error("LLM returned empty response");
    }
    let cleaned = rawText.trim();
    const fenceMatch = cleaned.match(/^```(?:json)?\s*\n([\s\S]*?)\n```\s*$/i);
    if (fenceMatch) {
      cleaned = fenceMatch[1].trim();
    }

    let parsed = null;
    try {
      parsed = JSON.parse(cleaned);
    }
    catch {
      const start = cleaned.indexOf("{");
      const end = cleaned.lastIndexOf("}");
      if (start >= 0 && end > start) {
        parsed = JSON.parse(cleaned.slice(start, end + 1));
      }
      else {
        throw new Error("Failed to parse JSON from LLM response");
      }
    }

    if (!parsed || typeof parsed !== "object") {
      throw new Error("LLM JSON output is not an object");
    }

    const sum = parsed.summary && typeof parsed.summary === "object" ? parsed.summary : {};
    const normArr = (v) => (Array.isArray(v) ? v.map((x) => String(x || "").trim()).filter(Boolean) : []);

    const result = {
      title: typeof parsed.title === "string" ? parsed.title.trim() : "",
      abstract: typeof parsed.abstract === "string" ? parsed.abstract.trim() : "",
      summary: {
        summary: typeof sum.summary === "string" ? sum.summary.trim() : "",
        originalProblem: normArr(sum.originalProblem),
        solution: normArr(sum.solution),
        results: normArr(sum.results),
        keyInsights: normArr(sum.keyInsights),
      },
      overview: typeof parsed.overview === "string" ? parsed.overview.trim() : "",
      selectedFigures: Array.isArray(parsed.selectedFigures)
        ? parsed.selectedFigures
            .filter((f) => f && typeof f === "object" && f.id)
            .map((f) => ({
              id: String(f.id).trim(),
              kind: f.kind === "html_ref" ? "html_ref" : "pdf_crop",
              sourceRef: f.sourceRef ? String(f.sourceRef).trim() : null,
              page: Number.isInteger(Number(f.page)) && Number(f.page) > 0 ? Number(f.page) : null,
              bbox: normalizeBbox(f.bbox, 0),
              caption: typeof f.caption === "string" ? f.caption.trim() : "",
            }))
        : [],
      citations: Array.isArray(parsed.citations)
        ? parsed.citations
            .filter((c) => c && typeof c === "object" && (c.title || c.fullCitation))
            .map((c) => ({
              title: typeof c.title === "string" ? c.title.trim() : "",
              fullCitation: typeof c.fullCitation === "string" ? c.fullCitation.trim() : "",
              justification: typeof c.justification === "string" ? c.justification.trim() : "",
            }))
        : [],
    };

    if (!result.summary.summary && !result.overview) {
      throw new Error("LLM JSON missing both summary and overview");
    }
    return result;
  }

  function toGeminiSchema(node) {
    if (!node || typeof node !== "object") return node;
    if (Array.isArray(node)) return node.map(toGeminiSchema);
    const out = {};
    for (const [k, v] of Object.entries(node)) {
      if (k === "additionalProperties") continue;
      if (k === "type" && Array.isArray(v)) {
        const nonNull = v.filter((t) => t !== "null");
        out.type = nonNull[0] || "string";
        if (v.includes("null")) {
          out.nullable = true;
        }
        continue;
      }
      if (k === "properties" && v && typeof v === "object") {
        const props = {};
        for (const [pk, pv] of Object.entries(v)) {
          props[pk] = toGeminiSchema(pv);
        }
        out.properties = props;
        continue;
      }
      if (k === "items") {
        out.items = toGeminiSchema(v);
        continue;
      }
      out[k] = v;
    }
    return out;
  }

  function buildLlmPromptAndSchema({ lang = "zh", figureCatalog = [], paperTitle = "", baseId = "" } = {}) {
    const isZh = lang === "zh";
    const systemPrompt = isZh
      ? [
          "你是一位资深机器学习与系统研究工程师，正在为研究者撰写一份高质量、alphaXiv 风格的深度论文导读。",
          "请严格基于随附论文 PDF 的真实内容作答，只输出符合给定 JSON Schema 的 JSON，不要输出任何额外解释或 Markdown 代码块包裹。",
          "要求：技术精准、保留关键数学公式与架构/实验细节、引用具体数字（如超参、消融对比、延迟/吞吐提升），避免空洞套话。",
        ].join("\n")
      : [
          "You are a senior AI/systems research engineer writing an alphaXiv-style structured paper guide.",
          "Base every claim strictly on the attached PDF. Output ONLY valid JSON matching the requested schema.",
          "Be technically precise: preserve exact mathematical notation, equations, hyperparameters, ablation numbers, and architectural details.",
        ].join("\n");

    const catalogLines =
      Array.isArray(figureCatalog) && figureCatalog.length > 0
        ? [
            isZh
              ? "以下是 arXiv HTML5 页面已提取的高清原图目录（优先使用 html_ref 引用这些原图；若关键矢量图/框图不在目录中，再用 pdf_crop 裁剪）："
              : "Available raster figures extracted from the arXiv HTML5 page (prefer kind=\"html_ref\" matching sourceRef when a figure matches; use kind=\"pdf_crop\" for figures missing from HTML5 or non-arXiv PDFs):",
            ...figureCatalog.slice(0, 24).map(
              (f) => `- ${f.ref}: alt="${f.alt || ""}" caption="${(f.caption || "").slice(0, 240)}"`
            ),
          ].join("\n")
        : isZh
          ? "当前没有预设 HTML5 图片目录，请全部使用 kind=\"pdf_crop\" 并精确标注页码与归一化坐标。"
          : "No HTML5 figure catalog is available. Use kind=\"pdf_crop\" with exact 1-based page numbers and normalized coordinates.";

    const userPrompt = [
      paperTitle ? `Paper title hint: ${paperTitle}` : "",
      baseId ? `arXiv ID: ${baseId}` : "",
      "",
      isZh
        ? [
            "请精读整篇论文 PDF，生成结构化导读 JSON：",
            "1. `title`: 论文原标题（英文原文）。",
            "2. `abstract`: 忠实提取或简要保留论文原始 Abstract（英文原文）。",
            "3. `summary`: 全部用简体中文撰写（专有名词可保留英文），包含：",
            "   - `summary`: 2-4 句核心导语，概括痛点、核心机制与关键量化收益。",
            "   - `originalProblem`: 3-5 条痛点/局限（每条一句话，突出核心瓶颈）。",
            "   - `solution`: 3-6 条核心方法创新（具体说明模块设计、算法流程与公式意义）。",
            "   - `results`: 3-5 条核心实验与消融结果（尽量带具体数据集、基线对比和提升幅度）。",
            "   - `keyInsights`: 2-4 条方法论洞察或适用边界。",
            "4. `overview`: 详尽的 Markdown 深度导读（简体中文为主，重要术语/符号保留英文），使用 `##` / `###` 小节组织，涵盖：背景与动机、整体架构、关键算法/公式推导、复杂度/系统分析、实验与消融对比（可用 Markdown 表格汇总关键指标）。",
            "   - 行内公式用 `$...$`，独立公式块前后空行并单独成行使用 `$$\\n...\\n$$`。",
            "   - 在最合适的位置单独成行插入图表占位符 `{{FIG_1}}`、`{{FIG_2}}`……（对应 `selectedFigures` 中的 `id`）。",
            "5. `selectedFigures`: 精选 2-6 张最有信息量的核心结构图/实验曲线/系统框图：",
            "   - `id`: 依次命名为 `FIG_1`, `FIG_2`, ...（务必在 `overview` 中使用对应的 `{{FIG_k}}`）。",
            "   - `kind`: 若命中上方目录则填 `\"html_ref\"` 并设置 `sourceRef`（如 `\"HTML_FIG_1\"`），`page`/`bbox` 置 `null`；否则填 `\"pdf_crop\"`，设置 1-based `page` 整数，以及严格归一化到 `[0.0, 1.0]` 的紧致边界框 `bbox: { x1, y1, x2, y2 }`（`x1` 左、`y1` 上、`x2` 右、`y2` 下，包含图本体与紧贴图注，勿包含大段正文）。",
            "   - `caption`: 简明中文图注说明（可附原图编号，如 `图 1：...`）。",
            "6. `citations`: 3-6 条论文关键前置/对比工作，含 `title`, `fullCitation`, `justification`（中文说明为何重要）。",
          ].join("\n")
        : [
            "Read the attached PDF carefully and produce a structured JSON paper guide in English:",
            "1. `title`: Exact paper title.",
            "2. `abstract`: Original paper abstract.",
            "3. `summary`: `summary` (2-4 sentences), `originalProblem` (3-5 bullets), `solution` (3-6 bullets), `results` (3-5 concrete bullets with numbers), `keyInsights` (2-4 bullets).",
            "4. `overview`: Deep technical Markdown walkthrough with `##`/`###` sections, Markdown comparison tables, `$...$` inline math, and standalone `$$\\n...\\n$$` display math blocks. Insert `{{FIG_1}}`, `{{FIG_2}}`, ... on their own lines where each figure belongs.",
            "5. `selectedFigures`: Select 2-6 high-value figures (`id`: `FIG_1`, `FIG_2`, ...). Use `kind: \"html_ref\"` with `sourceRef` when matching the HTML5 catalog, or `kind: \"pdf_crop\"` with 1-based `page` and tight normalized `[0.0, 1.0]` `bbox: { x1, y1, x2, y2 }` (`x1 < x2`, `y1 < y2`).",
            "6. `citations`: 3-6 key related/baseline references with `title`, `fullCitation`, `justification`.",
          ].join("\n"),
      "",
      catalogLines,
    ]
      .filter((s) => s !== undefined)
      .join("\n");

    const openAiSchema = {
      type: "object",
      additionalProperties: false,
      required: ["title", "abstract", "summary", "overview", "selectedFigures", "citations"],
      properties: {
        title: { type: "string" },
        abstract: { type: "string" },
        summary: {
          type: "object",
          additionalProperties: false,
          required: ["summary", "originalProblem", "solution", "results", "keyInsights"],
          properties: {
            summary: { type: "string" },
            originalProblem: { type: "array", items: { type: "string" } },
            solution: { type: "array", items: { type: "string" } },
            results: { type: "array", items: { type: "string" } },
            keyInsights: { type: "array", items: { type: "string" } },
          },
        },
        overview: { type: "string" },
        selectedFigures: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["id", "kind", "sourceRef", "page", "bbox", "caption"],
            properties: {
              id: { type: "string" },
              kind: { type: "string", enum: ["html_ref", "pdf_crop"] },
              sourceRef: { type: ["string", "null"] },
              page: { type: ["integer", "null"] },
              bbox: {
                type: ["object", "null"],
                additionalProperties: false,
                required: ["x1", "y1", "x2", "y2"],
                properties: {
                  x1: { type: "number" },
                  y1: { type: "number" },
                  x2: { type: "number" },
                  y2: { type: "number" },
                },
              },
              caption: { type: "string" },
            },
          },
        },
        citations: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["title", "fullCitation", "justification"],
            properties: {
              title: { type: "string" },
              fullCitation: { type: "string" },
              justification: { type: "string" },
            },
          },
        },
      },
    };

    const geminiSchema = toGeminiSchema(openAiSchema);
    return { systemPrompt, userPrompt, openAiSchema, geminiSchema };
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

  function injectSelectedFigures(html, selectedFigures, figureAttachmentMap) {
    const figs = Array.isArray(selectedFigures) ? selectedFigures : [];
    const attMap = figureAttachmentMap instanceof Map ? figureAttachmentMap : new Map();
    if (!figs.length && attMap.size === 0) return html;

    const byId = new Map();
    for (const f of figs) {
      if (!f || !f.id) continue;
      const key = String(f.id).trim().toUpperCase();
      const att = attMap.get(key) || attMap.get(f.id) || {};
      byId.set(key, {
        id: f.id,
        caption: f.caption || att.caption || "",
        attachmentKey: att.attachmentKey || "",
      });
    }
    for (const [k, att] of attMap.entries()) {
      const upper = String(k).trim().toUpperCase();
      if (!byId.has(upper)) {
        byId.set(upper, {
          id: k,
          caption: (att && att.caption) || "",
          attachmentKey: (att && att.attachmentKey) || "",
        });
      }
    }

    const placed = new Set();
    const renderBlock = (id, info) => {
      if (!info) return `<p><em>[${escapeHtml(id)}]</em></p>`;
      if (info.attachmentKey) {
        const cap = info.caption ? `\n<p><em>${escapeHtml(info.caption)}</em></p>` : "";
        return `<p><img data-attachment-key="${escapeHtml(info.attachmentKey)}" alt="${escapeHtml(info.caption || id)}" /></p>${cap}`;
      }
      return `<p><em>[${escapeHtml(info.caption || id)}]</em></p>`;
    };

    let out = String(html || "").replace(/<p>\s*\{\{(FIG_\d+)\}\}\s*<\/p>/gi, (_m, figId) => {
      const upper = figId.toUpperCase();
      placed.add(upper);
      return renderBlock(figId, byId.get(upper));
    });

    out = out.replace(/\{\{(FIG_\d+)\}\}/gi, (_m, figId) => {
      const upper = figId.toUpperCase();
      placed.add(upper);
      const info = byId.get(upper);
      if (info && info.attachmentKey) {
        return `<img data-attachment-key="${escapeHtml(info.attachmentKey)}" alt="${escapeHtml(info.caption || figId)}" />`;
      }
      return `<em>[${escapeHtml((info && info.caption) || figId)}]</em>`;
    });

    const unplacedBlocks = [];
    for (const [upper, info] of byId.entries()) {
      if (!placed.has(upper) && info.attachmentKey) {
        unplacedBlocks.push(renderBlock(info.id, info));
      }
    }
    if (unplacedBlocks.length > 0) {
      out += "\n" + unplacedBlocks.join("\n");
    }
    return out;
  }

  function renderSummaryNoteHtml({
    baseId,
    itemKey,
    paperMeta,
    overviewData,
    rawMarkdown,
    lang,
    options,
    imageMap,
    source = "alphaxiv",
    provider = "",
    modelName = "",
    selectedFigures = null,
    figureAttachmentMap = null,
  }) {
    const opts = Object.assign({ includeFullOverview: true, includeCitations: true }, options || {});
    const isZh = lang === "zh";
    const meta = paperMeta || {};
    const od = overviewData || {};
    const sum = od.summary || {};
    const titles = od.summarySectionTitles || {};
    const isLlm = source === "llm";

    const paperTitle = od.title || meta.title || (baseId ? `arXiv:${baseId}` : isZh ? "论文导读" : "Paper Guide");
    const prefix = isLlm
      ? isZh
        ? "[AI 导读]"
        : "[AI Paper Guide]"
      : isZh
        ? "[alphaXiv AI 总结]"
        : "[alphaXiv AI Summary]";

    const parts = [];
    parts.push(`<h1>${escapeHtml(prefix)} ${escapeHtml(paperTitle)}</h1>`);

    const metaBits = [];
    if (baseId) {
      metaBits.push(
        `<strong>arXiv:</strong> <code>${escapeHtml(baseId)}</code>` +
          (meta.versionLabel ? ` (${escapeHtml(meta.versionLabel)})` : "")
      );
    }
    metaBits.push(`<strong>${isZh ? "语言" : "Lang"}:</strong> ${escapeHtml(lang || "en")}`);

    if (isLlm) {
      const modelLabel = [provider, modelName].filter(Boolean).join(" / ") || "LLM";
      metaBits.push(`<strong>${isZh ? "生成方式" : "Generated by"}:</strong> ${escapeHtml(modelLabel)}`);
      if (baseId) {
        metaBits.push(`<a href="${escapeHtml(`https://arxiv.org/abs/${baseId}`)}">arXiv</a>`);
      }
    }
    else {
      if (typeof meta.citationsCount === "number" && meta.citationsCount > 0) {
        metaBits.push(`<strong>${isZh ? "引用数" : "Citations"}:</strong> ${meta.citationsCount}`);
      }
      if (baseId) {
        metaBits.push(`<a href="${escapeHtml(`https://www.alphaxiv.org/abs/${baseId}`)}">alphaXiv 论文页</a>`);
        metaBits.push(`<a href="${escapeHtml(`https://www.alphaxiv.org/overview/${baseId}`)}">alphaXiv AI Overview</a>`);
      }
    }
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
        let ovHtml = markdownToZoteroHtml(od.overview, imageMap);
        ovHtml = injectSelectedFigures(
          ovHtml,
          selectedFigures || od.selectedFigures || [],
          figureAttachmentMap
        );
        parts.push(ovHtml);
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

    const versionAttr = escapeHtml(meta.versionId || meta.versionLabel || modelName || "");
    const extraAttrs = [
      `data-schema-version="9"`,
      `data-alphaxiv-id="${escapeHtml(baseId || "")}"`,
      `data-summary-source="${escapeHtml(source)}"`,
      itemKey ? `data-summary-item="${escapeHtml(itemKey)}"` : "",
      modelName ? `data-llm-model="${escapeHtml(modelName)}"` : "",
      `data-alphaxiv-lang="${escapeHtml(lang || "en")}"`,
      `data-alphaxiv-version="${versionAttr}"`,
    ]
      .filter(Boolean)
      .join(" ");
    return `<div ${extraAttrs}>\n${parts.join("\n")}\n</div>`;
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
    parseArxivHtmlFigures,
    normalizeBbox,
    parseLlmJsonOutput,
    buildLlmPromptAndSchema,
    injectSelectedFigures,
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
