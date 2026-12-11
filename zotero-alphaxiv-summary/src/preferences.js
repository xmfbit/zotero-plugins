/* global Zotero, document, window */

(function () {
  "use strict";

  const PREF_PREFIX = "alphaxivSummary.";

  function getPref(key, fallback) {
    const val = Zotero.Prefs.get(PREF_PREFIX + key, true);
    return val === undefined ? fallback : val;
  }

  function setPref(key, value) {
    Zotero.Prefs.set(PREF_PREFIX + key, value, true);
  }

  function initPane() {
    try {
      window.MozXULElement?.insertFTLIfNeeded?.("alphaxiv-summary.ftl");
    }
    catch {}

    const root = document.getElementById("alphaxiv-summary-prefpane-root");
    if (!root || root.dataset.initialized === "true") return;
    root.dataset.initialized = "true";

    const boolBindings = [
      ["alphaxiv-auto-fetch", "autoFetchOnAdd", true],
      ["alphaxiv-include-overview", "includeFullOverview", true],
      ["alphaxiv-embed-images", "embedImages", true],
      ["alphaxiv-include-citations", "includeCitations", true],
      ["alphaxiv-fill-abstract", "fillEmptyAbstract", true],
      ["alphaxiv-tag-note", "tagNote", true],
    ];

    for (const [elemId, prefKey, defVal] of boolBindings) {
      const el = document.getElementById(elemId);
      if (!el) continue;
      el.checked = Boolean(getPref(prefKey, defVal));
      el.addEventListener("command", () => {
        setPref(prefKey, Boolean(el.checked));
      });
    }

    const langEl = document.getElementById("alphaxiv-language");
    if (langEl) {
      langEl.value = String(getPref("language", "zh") || "zh");
      langEl.addEventListener("change", () => {
        setPref("language", langEl.value === "en" ? "en" : "zh");
      });
    }

    const fetchAllBtn = document.getElementById("alphaxiv-fetch-all-now");
    if (fetchAllBtn) {
      fetchAllBtn.addEventListener("command", async () => {
        if (!Zotero.AlphaXivSummary) return;
        fetchAllBtn.disabled = true;
        try {
          await Zotero.AlphaXivSummary.fetchAllMissingInLibrary({ source: "manual" });
        }
        finally {
          fetchAllBtn.disabled = false;
        }
      });
    }
  }

  document.addEventListener(
    "load",
    (e) => {
      if (e.target && e.target.id === "alphaxiv-summary-prefpane-root") {
        initPane();
      }
    },
    true
  );

  if (document.readyState === "complete") {
    initPane();
  }
})();
