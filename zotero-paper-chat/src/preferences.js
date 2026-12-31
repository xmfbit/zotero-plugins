/* global Zotero, document, window */

(function () {
  "use strict";

  const PREF_PREFIX = "paperChat.";

  function getPref(key, fallback) {
    const val = Zotero.Prefs.get(PREF_PREFIX + key, true);
    return val === undefined ? fallback : val;
  }

  function setPref(key, value) {
    Zotero.Prefs.set(PREF_PREFIX + key, value, true);
  }

  function initPane() {
    try {
      window.MozXULElement?.insertFTLIfNeeded?.("paper-chat.ftl");
    }
    catch {}

    const root = document.getElementById("paper-chat-prefpane-root");
    if (!root || root.dataset.initialized === "true") return;
    root.dataset.initialized = "true";

    const boolBindings = [
      ["paper-chat-auto-scale-font", "autoScaleFont", true],
      ["paper-chat-enable-qmd", "enableQmd", true],
      ["paper-chat-qmd-auto-embed", "qmdAutoEmbed", false],
    ];

    for (const [elemId, prefKey, defVal] of boolBindings) {
      const el = document.getElementById(elemId);
      if (!el) continue;
      el.checked = Boolean(getPref(prefKey, defVal));
      el.addEventListener("command", () => {
        setPref(prefKey, Boolean(el.checked));
        Zotero.PaperChat?.refreshAllSidebarsTypography?.();
      });
    }

    const selectBindings = [
      ["paper-chat-llm-provider", "llmProvider", "gemini"],
      ["paper-chat-font-zoom", "fontZoom", "1.0"],
      ["paper-chat-language", "language", "zh"],
      ["paper-chat-qmd-mode", "qmdMode", "search"],
    ];

    for (const [elemId, prefKey, defVal] of selectBindings) {
      const el = document.getElementById(elemId);
      if (!el) continue;
      el.value = String(getPref(prefKey, defVal) ?? defVal);
      el.addEventListener("change", () => {
        setPref(prefKey, String(el.value || defVal));
        if (prefKey === "fontZoom") {
          Zotero.PaperChat?.refreshAllSidebarsTypography?.();
        }
        else if (prefKey === "llmProvider") {
          Zotero.PaperChat?.refreshAllSidebarsModelSelect?.();
        }
      });
    }

    const textBindings = [
      ["paper-chat-gemini-key", "geminiApiKey", ""],
      ["paper-chat-gemini-model", "geminiModel", "gemini-4-neon"],
      ["paper-chat-gemini-baseurl", "geminiBaseUrl", "https://generativelanguage.googleapis.com"],
      ["paper-chat-openai-key", "openaiApiKey", ""],
      ["paper-chat-openai-model", "openaiModel", "gpt-6.2-astra"],
      ["paper-chat-openai-baseurl", "openaiBaseUrl", "https://api.openai.com/v1"],
      ["paper-chat-claude-key", "claudeApiKey", ""],
      ["paper-chat-claude-model", "claudeModel", "claude-sonnet-5-6"],
      ["paper-chat-claude-baseurl", "claudeBaseUrl", "https://api.anthropic.com"],
      ["paper-chat-qmd-path", "qmdPath", ""],
      ["paper-chat-qmd-collection", "qmdCollection", "papers"],
    ];

    const reloadTextInputs = () => {
      for (const [elemId, prefKey, defVal] of textBindings) {
        const el = document.getElementById(elemId);
        if (el) el.value = String(getPref(prefKey, defVal) ?? defVal);
      }
      const provEl = document.getElementById("paper-chat-llm-provider");
      if (provEl) provEl.value = String(getPref("llmProvider", "gemini") || "gemini");
    };

    for (const [elemId, prefKey, defVal] of textBindings) {
      const el = document.getElementById(elemId);
      if (!el) continue;
      el.value = String(getPref(prefKey, defVal) ?? defVal);
      const saveVal = () => {
        setPref(prefKey, String(el.value || "").trim());
        if (prefKey.endsWith("Model") || prefKey.endsWith("ApiKey")) {
          Zotero.PaperChat?.refreshAllSidebarsModelSelect?.();
        }
      };
      el.addEventListener("input", saveVal);
      el.addEventListener("change", saveVal);
    }

    const importBtn = document.getElementById("paper-chat-import-alphaxiv");
    const importStatus = document.getElementById("paper-chat-import-status");
    if (importBtn) {
      importBtn.addEventListener("command", () => {
        if (!Zotero.PaperChat?.importApiSettingsFromAlphaXiv) return;
        const count = Zotero.PaperChat.importApiSettingsFromAlphaXiv();
        reloadTextInputs();
        Zotero.PaperChat?.refreshAllSidebarsModelSelect?.();
        if (importStatus) {
          importStatus.textContent = count > 0
            ? `已从 alphaXiv Summary 导入 ${count} 项配置。`
            : "未检测到 alphaXiv Summary 的已保存 API 配置。";
        }
      });
    }

    const syncBtn = document.getElementById("paper-chat-qmd-sync-now");
    const syncStatus = document.getElementById("paper-chat-qmd-status");
    if (syncBtn) {
      syncBtn.addEventListener("command", async () => {
        if (!Zotero.PaperChat?.syncQmdLibrary) return;
        syncBtn.disabled = true;
        if (syncStatus) syncStatus.textContent = "正在同步到 QMD...";
        try {
          const res = await Zotero.PaperChat.syncQmdLibrary({
            onProgress: (msg) => {
              if (syncStatus) syncStatus.textContent = msg;
            },
          });
          if (syncStatus) {
            syncStatus.textContent = `同步完成：共 ${res.total} 篇（新增/更新 ${res.written}，跳过 ${res.skipped}），collection: ${res.collectionName}`;
          }
        }
        catch (err) {
          if (syncStatus) {
            syncStatus.textContent = `同步失败：${err?.message || String(err)}`;
          }
        }
        finally {
          syncBtn.disabled = false;
        }
      });
    }
  }

  window.addEventListener("load", initPane);
  if (document.readyState === "complete" || document.readyState === "interactive") {
    initPane();
  }
})();
