/* global Zotero, document, window */

(function () {
  "use strict";

  const PREF_PREFIX = "paperTranslator.";

  function getPref(key, fallback) {
    const val = Zotero.Prefs.get(PREF_PREFIX + key, true);
    return val === undefined ? fallback : val;
  }

  function setPref(key, value) {
    Zotero.Prefs.set(PREF_PREFIX + key, value, true);
  }

  function initPane() {
    try {
      window.MozXULElement?.insertFTLIfNeeded?.("paper-translator.ftl");
    }
    catch {}

    const root = document.getElementById("paper-translator-prefpane-root");
    if (!root || root.dataset.initialized === "true") return;
    root.dataset.initialized = "true";

    const providerEl = document.getElementById("paper-translator-provider");
    if (providerEl) {
      providerEl.value = String(getPref("provider", "openai") || "openai");
      providerEl.addEventListener("change", () => {
        setPref("provider", providerEl.value === "gemini" ? "gemini" : "openai");
      });
    }

    const modeEl = document.getElementById("paper-translator-output-mode");
    if (modeEl) {
      const cur = String(getPref("outputMode", "mono") || "mono");
      modeEl.value = ["mono", "dual", "both"].includes(cur) ? cur : "mono";
      modeEl.addEventListener("change", () => {
        const val = ["mono", "dual", "both"].includes(modeEl.value) ? modeEl.value : "mono";
        setPref("outputMode", val);
      });
    }

    for (const [elemId, prefKey] of [
      ["paper-translator-skip-existing", "skipExisting"],
      ["paper-translator-skip-algorithms", "skipAlgorithms"],
      ["paper-translator-skip-references", "skipReferences"],
    ]) {
      const cb = document.getElementById(elemId);
      if (cb) {
        cb.checked = Boolean(getPref(prefKey, true));
        cb.addEventListener("command", () => {
          setPref(prefKey, Boolean(cb.checked));
        });
      }
    }

    const qpsEl = document.getElementById("paper-translator-qps");
    if (qpsEl) {
      qpsEl.value = String(getPref("qps", 4));
      const saveQps = () => {
        const num = parseInt(qpsEl.value, 10);
        if (Number.isFinite(num) && num >= 1) {
          setPref("qps", Math.min(32, num));
        }
      };
      qpsEl.addEventListener("input", saveQps);
      qpsEl.addEventListener("change", saveQps);
    }

    const textBindings = [
      ["paper-translator-gemini-key", "geminiApiKey", ""],
      ["paper-translator-gemini-model", "geminiModel", "gemini-4-neon"],
      [
        "paper-translator-gemini-baseurl",
        "geminiBaseUrl",
        "https://generativelanguage.googleapis.com/v1beta/openai",
      ],
      ["paper-translator-openai-key", "openaiApiKey", ""],
      ["paper-translator-openai-model", "openaiModel", "gpt-6-luna"],
      ["paper-translator-openai-baseurl", "openaiBaseUrl", "https://api.openai.com/v1"],
      ["paper-translator-source-lang", "sourceLang", "en"],
      ["paper-translator-target-lang", "targetLang", "zh"],
      ["paper-translator-babeldoc-path", "babeldocPath", ""],
      ["paper-translator-extra-args", "extraArgs", ""],
    ];

    for (const [elemId, prefKey, defVal] of textBindings) {
      const el = document.getElementById(elemId);
      if (!el) continue;
      el.value = String(getPref(prefKey, defVal) ?? defVal);
      const saveVal = () => {
        setPref(prefKey, String(el.value || "").trim());
      };
      el.addEventListener("input", saveVal);
      el.addEventListener("change", saveVal);
    }

    const checkBtn = document.getElementById("paper-translator-check-env");
    const statusEl = document.getElementById("paper-translator-env-status");
    if (checkBtn) {
      checkBtn.addEventListener("command", async () => {
        if (!Zotero.PaperTranslator) return;
        checkBtn.disabled = true;
        if (statusEl) statusEl.textContent = "检测中…";
        try {
          const res = await Zotero.PaperTranslator.runEnvironmentCheck();
          if (statusEl) {
            const keyInfo = res.hasApiKey
              ? `Key 已就绪 (${res.keySource === "alphaxivSummary" ? "复用 alphaXiv" : "本插件"})`
              : "未配置 Key";
            statusEl.textContent = res.ok
              ? `✓ ${res.version} (${res.binaryPath}) · ${res.provider}/${res.model} · ${keyInfo}`
              : `✗ ${res.error}`;
          }
        }
        finally {
          checkBtn.disabled = false;
        }
      });
    }
  }

  document.addEventListener(
    "load",
    (e) => {
      if (e.target && e.target.id === "paper-translator-prefpane-root") {
        initPane();
      }
    },
    true
  );

  if (document.readyState === "complete") {
    initPane();
  }
})();
