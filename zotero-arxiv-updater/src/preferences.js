/* global Zotero, document, window */

(function () {
  "use strict";

  const PREF_PREFIX = "arxivUpdater.";

  function getPref(key, fallback) {
    const val = Zotero.Prefs.get(PREF_PREFIX + key, true);
    return val === undefined ? fallback : val;
  }

  function setPref(key, value) {
    Zotero.Prefs.set(PREF_PREFIX + key, value, true);
  }

  function formatLastCheck(doc) {
    const labelEl = doc.getElementById("arxiv-updater-last-check");
    if (!labelEl) return;
    const raw = Number(getPref("lastAutoCheckTime", "0")) || 0;
    if (!raw) {
      labelEl.value = "上次自动检查：尚未执行";
      return;
    }
    const dt = new Date(raw);
    labelEl.value = `上次自动检查：${dt.toLocaleString()}`;
  }

  function initPane() {
    try {
      window.MozXULElement?.insertFTLIfNeeded?.("arxiv-updater.ftl");
    }
    catch {}

    const root = document.getElementById("arxiv-updater-prefpane-root");
    if (!root || root.dataset.initialized === "true") return;
    root.dataset.initialized = "true";

    const boolBindings = [
      ["arxiv-updater-auto-check", "autoCheckEnabled", true],
      ["arxiv-updater-keep-old", "keepOldVersions", true],
      ["arxiv-updater-sync-date", "syncDateForSynced", true],
      ["arxiv-updater-update-meta", "updateTitleAndAbstract", false],
      ["arxiv-updater-add-tag", "addUpdatedTag", false],
    ];

    for (const [elemId, prefKey, defVal] of boolBindings) {
      const el = document.getElementById(elemId);
      if (!el) continue;
      el.checked = Boolean(getPref(prefKey, defVal));
      el.addEventListener("command", () => {
        setPref(prefKey, Boolean(el.checked));
      });
    }

    const intervalEl = document.getElementById("arxiv-updater-interval");
    if (intervalEl) {
      intervalEl.value = String(Math.max(1, Number(getPref("autoCheckIntervalHours", 24)) || 24));
      intervalEl.addEventListener("change", () => {
        const parsed = Math.min(720, Math.max(1, parseInt(intervalEl.value, 10) || 24));
        intervalEl.value = String(parsed);
        setPref("autoCheckIntervalHours", parsed);
      });
    }

    formatLastCheck(document);

    const checkBtn = document.getElementById("arxiv-updater-check-now");
    if (checkBtn) {
      checkBtn.addEventListener("command", async () => {
        if (!Zotero.ArxivUpdater) return;
        checkBtn.disabled = true;
        try {
          await Zotero.ArxivUpdater.checkAllLibraryItems({ source: "manual" });
          formatLastCheck(document);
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
      if (e.target && e.target.id === "arxiv-updater-prefpane-root") {
        initPane();
      }
    },
    true
  );

  if (document.readyState === "complete") {
    initPane();
  }
})();
