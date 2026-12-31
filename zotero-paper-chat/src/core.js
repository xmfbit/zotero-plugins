(function (root) {
  "use strict";

  const PREF_PREFIX = "paperChat.";

  const PROVIDER_DEFAULTS = {
    gemini: {
      model: "gemini-4-neon",
      baseUrl: "https://generativelanguage.googleapis.com",
    },
    openai: {
      model: "gpt-6.2-astra",
      baseUrl: "https://api.openai.com/v1",
    },
    claude: {
      model: "claude-sonnet-5-6",
      baseUrl: "https://api.anthropic.com",
    },
  };

  const PROVIDER_LABELS = {
    gemini: "Google Gemini",
    openai: "OpenAI",
    claude: "Claude (Anthropic)",
  };

  const MODEL_CATALOG = {
    gemini: [
      { id: "gemini-4-carbon", label: "Gemini 4 Carbon（深度推理）" },
      { id: "gemini-4-neon", label: "Gemini 4 Neon（默认 · 旗舰均衡）" },
      { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen（快速推理）" },
      { id: "gemini-4-helium", label: "Gemini 4 Helium（高速轻量）" },
      { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash" },
      { id: "gemini-3.6-flash", label: "Gemini 3.6 Flash" },
      { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite" },
      { id: "gemini-3.1-pro-preview", label: "Gemini 3.1 Pro Preview" },
      { id: "gemini-2.5-flash-lite", label: "Gemini 2.5 Flash-Lite" },
    ],
    openai: [
      { id: "gpt-6.3-astra", label: "GPT-6.3 Astra（最新旗舰）" },
      { id: "gpt-6.2-astra", label: "GPT-6.2 Astra（默认 · 强推理）" },
      { id: "gpt-6.2-sol", label: "GPT-6.2 Sol（速度均衡）" },
      { id: "gpt-6.1-terra", label: "GPT-6.1 Terra" },
      { id: "gpt-6.1-sol", label: "GPT-6.1 Sol" },
      { id: "gpt-6-astra", label: "GPT-6 Astra" },
      { id: "gpt-6-sol", label: "GPT-6 Sol" },
      { id: "gpt-6-luna", label: "GPT-6 Luna（高速高性价比）" },
    ],
    claude: [
      { id: "claude-opus-5-6", label: "Claude Opus 5.6（旗舰推理）" },
      { id: "claude-sonnet-5-6", label: "Claude Sonnet 5.6（默认 · 均衡）" },
      { id: "claude-haiku-5-5", label: "Claude Haiku 5.5（极速轻量）" },
      { id: "claude-fable-5-2", label: "Claude Fable 5.2（长程复杂推理）" },
      { id: "claude-opus-5-5", label: "Claude Opus 5.5" },
      { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
      { id: "claude-sonnet-4-20250514", label: "Claude Sonnet 4" },
    ],
  };

  function encodeModelChoice(provider, model) {
    const prov = String(provider || "").trim().toLowerCase();
    const mod = String(model || "").trim();
    if (!prov || !mod) return "";
    return `${prov}::${mod}`;
  }

  function decodeModelChoice(value) {
    const raw = String(value || "").trim();
    const sep = raw.indexOf("::");
    if (sep <= 0) return null;
    const provider = raw.slice(0, sep).trim().toLowerCase();
    const model = raw.slice(sep + 2).trim();
    if (!provider || !model || !PROVIDER_DEFAULTS[provider]) return null;
    return { provider, model };
  }

  function buildGroupedModelOptions(customModelsByProvider = {}, configuredProviders = {}) {
    const providers = ["gemini", "openai", "claude"];
    return providers.map((provider) => {
      const presets = MODEL_CATALOG[provider] || [];
      const seen = new Set(presets.map((m) => m.id));
      const models = presets.map((m) => ({
        value: encodeModelChoice(provider, m.id),
        id: m.id,
        label: m.label,
        isCustom: false,
      }));
      const customId = String((customModelsByProvider && customModelsByProvider[provider]) || "").trim();
      if (customId && !seen.has(customId)) {
        models.unshift({
          value: encodeModelChoice(provider, customId),
          id: customId,
          label: `${customId}（自定义）`,
          isCustom: true,
        });
      }
      return {
        provider,
        groupLabel: PROVIDER_LABELS[provider] || provider,
        hasKey: Boolean(configuredProviders && configuredProviders[provider]),
        models,
      };
    });
  }

  const DEFAULT_PREFS = {
    llmProvider: "gemini",
    geminiApiKey: "",
    geminiModel: PROVIDER_DEFAULTS.gemini.model,
    geminiBaseUrl: PROVIDER_DEFAULTS.gemini.baseUrl,
    openaiApiKey: "",
    openaiModel: PROVIDER_DEFAULTS.openai.model,
    openaiBaseUrl: PROVIDER_DEFAULTS.openai.baseUrl,
    claudeApiKey: "",
    claudeModel: PROVIDER_DEFAULTS.claude.model,
    claudeBaseUrl: PROVIDER_DEFAULTS.claude.baseUrl,
    language: "zh",
    sidebarOpen: false,
    sidebarWidth: 420,
    autoScaleFont: true,
    fontZoom: "1.0",
    includeFulltext: true,
    includePageImage: false,
    enableQmd: true,
    qmdPath: "",
    qmdCollection: "papers",
    qmdMode: "search",
    qmdAutoEmbed: false,
    qmdMirrorDir: "",
    qmdTopK: 6,
  };

  function clamp(min, val, max) {
    return Math.min(max, Math.max(min, val));
  }

  /**
   * Compute rendered base font size (px) from sidebar width and user zoom.
   * When autoScale is true, font size scales smoothly with panel width.
   */
  function computeScaledFontSize(widthPx, fontZoom = 1.0, autoScale = true) {
    const w = Number.isFinite(Number(widthPx)) ? Number(widthPx) : 420;
    const zoomNum = Number.isFinite(Number(fontZoom)) ? Number(fontZoom) : 1.0;
    const safeZoom = clamp(0.75, zoomNum, 1.6);

    let base = 14;
    if (autoScale) {
      const clampedW = clamp(260, w, 1000);
      base = clamp(12, 12.5 + (clampedW - 300) * 0.012, 20);
    }

    return Math.round(clamp(10, base * safeZoom, 28) * 10) / 10;
  }

  /**
   * Clamp sidebar width to safe bounds relative to the Zotero window width.
   */
  function clampSidebarWidth(widthPx, windowWidthPx) {
    const winW = Number.isFinite(Number(windowWidthPx)) && Number(windowWidthPx) > 0
      ? Number(windowWidthPx)
      : 1200;
    const minW = 280;
    const maxW = Math.max(460, Math.floor(winW * 0.72));
    const target = Number.isFinite(Number(widthPx)) ? Number(widthPx) : 420;
    return Math.round(clamp(minW, target, maxW));
  }

  function buildSystemPrompt({
    lang = "zh",
    hasPaperText = false,
    hasPageImage = false,
    hasSelection = false,
    hasQmdContext = false,
    paperMeta = null,
  } = {}) {
    const isZh = String(lang || "zh").toLowerCase().startsWith("zh");
    const lines = [];

    if (isZh) {
      lines.push("你是一位严谨、擅长论文精读与数学推导的学术研究助手，运行在用户的 Zotero 文献阅读器侧边栏中。");
      lines.push("请基于提供的论文原文、当前页面图像或检索到的相关文献片段准确回答问题；遇到原文未提供的信息时请明确说明，不要编造公式、数值或实验结论。");
      lines.push("排版规范：");
      lines.push("1. 行内公式请使用 `$...$`，独立公式块请使用 `$$...$$`（避免不配对的符号）。");
      lines.push("2. 引用当前论文页码时请使用 `[p. N]`（例如 `[p. 3]`），方便用户在侧边栏一键跳转对应页。");
      if (hasQmdContext) {
        lines.push("3. 引用全库检索到的其他论文时，请附带 `[item:<8位ItemKey>]`（例如 `[item:ABCD1234]`），方便用户一键打开对应文献。");
      }
      lines.push("4. 回答结构清晰、重点突出，解释数学符号时说明其物理/算法含义。");
    }
    else {
      lines.push("You are a rigorous academic research assistant embedded in the user's Zotero PDF reader sidebar.");
      lines.push("Answer accurately based on the provided paper text, current page image, and retrieved library excerpts. Never fabricate formulas, numbers, or claims not present in the sources.");
      lines.push("Formatting rules:");
      lines.push("1. Use `$...$` for inline math and `$$...$$` for display math.");
      lines.push("2. Cite pages in the current paper as `[p. N]` (e.g., `[p. 3]`) so the user can click to jump directly to that page.");
      if (hasQmdContext) {
        lines.push("3. When citing another paper retrieved from the user's Zotero library, include `[item:<8-char-key>]` so the user can open it directly.");
      }
      lines.push("4. Be concise, well-structured, and explain symbol meanings clearly.");
    }

    if (paperMeta && paperMeta.title) {
      lines.push("");
      lines.push(`Current Paper: ${paperMeta.title}${paperMeta.year ? ` (${paperMeta.year})` : ""}`);
    }
    const flags = [];
    if (hasPaperText) flags.push("paper-fulltext");
    if (hasPageImage) flags.push("current-page-image");
    if (hasSelection) flags.push("selected-excerpt");
    if (hasQmdContext) flags.push("qmd-library-hits");
    if (flags.length) {
      lines.push(`Available Context: ${flags.join(", ")}`);
    }

    return lines.join("\n");
  }

  /**
   * Format paper metadata and extracted page text within maxChars budget,
   * prioritizing beginning (title/abstract/intro), a window around currentPage, and ending.
   */
  function buildPaperContextBlock(paperMeta, pages, { currentPage = 1, maxChars = 110000 } = {}) {
    const meta = paperMeta || {};
    const headerLines = [];
    if (meta.title) headerLines.push(`Title: ${meta.title}`);
    if (meta.authors) headerLines.push(`Authors: ${meta.authors}`);
    if (meta.year) headerLines.push(`Year: ${meta.year}`);
    if (meta.venue) headerLines.push(`Venue: ${meta.venue}`);
    if (meta.itemKey) headerLines.push(`Zotero Item Key: ${meta.itemKey}`);
    if (meta.abstract) headerLines.push(`Abstract: ${meta.abstract}`);

    const pageList = Array.isArray(pages) ? pages : [];
    const formattedPages = pageList.map((p, idx) => {
      const num = Number.isInteger(p?.pageNumber) ? p.pageNumber : idx + 1;
      const body = String(p?.text || "").trim();
      return {
        pageNumber: num,
        block: `[Page ${num}]\n${body}`,
      };
    });

    const header = headerLines.join("\n");
    const fullBody = formattedPages.map((p) => p.block).join("\n\n");
    const combined = header ? `${header}\n\n---\n\n${fullBody}` : fullBody;

    if (combined.length <= maxChars) {
      return combined;
    }

    const budget = Math.max(200, maxChars - header.length - 64);
    const totalPages = formattedPages.length;
    if (totalPages === 0) {
      return combined.slice(0, maxChars);
    }

    const cur = clamp(1, Number(currentPage) || 1, totalPages);
    const selectedIndices = new Set();
    const order = [];
    const pushIdx = (i) => {
      if (i >= 0 && i < totalPages && !selectedIndices.has(i)) {
        selectedIndices.add(i);
        order.push(i);
      }
    };

    // Prioritize current page +/- 2, then first pages, then last page, then expand around currentPage
    const curIdx = cur - 1;
    pushIdx(0);
    pushIdx(1);
    for (let offset = 0; offset <= totalPages; offset++) {
      pushIdx(curIdx - offset);
      pushIdx(curIdx + offset);
      if (offset === 2) {
        pushIdx(totalPages - 1);
      }
    }

    let used = 0;
    const chosen = new Set();
    for (const idx of order) {
      const len = formattedPages[idx].block.length + 2;
      if (used + len <= budget || chosen.size === 0) {
        chosen.add(idx);
        used += len;
      }
    }

    const chunks = [];
    let skipping = false;
    for (let i = 0; i < totalPages; i++) {
      if (chosen.has(i)) {
        if (skipping) {
          chunks.push("...[middle pages omitted due to context budget]...");
          skipping = false;
        }
        chunks.push(formattedPages[i].block);
      }
      else {
        skipping = true;
      }
    }
    if (skipping) {
      chunks.push("...[remaining pages omitted due to context budget]...");
    }

    const bodyStr = chunks.join("\n\n").slice(0, budget);
    return header ? `${header}\n\n---\n\n${bodyStr}` : bodyStr;
  }

  function extractItemKeyFromQmdFile(fileStr) {
    const s = String(fileStr || "").trim();
    if (!s) return "";
    const m = s.match(/([A-Z0-9]{8})\.md(?:$|[#:?])/i);
    if (m) return m[1].toUpperCase();
    const base = s.split("/").pop() || "";
    return base.replace(/\.md$/i, "");
  }

  /**
   * Parse `qmd search ... --json` or `qmd query ... --json` stdout into normalized hit objects.
   */
  function parseQmdJsonOutput(stdout) {
    const raw = String(stdout || "").trim();
    if (!raw) return [];

    let jsonText = raw;
    if (!jsonText.startsWith("[") && !jsonText.startsWith("{")) {
      const arrStart = jsonText.indexOf("[");
      if (arrStart >= 0) {
        jsonText = jsonText.slice(arrStart);
      }
    }

    let parsed;
    try {
      parsed = JSON.parse(jsonText);
    }
    catch {
      return [];
    }

    const list = Array.isArray(parsed)
      ? parsed
      : (parsed && Array.isArray(parsed.results) ? parsed.results : []);

    return list
      .filter((item) => item && typeof item === "object")
      .map((item) => {
        const file = String(item.file || item.path || "").trim();
        return {
          docid: String(item.docid || ""),
          score: typeof item.score === "number" ? item.score : Number(item.score || 0),
          file,
          itemKey: extractItemKeyFromQmdFile(file),
          line: Number.isFinite(Number(item.line)) ? Number(item.line) : 1,
          title: String(item.title || "").trim(),
          snippet: String(item.snippet || item.text || "").trim(),
        };
      });
  }

  function escapeYamlString(val) {
    return `"${String(val || "").replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, " ")}"`;
  }

  /**
   * Build the Markdown mirror document written for each Zotero item into the QMD papers collection.
   */
  function buildQmdMirrorMarkdown(itemMeta, notesTexts = [], fulltext = "") {
    const meta = itemMeta || {};
    const title = String(meta.title || meta.itemKey || "Untitled").trim();
    const itemKey = String(meta.itemKey || "").trim();
    const lines = [
      "---",
      `itemKey: ${escapeYamlString(itemKey)}`,
      `title: ${escapeYamlString(title)}`,
      `authors: ${escapeYamlString(meta.authors || "")}`,
      `year: ${escapeYamlString(meta.year || "")}`,
      `venue: ${escapeYamlString(meta.venue || "")}`,
      `zoteroUri: ${escapeYamlString(itemKey ? `zotero://select/library/items/${itemKey}` : "")}`,
      "---",
      "",
      `# ${title}`,
      "",
    ];

    if (meta.abstract) {
      lines.push("## Abstract", "", String(meta.abstract).trim(), "");
    }

    const cleanNotes = (Array.isArray(notesTexts) ? notesTexts : [])
      .map((n) => String(n || "").trim())
      .filter(Boolean);
    if (cleanNotes.length) {
      lines.push("## Notes", "");
      for (const note of cleanNotes) {
        lines.push(note, "");
      }
    }

    const cleanText = String(fulltext || "").trim();
    if (cleanText) {
      lines.push("## Full Text", "", cleanText, "");
    }

    return lines.join("\n");
  }

  function parseSemverParts(name) {
    const m = String(name || "").match(/^v?(\d+)\.(\d+)\.(\d+)/);
    if (!m) return [0, 0, 0];
    return [Number(m[1]), Number(m[2]), Number(m[3])];
  }

  function compareSemverDesc(a, b) {
    const pa = parseSemverParts(a);
    const pb = parseSemverParts(b);
    for (let i = 0; i < 3; i++) {
      if (pa[i] !== pb[i]) return pb[i] - pa[i];
    }
    return String(b).localeCompare(String(a));
  }

  function buildCandidateQmdPaths(homeDir, configuredPath = "", nvmVersions = []) {
    const candidates = [];
    const seen = new Set();
    const add = (p) => {
      const clean = String(p || "").trim();
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        candidates.push(clean);
      }
    };

    if (configuredPath) add(configuredPath);

    const sortedNvm = [...(Array.isArray(nvmVersions) ? nvmVersions : [])].sort(compareSemverDesc);
    if (homeDir) {
      for (const ver of sortedNvm) {
        add(`${homeDir}/.nvm/versions/node/${ver}/bin/qmd`);
      }
      add(`${homeDir}/.local/bin/qmd`);
      add(`${homeDir}/.npm-global/bin/qmd`);
    }

    add("/opt/homebrew/bin/qmd");
    add("/usr/local/bin/qmd");
    return candidates;
  }

  function formatQmdContextForPrompt(hits) {
    if (!Array.isArray(hits) || hits.length === 0) return "";
    const parts = ["[QMD Whole-Library Search Results]"];
    for (let i = 0; i < hits.length; i++) {
      const h = hits[i];
      const tag = h.itemKey ? `[item:${h.itemKey}]` : h.file;
      parts.push(
        `(${i + 1}) ${tag} ${h.title ? `Title: ${h.title}` : ""} (score=${Number(h.score || 0).toFixed(2)})\n${h.snippet}`
      );
    }
    return parts.join("\n\n");
  }

  const PaperChatCore = {
    PREF_PREFIX,
    PROVIDER_DEFAULTS,
    PROVIDER_LABELS,
    MODEL_CATALOG,
    DEFAULT_PREFS,
    clamp,
    computeScaledFontSize,
    clampSidebarWidth,
    encodeModelChoice,
    decodeModelChoice,
    buildGroupedModelOptions,
    buildSystemPrompt,
    buildPaperContextBlock,
    extractItemKeyFromQmdFile,
    parseQmdJsonOutput,
    buildQmdMirrorMarkdown,
    buildCandidateQmdPaths,
    formatQmdContextForPrompt,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = PaperChatCore;
  }
  if (root) {
    root.PaperChatCore = PaperChatCore;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
