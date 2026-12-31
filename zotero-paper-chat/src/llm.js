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

  function normalizeBaseUrl(url, fallback) {
    const raw = String(url || fallback || "").trim();
    return raw.replace(/\/+$/, "");
  }

  /**
   * Parse incremental SSE lines from a streaming buffer, returning parsed event payloads
   * and any incomplete trailing buffer.
   */
  function parseSseBuffer(buffer) {
    const normalized = String(buffer || "").replace(/\r\n/g, "\n");
    const lastBreak = normalized.lastIndexOf("\n\n");
    if (lastBreak === -1) {
      return { events: [], rest: normalized };
    }
    const completeChunk = normalized.slice(0, lastBreak);
    const rest = normalized.slice(lastBreak + 2);
    const rawEvents = completeChunk.split("\n\n");
    const events = [];

    for (const block of rawEvents) {
      const dataLines = [];
      let eventType = "";
      for (const line of block.split("\n")) {
        if (line.startsWith("event:")) {
          eventType = line.slice(6).trim();
        }
        else if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).trimStart());
        }
      }
      if (!dataLines.length) continue;
      const dataStr = dataLines.join("\n").trim();
      if (!dataStr || dataStr === "[DONE]") {
        if (dataStr === "[DONE]") events.push({ done: true, eventType, data: null });
        continue;
      }
      try {
        events.push({ done: false, eventType, data: JSON.parse(dataStr) });
      }
      catch {
        // Ignore malformed partial JSON frame
      }
    }

    return { events, rest };
  }

  /**
   * Extract incremental text delta from a parsed SSE JSON object for Gemini, OpenAI, or Claude.
   */
  function extractStreamDelta(provider, jsonObj, eventType = "") {
    if (!jsonObj || typeof jsonObj !== "object") return "";
    const prov = String(provider || "").toLowerCase();

    if (prov === "gemini") {
      const candidates = Array.isArray(jsonObj.candidates) ? jsonObj.candidates : [];
      const parts = candidates[0]?.content?.parts;
      if (!Array.isArray(parts)) return "";
      let out = "";
      for (const p of parts) {
        if (!p || p.thought === true) continue;
        if (typeof p.text === "string") out += p.text;
      }
      return out;
    }

    if (prov === "openai") {
      if (typeof jsonObj.delta === "string" && eventType.includes("output_text")) {
        return jsonObj.delta;
      }
      const choices = Array.isArray(jsonObj.choices) ? jsonObj.choices : [];
      if (choices.length > 0) {
        const deltaContent = choices[0]?.delta?.content;
        if (typeof deltaContent === "string") return deltaContent;
        const msgContent = choices[0]?.message?.content;
        if (typeof msgContent === "string") return msgContent;
      }
      return "";
    }

    if (prov === "claude") {
      if (jsonObj.type === "content_block_delta" && jsonObj.delta?.type === "text_delta") {
        return String(jsonObj.delta.text || "");
      }
      if (Array.isArray(jsonObj.content)) {
        return jsonObj.content
          .filter((b) => b && b.type === "text" && typeof b.text === "string")
          .map((b) => b.text)
          .join("");
      }
      return "";
    }

    return "";
  }

  function buildRequestSpec({
    provider = "gemini",
    apiKey,
    model,
    baseUrl,
    systemPrompt = "",
    messages = [],
    currentTurnImageBase64 = "",
    currentTurnImageMime = "image/jpeg",
  }) {
    const prov = String(provider || "gemini").toLowerCase();
    const defaults = PROVIDER_DEFAULTS[prov];
    if (!defaults) throw new Error(`Unsupported LLM provider: ${provider}`);
    const key = String(apiKey || "").trim();
    if (!key) throw new Error(`Missing API key for provider "${prov}"`);

    const activeModel = String(model || defaults.model).trim();
    const activeBase = normalizeBaseUrl(baseUrl, defaults.baseUrl);
    const cleanMsgs = (Array.isArray(messages) ? messages : [])
      .filter((m) => m && (m.role === "user" || m.role === "assistant") && String(m.content || "").trim());

    const lastUserIdx = cleanMsgs.map((m) => m.role).lastIndexOf("user");

    if (prov === "gemini") {
      const geminiRoot = activeBase.replace(/\/v1beta$/i, "");
      const url = `${geminiRoot}/v1beta/models/${encodeURIComponent(activeModel)}:streamGenerateContent?alt=sse`;
      const contents = cleanMsgs.map((m, idx) => {
        const parts = [];
        if (idx === lastUserIdx && currentTurnImageBase64) {
          parts.push({
            inlineData: {
              mimeType: currentTurnImageMime || "image/jpeg",
              data: currentTurnImageBase64,
            },
          });
        }
        parts.push({ text: String(m.content) });
        return {
          role: m.role === "assistant" ? "model" : "user",
          parts,
        };
      });
      const body = {
        contents,
        generationConfig: {
          temperature: 0.3,
        },
      };
      if (systemPrompt) {
        body.systemInstruction = { parts: [{ text: systemPrompt }] };
      }
      return {
        provider: prov,
        url,
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": key,
        },
        body,
      };
    }

    if (prov === "openai") {
      const openaiRoot = activeBase.replace(/\/chat\/completions$/i, "");
      const url = `${openaiRoot}/chat/completions`;
      const outMsgs = [];
      if (systemPrompt) {
        outMsgs.push({ role: "system", content: systemPrompt });
      }
      for (let idx = 0; idx < cleanMsgs.length; idx++) {
        const m = cleanMsgs[idx];
        if (idx === lastUserIdx && currentTurnImageBase64) {
          outMsgs.push({
            role: "user",
            content: [
              {
                type: "image_url",
                image_url: {
                  url: `data:${currentTurnImageMime || "image/jpeg"};base64,${currentTurnImageBase64}`,
                },
              },
              { type: "text", text: String(m.content) },
            ],
          });
        }
        else {
          outMsgs.push({ role: m.role, content: String(m.content) });
        }
      }
      return {
        provider: prov,
        url,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${key}`,
        },
        body: {
          model: activeModel,
          stream: true,
          messages: outMsgs,
        },
      };
    }

    const claudeRoot = activeBase.replace(/\/v1\/messages$/i, "").replace(/\/v1$/i, "");
    const url = `${claudeRoot}/v1/messages`;
    const outMsgs = cleanMsgs.map((m, idx) => {
      if (idx === lastUserIdx && currentTurnImageBase64) {
        return {
          role: "user",
          content: [
            {
              type: "image",
              source: {
                type: "base64",
                media_type: currentTurnImageMime || "image/jpeg",
                data: currentTurnImageBase64,
              },
            },
            { type: "text", text: String(m.content) },
          ],
        };
      }
      return { role: m.role, content: String(m.content) };
    });

    const body = {
      model: activeModel,
      max_tokens: 8192,
      stream: true,
      messages: outMsgs,
    };
    if (systemPrompt) {
      body.system = systemPrompt;
    }

    return {
      provider: prov,
      url,
      headers: {
        "Content-Type": "application/json",
        "x-api-key": key,
        "anthropic-version": "2023-06-01",
      },
      body,
    };
  }

  async function streamChatCompletion({
    provider = "gemini",
    apiKey,
    model,
    baseUrl,
    systemPrompt = "",
    messages = [],
    currentTurnImageBase64 = "",
    currentTurnImageMime = "image/jpeg",
    signal,
    onDelta,
    fetchFn,
  }) {
    const spec = buildRequestSpec({
      provider,
      apiKey,
      model,
      baseUrl,
      systemPrompt,
      messages,
      currentTurnImageBase64,
      currentTurnImageMime,
    });

    const doFetch = fetchFn || (typeof fetch === "function" ? fetch : null);
    if (!doFetch) {
      throw new Error("No fetch implementation available");
    }

    const resp = await doFetch(spec.url, {
      method: "POST",
      headers: spec.headers,
      body: JSON.stringify(spec.body),
      signal,
    });

    if (!resp.ok) {
      let errText = "";
      try {
        errText = await resp.text();
      }
      catch {}
      throw new Error(`HTTP ${resp.status}: ${errText.slice(0, 400)}`);
    }

    const contentType = String(resp.headers?.get?.("content-type") || "").toLowerCase();
    if (!resp.body || typeof resp.body.getReader !== "function" || contentType.includes("application/json")) {
      const jsonText = await resp.text();
      const jsonObj = JSON.parse(jsonText);
      const full = extractStreamDelta(spec.provider, jsonObj);
      if (full && onDelta) onDelta(full);
      return full;
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let sseBuf = "";
    let accumulated = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      sseBuf += decoder.decode(value, { stream: true });
      const parsed = parseSseBuffer(sseBuf);
      sseBuf = parsed.rest;
      for (const ev of parsed.events) {
        if (ev.done) continue;
        const delta = extractStreamDelta(spec.provider, ev.data, ev.eventType);
        if (delta) {
          accumulated += delta;
          if (onDelta) onDelta(accumulated);
        }
      }
    }

    // Flush remaining SSE buffer if stream closed without trailing \n\n
    if (sseBuf.trim()) {
      const tailParsed = parseSseBuffer(`${sseBuf}\n\n`);
      for (const ev of tailParsed.events) {
        if (ev.done) continue;
        const delta = extractStreamDelta(spec.provider, ev.data, ev.eventType);
        if (delta) {
          accumulated += delta;
          if (onDelta) onDelta(accumulated);
        }
      }
    }

    return accumulated;
  }

  const PaperChatLlm = {
    PROVIDER_DEFAULTS,
    normalizeBaseUrl,
    parseSseBuffer,
    extractStreamDelta,
    buildRequestSpec,
    streamChatCompletion,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = PaperChatLlm;
  }
  if (root) {
    root.PaperChatLlm = PaperChatLlm;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
