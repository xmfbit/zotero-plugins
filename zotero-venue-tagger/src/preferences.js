/* global Zotero, document, window */

(function () {
  "use strict";

  const PREF_PREFIX = "venueTagger.";

  function getPref(key, fallback) {
    const val = Zotero.Prefs.get(PREF_PREFIX + key, true);
    return val === undefined ? fallback : val;
  }

  function setPref(key, value) {
    Zotero.Prefs.set(PREF_PREFIX + key, value, true);
  }

  function initPane() {
    try {
      window.MozXULElement?.insertFTLIfNeeded?.("venue-tagger.ftl");
    }
    catch {}

    const root = document.getElementById("venue-tagger-prefpane-root");
    if (!root || root.dataset.initialized === "true") return;
    root.dataset.initialized = "true";

    const boolBindings = [
      ["venue-tagger-auto-check", "autoCheckOnAdd", true],
      ["venue-tagger-auto-recheck", "autoRecheckEnabled", true],
      ["venue-tagger-write-tags", "writeTags", true],
      ["venue-tagger-write-extra", "writeExtra", true],
      ["venue-tagger-include-year", "includeYearInTag", true],
      ["venue-tagger-backfill-pub", "backfillPublicationField", false],
    ];

    for (const [elemId, prefKey, defVal] of boolBindings) {
      const el = document.getElementById(elemId);
      if (!el) continue;
      el.checked = Boolean(getPref(prefKey, defVal));
      el.addEventListener("command", () => {
        setPref(prefKey, Boolean(el.checked));
      });
    }

    const daysEl = document.getElementById("venue-tagger-recheck-days");
    if (daysEl) {
      daysEl.value = String(getPref("recheckIntervalDays", 7) || 7);
      const saveDays = () => {
        const parsed = Math.max(1, Math.min(90, parseInt(daysEl.value, 10) || 7));
        setPref("recheckIntervalDays", parsed);
      };
      daysEl.addEventListener("change", saveDays);
      daysEl.addEventListener("input", saveDays);
    }

    const s2El = document.getElementById("venue-tagger-s2-key");
    if (s2El) {
      s2El.value = String(getPref("s2ApiKey", "") || "");
      const saveKey = () => {
        setPref("s2ApiKey", String(s2El.value || "").trim());
      };
      s2El.addEventListener("input", saveKey);
      s2El.addEventListener("change", saveKey);
    }

    const checkAllBtn = document.getElementById("venue-tagger-check-all-now");
    if (checkAllBtn) {
      checkAllBtn.addEventListener("command", async () => {
        if (!Zotero.VenueTagger) return;
        checkAllBtn.disabled = true;
        try {
          await Zotero.VenueTagger.checkAllInLibrary({ source: "manual", onlyPending: true });
        }
        finally {
          checkAllBtn.disabled = false;
        }
      });
    }
  }

  document.addEventListener(
    "load",
    (e) => {
      if (e.target && e.target.id === "venue-tagger-prefpane-root") {
        initPane();
      }
    },
    true
  );

  if (document.readyState === "complete") {
    initPane();
  }
})();
