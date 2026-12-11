/* global Zotero, AlphaXivCore, btoa */

(function (root) {
  "use strict";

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
      model: "claude-sonnet-4-20250514",
      baseUrl: "https://api.anthropic.com",
    },
  };

  function getCore() {
    if (typeof AlphaXivCore !== "undefined") return AlphaXivCore;
    if (root && root.AlphaXivCore) return root.AlphaXivCore;
    if (typeof require === "function") return require("./core.js");
    throw new Error("AlphaXivCore is not loaded");
  }

  function bytesToBase64(bytes) {
    if (!bytes || !bytes.length) return "";
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const chunkSize = 0x8000;
    const chunks = [];
    for (let i = 0; i < u8.length; i += chunkSize) {
      chunks.push(String.fromCharCode.apply(null, u8.subarray(i, i + chunkSize)));
    }
    const binary = chunks.join("");
    if (typeof btoa === "function") {
      return btoa(binary);
    }
    if (typeof Buffer !== "undefined") {
      return Buffer.from(u8).toString("base64");
    }
    throw new Error("No base64 encoder available");
  }

  function normalizeBaseUrl(url, fallback) {
    const raw = String(url || fallback || "").trim();
    return raw.replace(/\/+$/, "");
  }

  async function defaultHttpPost(url, headers, bodyObj, timeoutMs = 300000) {
    const payload = JSON.stringify(bodyObj);
    try {
      const req = await Zotero.HTTP.request("POST", url, {
        timeout: timeoutMs,
        headers,
        body: payload,
      });
      return { status: req.status, text: req.responseText || "" };
    }
    catch (e) {
      if (e && typeof e.status === "number") {
        return {
          status: e.status,
          text: (e.xmlhttp && e.xmlhttp.responseText) || "",
        };
      }
      throw e;
    }
  }

  function extractGeminiText(respJson) {
    const candidates = respJson && Array.isArray(respJson.candidates) ? respJson.candidates : [];
    const first = candidates[0];
    const parts = first && first.content && Array.isArray(first.content.parts) ? first.content.parts : [];
    const texts = [];
    for (const p of parts) {
      if (!p || p.thought === true) continue;
      if (typeof p.text === "string" && p.text) {
        texts.push(p.text);
      }
    }
    return texts.join("\n").trim();
  }

  function extractOpenAiText(respJson) {
    if (respJson && typeof respJson.output_text === "string" && respJson.output_text.trim()) {
      return respJson.output_text.trim();
    }
    const out = respJson && Array.isArray(respJson.output) ? respJson.output : [];
    const texts = [];
    for (const item of out) {
      if (!item || !Array.isArray(item.content)) continue;
      for (const c of item.content) {
        if (c && typeof c.text === "string" && c.text) {
          texts.push(c.text);
        }
      }
    }
    return texts.join("\n").trim();
  }

  function extractClaudeText(respJson) {
    const content = respJson && Array.isArray(respJson.content) ? respJson.content : [];
    const texts = [];
    for (const block of content) {
      if (block && block.type === "text" && typeof block.text === "string") {
        texts.push(block.text);
      }
    }
    return texts.join("\n").trim();
  }

  async function generatePaperGuide({
    provider = "gemini",
    apiKey,
    model,
    baseUrl,
    pdfBytes,
    filename = "paper.pdf",
    lang = "zh",
    figureCatalog = [],
    paperTitle = "",
    baseId = "",
    httpPostFn,
  }) {
    const core = getCore();
    const prov = String(provider || "gemini").toLowerCase();
    const defaults = PROVIDER_DEFAULTS[prov];
    if (!defaults) {
      throw new Error(`Unsupported LLM provider: ${provider}`);
    }
    const key = String(apiKey || "").trim();
    if (!key) {
      throw new Error(`Missing API key for provider "${prov}"`);
    }
    if (!pdfBytes || !pdfBytes.length) {
      throw new Error("PDF bytes are empty");
    }

    const activeModel = String(model || defaults.model).trim();
    const activeBase = normalizeBaseUrl(baseUrl, defaults.baseUrl);
    const pdfBase64 = bytesToBase64(pdfBytes);
    const { systemPrompt, userPrompt, openAiSchema, geminiSchema } = core.buildLlmPromptAndSchema({
      lang,
      figureCatalog,
      paperTitle,
      baseId,
    });

    const postFn = httpPostFn || defaultHttpPost;
    let url;
    let headers;
    let body;

    if (prov === "gemini") {
      const geminiRoot = activeBase.replace(/\/v1beta$/i, "");
      url = `${geminiRoot}/v1beta/models/${encodeURIComponent(activeModel)}:generateContent`;
      headers = {
        "Content-Type": "application/json",
        "x-goog-api-key": key,
      };
      body = {
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [
          {
            role: "user",
            parts: [
              { inlineData: { mimeType: "application/pdf", data: pdfBase64 } },
              { text: userPrompt },
            ],
          },
        ],
        generationConfig: {
          responseMimeType: "application/json",
          responseSchema: geminiSchema,
        },
      };
    }
    else if (prov === "openai") {
      url = activeBase.endsWith("/responses") ? activeBase : `${activeBase}/responses`;
      headers = {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${key}`,
      };
      body = {
        model: activeModel,
        instructions: systemPrompt,
        input: [
          {
            role: "user",
            content: [
              {
                type: "input_file",
                filename,
                file_data: `data:application/pdf;base64,${pdfBase64}`,
              },
              {
                type: "input_text",
                text: userPrompt,
              },
            ],
          },
        ],
        text: {
          format: {
            type: "json_schema",
            name: "paper_guide",
            strict: true,
            schema: openAiSchema,
          },
        },
      };
    }
    else {
      const claudeRoot = activeBase.replace(/\/v1\/messages$/i, "").replace(/\/v1$/i, "");
      url = `${claudeRoot}/v1/messages`;
      headers = {
        "content-type": "application/json",
        "x-api-key": key,
        "anthropic-version": "2023-06-01",
      };
      body = {
        model: activeModel,
        max_tokens: 16384,
        system: systemPrompt + "\n\nOutput raw JSON only without markdown fences.",
        messages: [
          {
            role: "user",
            content: [
              {
                type: "document",
                source: {
                  type: "base64",
                  media_type: "application/pdf",
                  data: pdfBase64,
                },
              },
              {
                type: "text",
                text: userPrompt,
              },
            ],
          },
        ],
      };
    }

    const res = await postFn(url, headers, body, 300000);
    if (!res || res.status < 200 || res.status >= 300) {
      const snippet = String((res && res.text) || "").slice(0, 400);
      throw new Error(`LLM request failed (${prov} HTTP ${res ? res.status : "?"}): ${snippet}`);
    }

    let respJson;
    try {
      respJson = JSON.parse(res.text);
    }
    catch (e) {
      throw new Error(`LLM HTTP response is not valid JSON (${prov}): ${e.message}`);
    }

    let rawText = "";
    if (prov === "gemini") rawText = extractGeminiText(respJson);
    else if (prov === "openai") rawText = extractOpenAiText(respJson);
    else rawText = extractClaudeText(respJson);

    const parsed = core.parseLlmJsonOutput(rawText);
    return {
      provider: prov,
      model: activeModel,
      guide: parsed,
    };
  }

  const exported = {
    PROVIDER_DEFAULTS,
    bytesToBase64,
    extractGeminiText,
    extractOpenAiText,
    extractClaudeText,
    generatePaperGuide,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = exported;
  }
  root.AlphaXivLlmClient = exported;
})(this);
