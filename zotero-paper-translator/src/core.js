(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.PaperTranslatorCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const PREF_PREFIX = "paperTranslator.";
  const ALPHAXIV_PREF_PREFIX = "alphaxivSummary.";

  const OPENAI_MODELS = Object.freeze([
    "gpt-6-luna",
    "gpt-6-sol",
    "gpt-6-astra",
    "gpt-6.1-sol",
    "gpt-6.1-terra",
    "gpt-6.2-sol",
    "gpt-6.2-astra",
    "gpt-6.3-astra",
  ]);

  const GEMINI_MODELS = Object.freeze([
    "gemini-4-neon",
    "gemini-4-carbon",
    "gemini-4-helium",
    "gemini-4-hydrogen",
    "gemini-4-argon",
  ]);

  const DEFAULT_PREFS = Object.freeze({
    provider: "openai",
    geminiApiKey: "",
    geminiModel: "gemini-4-neon",
    geminiBaseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    openaiApiKey: "",
    openaiModel: "gpt-6-luna",
    openaiBaseUrl: "https://api.openai.com/v1",
    outputMode: "mono",
    sourceLang: "en",
    targetLang: "zh",
    babeldocPath: "",
    qps: 4,
    skipExisting: true,
    skipAlgorithms: true,
    skipReferences: true,
    extraArgs: "",
  });

  function normalizeOpenAICompatBaseUrl(provider, rawUrl) {
    const prov = String(provider || "gemini").trim().toLowerCase();
    const cleaned = String(rawUrl || "").trim().replace(/\/+$/, "");

    if (prov === "gemini") {
      if (!cleaned) {
        return DEFAULT_PREFS.geminiBaseUrl;
      }
      if (/^https:\/\/generativelanguage\.googleapis\.com$/i.test(cleaned)) {
        return "https://generativelanguage.googleapis.com/v1beta/openai";
      }
      if (/^https:\/\/generativelanguage\.googleapis\.com\/v1beta$/i.test(cleaned)) {
        return "https://generativelanguage.googleapis.com/v1beta/openai";
      }
      return cleaned;
    }

    if (!cleaned) {
      return DEFAULT_PREFS.openaiBaseUrl;
    }
    return cleaned;
  }

  function resolveProviderConfig(prefs, fallbackAlphaXivPrefs) {
    const p = prefs || {};
    const fb = fallbackAlphaXivPrefs || {};
    const rawProvider = String(p.provider || DEFAULT_PREFS.provider).trim().toLowerCase();
    const provider = rawProvider === "openai" ? "openai" : "gemini";

    const ownKey = String(p[`${provider}ApiKey`] || "").trim();
    const fbKey = String(fb[`${provider}ApiKey`] || "").trim();
    const apiKey = ownKey || fbKey;
    const keySource = ownKey ? "plugin" : fbKey ? "alphaxivSummary" : "none";

    const model = String(p[`${provider}Model`] || DEFAULT_PREFS[`${provider}Model`]).trim();
    const rawBaseUrl = String(
      p[`${provider}BaseUrl`] || fb[`${provider}BaseUrl`] || DEFAULT_PREFS[`${provider}BaseUrl`]
    ).trim();
    const baseUrl = normalizeOpenAICompatBaseUrl(provider, rawBaseUrl);

    return {
      provider,
      apiKey,
      model,
      baseUrl,
      keySource,
    };
  }

  function parseExtraArgs(str) {
    const input = String(str || "").trim();
    if (!input) return [];
    const tokens = [];
    let current = "";
    let inSingle = false;
    let inDouble = false;
    let hasToken = false;

    for (let i = 0; i < input.length; i++) {
      const ch = input[i];
      if (inSingle) {
        if (ch === "'") {
          inSingle = false;
        }
        else {
          current += ch;
        }
        hasToken = true;
        continue;
      }
      if (inDouble) {
        if (ch === "\\") {
          const next = input[i + 1];
          if (next === "\"" || next === "\\") {
            current += next;
            i++;
          }
          else {
            current += ch;
          }
        }
        else if (ch === "\"") {
          inDouble = false;
        }
        else {
          current += ch;
        }
        hasToken = true;
        continue;
      }

      if (/\s/.test(ch)) {
        if (hasToken) {
          tokens.push(current);
          current = "";
          hasToken = false;
        }
      }
      else if (ch === "'") {
        inSingle = true;
        hasToken = true;
      }
      else if (ch === "\"") {
        inDouble = true;
        hasToken = true;
      }
      else if (ch === "\\") {
        const next = input[i + 1];
        if (next !== undefined) {
          current += next;
          i++;
        }
        hasToken = true;
      }
      else {
        current += ch;
        hasToken = true;
      }
    }

    if (hasToken) {
      tokens.push(current);
    }
    return tokens;
  }

  function normalizeOutputMode(outputMode) {
    const m = String(outputMode || "mono").trim().toLowerCase();
    if (m === "dual" || m === "both" || m === "mono") return m;
    return "mono";
  }

  function buildBabeldocArgs({
    inputPath,
    outputDir,
    providerConfig,
    outputMode = "mono",
    sourceLang = "en",
    targetLang = "zh",
    qps = 4,
    extraArgs = "",
  }) {
    if (!inputPath) throw new Error("inputPath is required");
    if (!outputDir) throw new Error("outputDir is required");
    if (!providerConfig || !providerConfig.apiKey) {
      throw new Error("providerConfig.apiKey is required");
    }

    const mode = normalizeOutputMode(outputMode);
    const args = [
      "--files",
      String(inputPath),
      "--output",
      String(outputDir),
      "--lang-in",
      String(sourceLang || "en").trim() || "en",
      "--lang-out",
      String(targetLang || "zh").trim() || "zh",
      "--watermark-output-mode",
      "no_watermark",
    ];

    if (mode === "mono") {
      args.push("--no-dual");
    }
    else if (mode === "dual") {
      args.push("--no-mono");
    }

    const qpsNum = Number(qps);
    if (Number.isFinite(qpsNum) && qpsNum > 0) {
      args.push("--qps", String(Math.max(1, Math.round(qpsNum))));
    }

    args.push(
      "--openai",
      "--openai-model",
      String(providerConfig.model || "").trim(),
      "--openai-base-url",
      String(providerConfig.baseUrl || "").trim(),
      "--openai-api-key",
      String(providerConfig.apiKey).trim()
    );

    const extra = parseExtraArgs(extraArgs);
    if (extra.length > 0) {
      args.push(...extra);
    }

    return args;
  }

  function redactCommandForLog(command, args) {
    const secretFlags = new Set([
      "--openai-api-key",
      "-k",
      "--openai-term-extraction-api-key",
    ]);
    const list = Array.isArray(args) ? args : [];
    const safeArgs = [];
    for (let i = 0; i < list.length; i++) {
      const token = String(list[i]);
      if (secretFlags.has(token)) {
        safeArgs.push(token);
        if (i + 1 < list.length) {
          safeArgs.push("***");
          i++;
        }
      }
      else if (/^(--openai-api-key|-k|--openai-term-extraction-api-key)=/.test(token)) {
        const eqIdx = token.indexOf("=");
        safeArgs.push(token.slice(0, eqIdx + 1) + "***");
      }
      else {
        safeArgs.push(token);
      }
    }
    return [String(command || "babeldoc"), ...safeArgs].join(" ");
  }

  function isTranslatedPdfName(name) {
    const s = String(name || "").trim();
    if (!s) return false;
    return (
      /\[ZH(?:-EN)?\]\.pdf$/i.test(s) ||
      /\[ZH(?:-EN)?\]$/i.test(s) ||
      /\.no_watermark\.[a-z_-]+\.(mono|dual)\.pdf$/i.test(s) ||
      /\.(zh|zh-cn|zh-tw)\.(mono|dual)\.pdf$/i.test(s)
    );
  }

  function buildOutputAttachmentTitle(sourceTitleOrFileName, variant = "mono") {
    let base = String(sourceTitleOrFileName || "paper").trim();
    base = base.replace(/\.pdf$/i, "");
    base = base.replace(/\s*\[ZH(?:-EN)?\]$/i, "").trim();
    if (!base) base = "paper";
    const suffix = variant === "dual" ? "[ZH-EN]" : "[ZH]";
    return `${base} ${suffix}.pdf`;
  }

  function sanitizeFileName(name) {
    return String(name || "translated.pdf")
      .replace(/[\\/:*?"<>|]/g, "_")
      .replace(/\s+/g, " ")
      .trim();
  }

  function selectOutputPdfFiles(filePaths, outputMode = "mono") {
    const mode = normalizeOutputMode(outputMode);
    const pdfs = (Array.isArray(filePaths) ? filePaths : [])
      .map((p) => String(p || "").trim())
      .filter((p) => /\.pdf$/i.test(p));

    const pickPreferred = (candidates) => {
      if (!candidates.length) return null;
      const noWm = candidates.find((p) => /\.no_watermark\./i.test(p));
      return noWm || candidates[0];
    };

    const monoCandidates = pdfs.filter((p) => /\.mono\.pdf$/i.test(p));
    const dualCandidates = pdfs.filter((p) => /\.dual\.pdf$/i.test(p));

    let monoPath = pickPreferred(monoCandidates);
    let dualPath = pickPreferred(dualCandidates);

    if (mode === "mono" && !monoPath && pdfs.length === 1 && !/\.dual\.pdf$/i.test(pdfs[0])) {
      monoPath = pdfs[0];
    }
    if (mode === "dual" && !dualPath && pdfs.length === 1 && !/\.mono\.pdf$/i.test(pdfs[0])) {
      dualPath = pdfs[0];
    }

    const selected = [];
    if ((mode === "mono" || mode === "both") && monoPath) {
      selected.push({ variant: "mono", path: monoPath });
    }
    if ((mode === "dual" || mode === "both") && dualPath) {
      selected.push({ variant: "dual", path: dualPath });
    }
    return selected;
  }

  function parseBabeldocProgressLine(line) {
    const text = String(line || "").trim();
    if (!text) return null;

    let percent = null;
    const pctMatch = text.match(/(\d{1,3}(?:\.\d+)?)\s*%/);
    if (pctMatch) {
      const val = Number(pctMatch[1]);
      if (Number.isFinite(val)) {
        percent = Math.max(0, Math.min(100, Math.round(val)));
      }
    }

    const stagePatterns = [
      [/parse|layout|doclayout|extract/i, "解析版面与公式"],
      [/term|glossary/i, "提取专业术语"],
      [/translat/i, "调用大模型翻译"],
      [/typeset|paragraph|render/i, "重排版面与字体"],
      [/save|merge|finish|complete/i, "生成输出 PDF"],
    ];

    let stage = null;
    for (const [re, label] of stagePatterns) {
      if (re.test(text)) {
        stage = label;
        break;
      }
    }

    if (percent === null && !stage) return null;
    return { percent, stage, line: text };
  }

  function getCandidateBabeldocPaths(homeDir, configuredPath) {
    const home = String(homeDir || "").trim().replace(/\/+$/, "");
    const configured = String(configuredPath || "").trim();
    const candidates = [];
    if (configured) candidates.push(configured);
    if (home) {
      candidates.push(`${home}/.local/bin/babeldoc`);
      candidates.push(`${home}/.local/share/uv/tools/babeldoc/bin/babeldoc`);
    }
    candidates.push("/opt/homebrew/bin/babeldoc");
    candidates.push("/usr/local/bin/babeldoc");

    const seen = new Set();
    const unique = [];
    for (const p of candidates) {
      if (p && !seen.has(p)) {
        seen.add(p);
        unique.push(p);
      }
    }
    return unique;
  }

  function parsePythonFromShebang(scriptText) {
    const firstLine = String(scriptText || "").split(/\r?\n/, 1)[0].trim();
    if (!firstLine.startsWith("#!")) return null;
    const body = firstLine.slice(2).trim();
    if (!body) return null;
    if (body.startsWith("/usr/bin/env ")) {
      const rest = body.slice("/usr/bin/env ".length).trim().split(/\s+/);
      const bin = rest.find((t) => t && !t.startsWith("-"));
      return bin || null;
    }
    return body.split(/\s+/)[0] || null;
  }

  function extractWrapperErrorSummary(tailLines) {
    const lines = Array.isArray(tailLines) ? tailLines : [];
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = String(lines[i] || "").trim();
      if (line.startsWith("PREFLIGHT_ERROR:")) {
        return line.slice("PREFLIGHT_ERROR:".length).trim();
      }
      if (line.startsWith("TRANSLATION_VERIFICATION_FAILED:")) {
        return line.slice("TRANSLATION_VERIFICATION_FAILED:".length).trim();
      }
    }
    return null;
  }

  return {
    PREF_PREFIX,
    ALPHAXIV_PREF_PREFIX,
    OPENAI_MODELS,
    GEMINI_MODELS,
    DEFAULT_PREFS,
    normalizeOpenAICompatBaseUrl,
    resolveProviderConfig,
    parseExtraArgs,
    normalizeOutputMode,
    buildBabeldocArgs,
    redactCommandForLog,
    isTranslatedPdfName,
    buildOutputAttachmentTitle,
    sanitizeFileName,
    selectOutputPdfFiles,
    parseBabeldocProgressLine,
    getCandidateBabeldocPaths,
    parsePythonFromShebang,
    extractWrapperErrorSummary,
  };
});
