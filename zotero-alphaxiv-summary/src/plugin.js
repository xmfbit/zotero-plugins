/* global Zotero, AlphaXivCore, AlphaXivLlmClient, AlphaXivPdfFigures, IOUtils, Services, Blob, setTimeout, clearTimeout */

(function (root) {
  "use strict";

  const PREF_PREFIX = "alphaxivSummary.";
  const DEFAULT_PREFS = {
    autoFetchOnAdd: true,
    autoFallbackToLlm: true,
    language: "zh",
    includeFullOverview: true,
    includeCitations: true,
    embedImages: true,
    fillEmptyAbstract: true,
    tagNote: true,
    llmProvider: "gemini",
    geminiApiKey: "",
    geminiModel: "gemini-4-neon",
    geminiBaseUrl: "https://generativelanguage.googleapis.com",
    openaiApiKey: "",
    openaiModel: "gpt-6.2-astra",
    openaiBaseUrl: "https://api.openai.com/v1",
    claudeApiKey: "",
    claudeModel: "claude-sonnet-4-20250514",
    claudeBaseUrl: "https://api.anthropic.com",
  };

  const MAX_EMBEDDED_IMAGES = 25;
  const SUPPORTED_IMAGE_TYPES = new Set([
    "image/jpeg",
    "image/png",
    "image/gif",
    "image/webp",
    "image/avif",
    "image/svg+xml",
    "image/bmp",
    "image/apng",
  ]);

  const ADD_DEBOUNCE_MS = 3500;
  const BATCH_DELAY_MS = 800;

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  class AlphaXivSummaryPlugin {
    constructor({ id, version, rootURI }) {
      this.id = id;
      this.version = version;
      this.rootURI = rootURI;
      this._registeredMenus = [];
      this._notifierID = null;
      this._pendingTimers = new Map();
      this._inFlightIds = new Set();
      this._isBatchRunning = false;
    }

    static create(opts) {
      return new AlphaXivSummaryPlugin(opts);
    }

    getPref(key) {
      const val = Zotero.Prefs.get(PREF_PREFIX + key, true);
      return val === undefined ? DEFAULT_PREFS[key] : val;
    }

    setPref(key, value) {
      Zotero.Prefs.set(PREF_PREFIX + key, value, true);
    }

    _initDefaultPrefs() {
      for (const [k, defVal] of Object.entries(DEFAULT_PREFS)) {
        if (Zotero.Prefs.get(PREF_PREFIX + k, true) === undefined) {
          Zotero.Prefs.set(PREF_PREFIX + k, defVal, true);
        }
      }
    }

    _attachFTLToWindow(win) {
      try {
        if (win && win.MozXULElement && typeof win.MozXULElement.insertFTLIfNeeded === "function") {
          win.MozXULElement.insertFTLIfNeeded("alphaxiv-summary.ftl");
        }
      }
      catch (e) {
        Zotero.logError(e);
      }
    }

    async startup() {
      this._initDefaultPrefs();

      for (const win of Zotero.getMainWindows()) {
        this._attachFTLToWindow(win);
      }

      this._registerMenus();
      await this._registerPrefPane();
      this._registerNotifier();
      Zotero.debug(`[alphaXiv Summary] v${this.version} started`);
      await this._maybeRunSelftest();
    }

    async _maybeRunSelftest() {
      const outPath = typeof Services !== "undefined" && Services.env.get("ZOTERO_ALPHAXIV_SELFTEST");
      if (!outPath) return;
      const report = { ok: false, version: this.version, menus: {}, prefPaneRegistered: false, itemFetch: null };
      const stApiKey = Services.env.get("ZOTERO_SELFTEST_API_KEY") || "";
      const stProvider = Services.env.get("ZOTERO_SELFTEST_PROVIDER") || "";
      const stModel = Services.env.get("ZOTERO_SELFTEST_MODEL") || "";
      const stForceLlm = Services.env.get("ZOTERO_SELFTEST_FORCE_LLM") === "1";

      if (stApiKey) {
        this._selftestLlmOverride = {
          provider: stProvider || undefined,
          apiKey: stApiKey,
          model: stModel || undefined,
        };
      }

      try {
        const win = Zotero.getMainWindows()[0];
        const itemKey = Services.env.get("ZOTERO_SELFTEST_ITEM") || "";
        const testItem = itemKey ? Zotero.Items.getByLibraryAndKey(Zotero.Libraries.userLibraryID, itemKey) : null;

        if (win) {
          const doc = win.document;
          const itemPopup = doc.getElementById("zotero-itemmenu");
          if (itemPopup && testItem) {
            Zotero.MenuManager.updateMenuPopup(itemPopup, "main/library/item", {
              getContext: () => ({ items: [testItem], collectionTreeRows: [] }),
            });
          }
          const collPopup = doc.getElementById("zotero-collectionmenu");
          if (collPopup) {
            Zotero.MenuManager.updateMenuPopup(collPopup, "main/library/collection", {
              getContext: () => ({ collectionTreeRows: [{ isCollection: () => false, isLibrary: () => true, isSearch: () => false }] }),
            });
          }
          const toolsPopup = doc.getElementById("menu_ToolsPopup");
          if (toolsPopup) {
            Zotero.MenuManager.updateMenuPopup(toolsPopup, "main/menubar/tools", {
              getContext: () => ({}),
              tabType: "library",
            });
          }
          const targets = [itemPopup, collPopup, toolsPopup].filter(Boolean);
          const customEls = targets.flatMap((p) => Array.from(p.querySelectorAll(".zotero-custom-menu-item")));
          if (customEls.length && win.document.l10n?.translateElements) {
            await win.document.l10n.translateElements(customEls);
          }
          for (const [name, popup] of [["item", itemPopup], ["collection", collPopup], ["tools", toolsPopup]]) {
            if (!popup) continue;
            report.menus[name] = Array.from(popup.querySelectorAll(".zotero-custom-menu-item"))
              .filter((el) => (el.dataset.l10nId || "").startsWith("alphaxiv-"))
              .map((el) => ({
                l10nId: el.dataset.l10nId || "",
                label: el.getAttribute("label") || el.label || "",
                hidden: Boolean(el.hidden),
              }));
          }
        }
        report.prefPaneRegistered = Zotero.PreferencePanes.pluginPanes.some((p) => p.id === "alphaxiv-summary-prefpane");
        if (testItem && Services.env.get("ZOTERO_SELFTEST_PDF_SMOKE") === "1") {
          const pdfInfo = await this._findPdfAttachment(testItem);
          if (!pdfInfo) {
            report.pdfSmoke = { ok: false, error: "No PDF attachment" };
          }
          else {
            const pdfBytes = await IOUtils.read(pdfInfo.path);
            const cropped = await AlphaXivPdfFigures.cropFiguresFromPdf(pdfBytes, [
              { id: "SMOKE", page: 1, bbox: { x1: 0.1, y1: 0.1, x2: 0.9, y2: 0.5 }, caption: "smoke" },
            ]);
            const entry = cropped.get("SMOKE");
            report.pdfSmoke = entry
              ? { ok: true, width: entry.width, height: entry.height, size: entry.blob ? entry.blob.size : 0 }
              : { ok: false, error: "cropFiguresFromPdf returned empty map" };
          }
        }
        else if (testItem) {
          const forceRefresh = Services.env.get("ZOTERO_SELFTEST_FORCE") === "1";
          report.itemFetch = await this.fetchForItems([testItem], {
            source: "auto",
            forceRefresh,
            allowLlm: Boolean(stApiKey || this.getPref("autoFallbackToLlm")),
            forceLlm: stForceLlm,
          });
          const notes = await Zotero.Items.getAsync(testItem.getNotes(false));
          const axNote = notes.find((n) => !n.deleted && AlphaXivCore.isAlphaXivNoteHtml(n.getNote()));
          if (axNote) {
            const rawHtml = axNote.getNote();
            const embeddedMatches = rawHtml.match(/<img\b[^>]*data-attachment-key=/gi) || [];
            const displayMathMatches = rawHtml.match(/<pre\b[^>]*class="math"/gi) || [];
            const inlineMathMatches = rawHtml.match(/<span\b[^>]*class="math"/gi) || [];
            const withoutMathPre = rawHtml.replace(/<pre\b[^>]*class="math"[^>]*>[\s\S]*?<\/pre>/gi, "");
            const srcMatch = rawHtml.match(/data-summary-source="([^"]+)"/i);
            const modelMatch = rawHtml.match(/data-llm-model="([^"]+)"/i);
            let resolvedCount = 0;
            try {
              const exportedHtml = await Zotero.Notes.getExportableNote(axNote);
              resolvedCount = (exportedHtml.match(/<img\b[^>]*src="data:image\//gi) || []).length;
            }
            catch (exportErr) {
              report.exportError = String(exportErr);
            }
            report.noteCheck = {
              noteKey: axNote.key,
              summarySource: srcMatch ? srcMatch[1] : "alphaxiv",
              llmModel: modelMatch ? modelMatch[1] : "",
              embeddedImgCount: embeddedMatches.length,
              resolvedDataUriCount: resolvedCount,
              hasEscapedImgTag: rawHtml.includes("&lt;img"),
              displayMathCount: displayMathMatches.length,
              inlineMathCount: inlineMathMatches.length,
              hasRawDisplayMath: withoutMathPre.includes("$$"),
            };
          }
          if (this._lastCropError) {
            report.cropError = this._lastCropError;
          }
        }
        report.ok = true;
      }
      catch (e) {
        report.error = e ? (e.stack || e.message || String(e)) : "unknown error";
      }
      finally {
        this._selftestLlmOverride = null;
      }
      await IOUtils.writeUTF8(outPath, JSON.stringify(report, null, 2));
    }

    onMainWindowLoad(win) {
      this._attachFTLToWindow(win);
    }

    onMainWindowUnload() {}

    async shutdown() {
      if (this._notifierID) {
        try {
          Zotero.Notifier.unregisterObserver(this._notifierID);
        }
        catch (e) {
          Zotero.logError(e);
        }
        this._notifierID = null;
      }

      for (const timer of this._pendingTimers.values()) {
        clearTimeout(timer);
      }
      this._pendingTimers.clear();

      for (const menuID of this._registeredMenus) {
        try {
          Zotero.MenuManager.unregisterMenu(menuID);
        }
        catch (e) {
          Zotero.logError(e);
        }
      }
      this._registeredMenus = [];
      Zotero.debug("[alphaXiv Summary] shutdown complete");
    }

    async _registerPrefPane() {
      try {
        await Zotero.PreferencePanes.register({
          pluginID: this.id,
          id: "alphaxiv-summary-prefpane",
          label: "alphaXiv Summary",
          src: "src/preferences.xhtml",
          scripts: ["src/preferences.js"],
          image: "icons/icon.svg",
        });
      }
      catch (e) {
        Zotero.logError(e);
      }
    }

    _registerMenus() {
      const iconURI = this.rootURI + "icons/icon.svg";

      const register = (menuID, target, menus) => {
        const regKey = Zotero.MenuManager.registerMenu({
          menuID,
          pluginID: this.id,
          target,
          menus,
        });
        if (regKey) {
          this._registeredMenus.push(regKey);
        }
        else {
          Zotero.warn(`[alphaXiv Summary] Failed to register menu ${menuID}`);
        }
      };

      register("alphaxiv-summary-item-menu", "main/library/item", [
        {
          menuType: "menuitem",
          l10nID: "alphaxiv-menu-fetch-items",
          icon: iconURI,
          onShowing: (_ev, context) => {
            context.setVisible(this._filterEligibleItems(context.items).length > 0);
          },
          onCommand: (_ev, context) => {
            this.fetchForItems(context.items, { source: "manual", forceRefresh: false, allowLlm: true });
          },
        },
        {
          menuType: "menuitem",
          l10nID: "alphaxiv-menu-refresh-items",
          icon: iconURI,
          onShowing: (_ev, context) => {
            context.setVisible(this._filterEligibleItems(context.items).length > 0);
          },
          onCommand: (_ev, context) => {
            this.fetchForItems(context.items, { source: "manual", forceRefresh: true, allowLlm: true });
          },
        },
        {
          menuType: "menuitem",
          l10nID: "alphaxiv-menu-generate-llm",
          icon: iconURI,
          onShowing: (_ev, context) => {
            context.setVisible(this._filterEligibleItems(context.items, { requirePdf: true }).length > 0);
          },
          onCommand: (_ev, context) => {
            this.fetchForItems(context.items, { source: "manual", forceRefresh: true, allowLlm: true, forceLlm: true });
          },
        },
      ]);

      register("alphaxiv-summary-collection-menu", "main/library/collection", [
        {
          menuType: "menuitem",
          l10nID: "alphaxiv-menu-fetch-collection",
          icon: iconURI,
          onShowing: (_ev, context) => {
            const rows = context.collectionTreeRows || [];
            const supported = rows.some((r) => r.isCollection() || r.isLibrary(true) || r.isSearch());
            context.setVisible(supported);
          },
          onCommand: (_ev, context) => {
            this.fetchForCollectionRows(context.collectionTreeRows || []);
          },
        },
      ]);

      register("alphaxiv-summary-tools-menu", "main/menubar/tools", [
        {
          menuType: "menuitem",
          l10nID: "alphaxiv-menu-fetch-all",
          icon: iconURI,
          onCommand: () => {
            this.fetchAllMissingInLibrary({ source: "manual" });
          },
        },
      ]);
    }

    _registerNotifier() {
      const observer = {
        notify: async (event, type, ids) => {
          if (type !== "item" || event !== "add") return;
          if (!this.getPref("autoFetchOnAdd")) return;
          for (const id of ids) {
            try {
              const added = Zotero.Items.get(id) || (await Zotero.Items.getAsync(id));
              if (!added || added.deleted) continue;
              const targetId = added.isAttachment && added.isAttachment() ? added.parentID : added.id;
              if (targetId) {
                this._scheduleAutoFetchForItemId(targetId);
              }
            }
            catch (e) {
              Zotero.logError(e);
            }
          }
        },
      };
      this._notifierID = Zotero.Notifier.registerObserver(observer, ["item"], "alphaxiv-summary-observer");
    }

    _scheduleAutoFetchForItemId(itemID) {
      if (this._pendingTimers.has(itemID)) {
        clearTimeout(this._pendingTimers.get(itemID));
      }
      const timer = setTimeout(async () => {
        this._pendingTimers.delete(itemID);
        if (!this.getPref("autoFetchOnAdd")) return;
        try {
          const item = await Zotero.Items.getAsync(itemID);
          if (!item || !item.isRegularItem || !item.isRegularItem() || item.deleted) {
            return;
          }
          const allowLlm = Boolean(this.getPref("autoFallbackToLlm"));
          const eligible = this._filterEligibleItems([item]);
          if (eligible.length === 0) return;
          await this.fetchForItems([item], { source: "auto", forceRefresh: false, allowLlm });
        }
        catch (e) {
          Zotero.logError(e);
        }
      }, ADD_DEBOUNCE_MS);
      this._pendingTimers.set(itemID, timer);
    }

    _extractItemFields(item) {
      const safeGet = (field) => {
        try {
          return item.getField(field, false, true) || "";
        }
        catch {
          return "";
        }
      };
      return {
        archiveID: safeGet("archiveID"),
        DOI: safeGet("DOI"),
        url: safeGet("url"),
        extra: safeGet("extra"),
        title: safeGet("title"),
        abstractNote: safeGet("abstractNote"),
      };
    }

    _hasPdfAttachmentSync(item) {
      if (!item || !item.getAttachments) return false;
      const attIds = item.getAttachments(false);
      if (!attIds || attIds.length === 0) return false;
      for (const id of attIds) {
        const att = Zotero.Items.get(id);
        if (!att) return true; // Attachment not yet paged in memory; check asynchronously later
        if (!att.deleted && att.attachmentContentType === "application/pdf") {
          return true;
        }
      }
      return false;
    }

    _filterEligibleItems(items, { requirePdf = false } = {}) {
      if (!Array.isArray(items)) return [];
      const seen = new Set();
      const matched = [];
      for (const item of items) {
        if (!item || !item.isRegularItem || !item.isRegularItem() || item.deleted) {
          continue;
        }
        if (seen.has(item.id)) continue;
        const fields = this._extractItemFields(item);
        const baseId = AlphaXivCore.extractArxivBaseId(fields);
        const hasPdf = this._hasPdfAttachmentSync(item);
        if (requirePdf ? hasPdf : Boolean(baseId || hasPdf)) {
          seen.add(item.id);
          matched.push({ item, fields, baseId });
        }
      }
      return matched;
    }

    _filterArxivItems(items) {
      return this._filterEligibleItems(items).filter((e) => Boolean(e.baseId));
    }

    _getLlmConfig() {
      const ov = this._selftestLlmOverride || {};
      const provider = String(ov.provider || this.getPref("llmProvider") || DEFAULT_PREFS.llmProvider).toLowerCase();
      const defaults = (typeof AlphaXivLlmClient !== "undefined" && AlphaXivLlmClient.PROVIDER_DEFAULTS[provider]) || {
        model: DEFAULT_PREFS[`${provider}Model`] || "",
        baseUrl: DEFAULT_PREFS[`${provider}BaseUrl`] || "",
      };
      const apiKey = String(
        ov.apiKey !== undefined ? ov.apiKey : this.getPref(`${provider}ApiKey`) || ""
      ).trim();
      const model = String(ov.model || this.getPref(`${provider}Model`) || defaults.model).trim();
      const baseUrl = String(ov.baseUrl || this.getPref(`${provider}BaseUrl`) || defaults.baseUrl).trim();
      return { provider, apiKey, model, baseUrl };
    }

    async _findPdfAttachment(item) {
      const attIds = item.getAttachments(false);
      if (!attIds.length) return null;
      const atts = await Zotero.Items.getAsync(attIds);
      for (const att of atts) {
        if (!att || att.deleted) continue;
        if (att.attachmentContentType !== "application/pdf") continue;
        try {
          const path = await att.getFilePathAsync();
          if (path) {
            return { attachment: att, path };
          }
        }
        catch {}
      }
      return null;
    }

    async _fetchArxivHtmlFigures(baseId) {
      if (!baseId) return [];
      try {
        const res = await this._httpGet(`https://arxiv.org/html/${encodeURIComponent(baseId)}`);
        if (res.status === 200 && res.text) {
          return AlphaXivCore.parseArxivHtmlFigures(res.text, baseId);
        }
      }
      catch (e) {
        Zotero.debug(`[alphaXiv Summary] HTML5 figure fetch skipped for ${baseId}: ${e.message || e}`);
      }
      return [];
    }

    async _downloadDataUriOrBlob(url) {
      if (/^data:image\//i.test(url)) {
        try {
          const commaIdx = url.indexOf(",");
          if (commaIdx < 0) return null;
          const header = url.slice(5, commaIdx);
          const payload = url.slice(commaIdx + 1);
          const mime = header.split(";")[0].trim().toLowerCase() || "image/png";
          if (!SUPPORTED_IMAGE_TYPES.has(mime)) return null;
          const isBase64 = /;base64/i.test(header);
          const binaryStr = isBase64 ? atob(payload) : decodeURIComponent(payload);
          const bytes = new Uint8Array(binaryStr.length);
          for (let i = 0; i < binaryStr.length; i++) {
            bytes[i] = binaryStr.charCodeAt(i);
          }
          return typeof Blob !== "undefined" ? new Blob([bytes], { type: mime }) : null;
        }
        catch {
          return null;
        }
      }
      return this._downloadImageBlob(url);
    }

    async _importFigureBlobs(note, figBlobMap) {
      const figureAttachmentMap = new Map();
      let count = 0;
      for (const [figId, info] of figBlobMap.entries()) {
        if (count >= MAX_EMBEDDED_IMAGES) break;
        if (!info || !info.blob || !info.blob.size) continue;
        try {
          const att = await Zotero.Attachments.importEmbeddedImage({
            blob: info.blob,
            parentItemID: note.id,
          });
          if (att && att.key) {
            figureAttachmentMap.set(figId, {
              attachmentKey: att.key,
              caption: info.caption || "",
            });
            count++;
          }
        }
        catch (e) {
          Zotero.logError(e);
        }
      }
      return figureAttachmentMap;
    }

    async _httpGet(url) {
      try {
        const req = await Zotero.HTTP.request("GET", url, {
          timeout: 25000,
          headers: {
            "User-Agent": `zotero-alphaxiv-summary/${this.version}`,
            "Accept": "application/json,text/markdown,*/*",
          },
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

    async _fetchFromAlphaXiv(baseId, preferredLang) {
      const metaRes = await this._httpGet(`https://api.alphaxiv.org/papers/v3/${encodeURIComponent(baseId)}`);
      if (metaRes.status !== 200) {
        return { status: "not_found" };
      }

      let paperMeta;
      try {
        paperMeta = JSON.parse(metaRes.text);
      }
      catch {
        return { status: "not_found" };
      }

      const versionId = paperMeta && paperMeta.versionId;
      const langOrder = preferredLang === "zh" ? ["zh", "en"] : ["en"];

      if (versionId) {
        for (const lang of langOrder) {
          const ovRes = await this._httpGet(
            `https://api.alphaxiv.org/papers/v3/${encodeURIComponent(versionId)}/overview/${lang}`
          );
          if (ovRes.status === 200 && ovRes.text) {
            try {
              const overviewData = JSON.parse(ovRes.text);
              if (overviewData && (overviewData.summary || overviewData.overview)) {
                return { status: "ok", lang, paperMeta, overviewData };
              }
            }
            catch {}
          }
        }
      }

      // Fallback to raw overview markdown if available
      const mdRes = await this._httpGet(`https://www.alphaxiv.org/overview/${encodeURIComponent(baseId)}.md`);
      if (mdRes.status === 200 && mdRes.text && !/^\s*</.test(mdRes.text)) {
        return { status: "ok_markdown", lang: "en", paperMeta, rawMarkdown: mdRes.text };
      }

      return { status: "no_overview", paperMeta };
    }

    async _findExistingAlphaXivNote(item, baseId) {
      const noteIDs = item.getNotes(false);
      if (!noteIDs.length) return null;
      const notes = await Zotero.Items.getAsync(noteIDs);
      for (const note of notes) {
        if (!note || note.deleted) continue;
        if (AlphaXivCore.isAlphaXivNoteHtml(note.getNote(), baseId)) {
          return note;
        }
      }
      return null;
    }

    _inferImageMimeFromUrl(url) {
      const clean = String(url || "").split(/[?#]/)[0].toLowerCase();
      if (clean.endsWith(".png")) return "image/png";
      if (clean.endsWith(".webp")) return "image/webp";
      if (clean.endsWith(".gif")) return "image/gif";
      if (clean.endsWith(".svg")) return "image/svg+xml";
      if (clean.endsWith(".avif")) return "image/avif";
      if (clean.endsWith(".bmp")) return "image/bmp";
      if (clean.endsWith(".jpg") || clean.endsWith(".jpeg")) return "image/jpeg";
      return "image/jpeg";
    }

    async _downloadImageBlob(url) {
      const req = await Zotero.HTTP.request("GET", url, {
        responseType: "blob",
        timeout: 20000,
        headers: {
          "User-Agent": `zotero-alphaxiv-summary/${this.version}`,
          "Accept": "image/avif,image/webp,image/png,image/jpeg,image/*,*/*;q=0.8",
        },
      });
      let blob = req && req.response;
      if (!blob || !blob.size) {
        return null;
      }
      let mime = (blob.type || "").split(";")[0].trim().toLowerCase();
      if (!SUPPORTED_IMAGE_TYPES.has(mime)) {
        mime = this._inferImageMimeFromUrl(url);
        if (typeof Blob !== "undefined") {
          blob = new Blob([blob], { type: mime });
        }
      }
      return SUPPORTED_IMAGE_TYPES.has(mime) ? blob : null;
    }

    async _importNoteImages(note, urls) {
      const imageMap = new Map();
      const targets = (urls || []).slice(0, MAX_EMBEDDED_IMAGES);
      for (const url of targets) {
        try {
          const blob = await this._downloadImageBlob(url);
          if (!blob) continue;
          const att = await Zotero.Attachments.importEmbeddedImage({
            blob,
            parentItemID: note.id,
          });
          if (att && att.key) {
            imageMap.set(url, { attachmentKey: att.key });
          }
        }
        catch (e) {
          Zotero.logError(e);
        }
      }
      return imageMap;
    }

    async _saveOrUpdateNote(item, existingNote, { renderParams, imageUrls = [], figBlobMap = null, tagNote = true }) {
      const hasUrls = Array.isArray(imageUrls) && imageUrls.length > 0;
      const hasFigBlobs = figBlobMap instanceof Map && figBlobMap.size > 0;

      if (existingNote) {
        const oldImageAttIds = existingNote.getAttachments(false);
        const imageMap = hasUrls ? await this._importNoteImages(existingNote, imageUrls) : new Map();
        const figureAttachmentMap = hasFigBlobs ? await this._importFigureBlobs(existingNote, figBlobMap) : new Map();
        const html = AlphaXivCore.renderSummaryNoteHtml({
          ...renderParams,
          imageMap,
          figureAttachmentMap,
        });

        existingNote.setNote(html);
        if (tagNote) {
          existingNote.addTag("alphaXiv");
        }
        await existingNote.saveTx();

        if ((imageMap.size > 0 || figureAttachmentMap.size > 0) && oldImageAttIds.length > 0) {
          const oldAtts = await Zotero.Items.getAsync(oldImageAttIds);
          for (const oldAtt of oldAtts) {
            if (oldAtt && oldAtt.isEmbeddedImageAttachment && oldAtt.isEmbeddedImageAttachment()) {
              try {
                await oldAtt.eraseTx();
              }
              catch (e) {
                Zotero.logError(e);
              }
            }
          }
        }
        return "updated";
      }

      const note = new Zotero.Item("note");
      note.libraryID = item.libraryID;
      note.parentID = item.id;
      note.setNote(AlphaXivCore.renderSummaryNoteHtml(renderParams));
      if (tagNote) {
        note.addTag("alphaXiv");
      }
      await note.saveTx();

      if (hasUrls || hasFigBlobs) {
        const imageMap = hasUrls ? await this._importNoteImages(note, imageUrls) : new Map();
        const figureAttachmentMap = hasFigBlobs ? await this._importFigureBlobs(note, figBlobMap) : new Map();
        if (imageMap.size > 0 || figureAttachmentMap.size > 0) {
          note.setNote(
            AlphaXivCore.renderSummaryNoteHtml({
              ...renderParams,
              imageMap,
              figureAttachmentMap,
            })
          );
          await note.saveTx();
        }
      }
      return "created";
    }

    async _generateViaLlm({ item, fields, baseId, preferredLang, paperMeta, includeFullOverview, embedImages, llmConfig }) {
      const pdfInfo = await this._findPdfAttachment(item);
      if (!pdfInfo) {
        return { status: "no_pdf" };
      }

      const pdfBytes = await IOUtils.read(pdfInfo.path);
      const filename = pdfInfo.attachment.attachmentFilename || "paper.pdf";
      const figureCatalog = baseId && embedImages ? await this._fetchArxivHtmlFigures(baseId) : [];

      const llmRes = await AlphaXivLlmClient.generatePaperGuide({
        provider: llmConfig.provider,
        apiKey: llmConfig.apiKey,
        model: llmConfig.model,
        baseUrl: llmConfig.baseUrl,
        pdfBytes,
        filename,
        lang: preferredLang,
        figureCatalog,
        paperTitle: fields.title,
        baseId,
      });

      const guide = llmRes.guide;
      const selectedFigures = Array.isArray(guide.selectedFigures) ? guide.selectedFigures : [];
      const figBlobMap = new Map();

      if (embedImages && includeFullOverview && selectedFigures.length > 0) {
        const htmlRefMap = new Map(figureCatalog.map((f) => [f.ref, f]));
        const cropQueue = [];

        for (const fig of selectedFigures) {
          const figKey = String(fig.id || "").trim().toUpperCase();
          if (!figKey) continue;
          let resolved = false;
          if (fig.kind === "html_ref" && fig.sourceRef && htmlRefMap.has(fig.sourceRef)) {
            const url = htmlRefMap.get(fig.sourceRef).url;
            try {
              const blob = await this._downloadDataUriOrBlob(url);
              if (blob) {
                figBlobMap.set(figKey, { blob, caption: fig.caption || "" });
                resolved = true;
              }
            }
            catch (e) {
              Zotero.debug(`[alphaXiv Summary] HTML figure download failed for ${url}: ${e.message || e}`);
            }
          }
          if (!resolved && fig.page && fig.bbox) {
            cropQueue.push(fig);
          }
        }

        if (cropQueue.length > 0) {
          this._lastCropError = null;
          try {
            const cropped = await AlphaXivPdfFigures.cropFiguresFromPdf(pdfBytes, cropQueue);
            for (const [k, v] of cropped.entries()) {
              figBlobMap.set(k, v);
            }
          }
          catch (e) {
            this._lastCropError = e ? (e.stack || e.message || String(e)) : "crop failed";
            Zotero.logError(e);
          }
        }
      }

      return {
        status: "ok_llm",
        lang: preferredLang,
        source: "llm",
        provider: llmRes.provider,
        modelName: llmRes.model,
        paperMeta: paperMeta || { title: fields.title || guide.title, abstract: fields.abstractNote || guide.abstract },
        overviewData: guide,
        selectedFigures,
        figBlobMap,
      };
    }

    async _processEntry(entry, { forceRefresh = false, allowLlm = false, forceLlm = false } = {}) {
      const { item, fields, baseId } = entry;
      if (this._inFlightIds.has(item.id)) {
        return { status: "skipped" };
      }
      this._inFlightIds.add(item.id);

      try {
        const existingNote = await this._findExistingAlphaXivNote(item, baseId);
        if (existingNote && !forceRefresh) {
          return { status: "already_exists" };
        }

        const preferredLang = this.getPref("language") || "zh";
        const includeFullOverview = Boolean(this.getPref("includeFullOverview"));
        const includeCitations = Boolean(this.getPref("includeCitations"));
        const embedImages = Boolean(this.getPref("embedImages"));
        const fillEmptyAbstract = Boolean(this.getPref("fillEmptyAbstract"));
        const tagNote = Boolean(this.getPref("tagNote"));

        let fetched = null;
        if (!forceLlm && baseId) {
          fetched = await this._fetchFromAlphaXiv(baseId, preferredLang);
        }

        let usedLlm = false;
        let llmResult = null;

        if (forceLlm || !fetched || fetched.status === "not_found" || fetched.status === "no_overview") {
          if (!allowLlm && !forceLlm) {
            return { status: "no_summary" };
          }
          const llmConfig = this._getLlmConfig();
          if (!llmConfig.apiKey) {
            return { status: forceLlm ? "llm_no_key" : "no_summary" };
          }

          llmResult = await this._generateViaLlm({
            item,
            fields,
            baseId,
            preferredLang,
            paperMeta: fetched && fetched.paperMeta ? fetched.paperMeta : null,
            includeFullOverview,
            embedImages,
            llmConfig,
          });
          if (llmResult.status !== "ok_llm") {
            return { status: llmResult.status };
          }
          usedLlm = true;
        }

        const active = usedLlm ? llmResult : fetched;
        const renderParams = {
          baseId,
          itemKey: item.key,
          paperMeta: active.paperMeta,
          overviewData: active.overviewData || null,
          rawMarkdown: active.rawMarkdown || null,
          lang: active.lang,
          options: { includeFullOverview, includeCitations },
          source: usedLlm ? "llm" : "alphaxiv",
          provider: usedLlm ? active.provider : "",
          modelName: usedLlm ? active.modelName : "",
          selectedFigures: usedLlm ? active.selectedFigures : null,
        };

        const imageUrls =
          !usedLlm && embedImages && includeFullOverview
            ? AlphaXivCore.extractImageUrls({
                overviewData: active.overviewData || null,
                rawMarkdown: active.rawMarkdown || null,
              })
            : [];

        const outcome = await this._saveOrUpdateNote(item, existingNote, {
          renderParams,
          imageUrls,
          figBlobMap: usedLlm ? active.figBlobMap : null,
          tagNote,
        });

        if (fillEmptyAbstract && !fields.abstractNote.trim()) {
          const abs = AlphaXivCore.pickAbstractForItem(active.paperMeta, active.overviewData);
          if (abs) {
            item.setField("abstractNote", abs);
            await item.saveTx();
          }
        }

        return { status: outcome, lang: active.lang, summarySource: usedLlm ? "llm" : "alphaxiv" };
      }
      finally {
        this._inFlightIds.delete(item.id);
      }
    }

    async fetchForCollectionRows(rows) {
      const items = [];
      const visited = new Set();

      const collect = (coll) => {
        if (!coll || visited.has(coll.id)) return;
        visited.add(coll.id);
        items.push(...coll.getChildItems(false));
        for (const sub of coll.getChildCollections(false)) {
          collect(sub);
        }
      };

      for (const row of rows) {
        if (row.isLibrary(true) && row.ref) {
          const all = await Zotero.Items.getAll(row.ref.libraryID, true, false, false);
          items.push(...all);
        }
        else if (row.isCollection() && row.ref) {
          collect(row.ref);
        }
        else if (row.isSearch() && row.ref) {
          const ids = await row.ref.search();
          const loaded = await Zotero.Items.getAsync(ids);
          items.push(...loaded);
        }
      }

      return this.fetchForItems(items, { source: "manual", forceRefresh: false, allowLlm: false });
    }

    async fetchAllMissingInLibrary({ source = "manual" } = {}) {
      const libraryID = Zotero.Libraries.userLibraryID;
      const items = await Zotero.Items.getAll(libraryID, true, false, false);
      return this.fetchForItems(items, { source, forceRefresh: false, allowLlm: false });
    }

    async fetchForItems(rawItems, { source = "manual", forceRefresh = false, allowLlm = false, forceLlm = false } = {}) {
      const isManual = source === "manual";
      if (isManual && this._isBatchRunning) {
        const busyPw = new Zotero.ProgressWindow();
        busyPw.changeHeadline("alphaXiv AI Summary");
        busyPw.addDescription("已有批量获取任务正在运行，请稍候。");
        busyPw.show();
        busyPw.startCloseTimer(3000);
        return null;
      }

      if (forceLlm && !this._getLlmConfig().apiKey) {
        if (isManual) {
          const keyPw = new Zotero.ProgressWindow();
          keyPw.changeHeadline("alphaXiv AI Summary");
          keyPw.addDescription("尚未配置所选大模型的 API Key，请先在 Zotero 设置 -> alphaXiv Summary 中填写 Gemini / OpenAI / Claude API Key。");
          keyPw.show();
          keyPw.startCloseTimer(5500);
        }
        return { total: 0, created: 0, updated: 0, llmGenerated: 0, skipped: 0, noSummary: 0, errors: 0 };
      }

      const targets = forceLlm
        ? this._filterEligibleItems(rawItems, { requirePdf: true })
        : allowLlm
          ? this._filterEligibleItems(rawItems)
          : this._filterArxivItems(rawItems);

      if (targets.length === 0) {
        if (isManual) {
          const emptyPw = new Zotero.ProgressWindow();
          emptyPw.changeHeadline("alphaXiv AI Summary");
          emptyPw.addDescription(forceLlm ? "未找到包含本地 PDF 附件的文献条目。" : "未找到包含 arXiv ID 或 PDF 的文献条目。");
          emptyPw.show();
          emptyPw.startCloseTimer(3500);
        }
        return { total: 0, created: 0, updated: 0, llmGenerated: 0, skipped: 0, noSummary: 0, errors: 0 };
      }

      if (isManual) this._isBatchRunning = true;
      let pw = null;
      let progressItem = null;

      try {
        if (isManual) {
          pw = new Zotero.ProgressWindow();
          pw.changeHeadline("alphaXiv AI Summary");
          const actionText = forceLlm
            ? `正在调用大模型为 ${targets.length} 篇论文生成 AI 导读…`
            : `正在获取 ${targets.length} 篇论文的 AI 总结…`;
          progressItem = new pw.ItemProgress("note", actionText);
          pw.show();
        }

        let created = 0;
        let updated = 0;
        let llmGenerated = 0;
        let skipped = 0;
        let noSummary = 0;
        let errors = 0;
        const createdTitles = [];

        for (let i = 0; i < targets.length; i++) {
          if (i > 0 && targets.length > 1) {
            await sleep(BATCH_DELAY_MS);
          }
          const entry = targets[i];
          if (progressItem) {
            progressItem.setProgress(Math.round(((i + 1) / targets.length) * 100));
            progressItem.setText(`(${i + 1}/${targets.length}) ${entry.fields.title || entry.baseId || entry.item.key}`);
          }
          try {
            const res = await this._processEntry(entry, { forceRefresh, allowLlm, forceLlm });
            if (res.status === "created") {
              created++;
              if (res.summarySource === "llm") llmGenerated++;
              createdTitles.push(entry.fields.title || entry.baseId || entry.item.key);
            }
            else if (res.status === "updated") {
              updated++;
              if (res.summarySource === "llm") llmGenerated++;
              createdTitles.push(entry.fields.title || entry.baseId || entry.item.key);
            }
            else if (res.status === "already_exists" || res.status === "skipped") {
              skipped++;
            }
            else if (res.status === "no_summary" || res.status === "no_pdf" || res.status === "llm_no_key") {
              noSummary++;
            }
          }
          catch (err) {
            errors++;
            Zotero.logError(err);
          }
        }

        const summary =
          `新增总结: ${created} | 更新: ${updated}` +
          (llmGenerated ? ` (LLM 生成: ${llmGenerated})` : "") +
          ` | 已有跳过: ${skipped} | 暂无总结: ${noSummary}` +
          (errors ? ` | 失败: ${errors}` : "");

        if (isManual && pw && progressItem) {
          progressItem.setProgress(100);
          progressItem.setText(summary);
          if (createdTitles.length > 0) {
            pw.addDescription(
              createdTitles.slice(0, 5).join("\n") +
                (createdTitles.length > 5 ? `\n…等共 ${createdTitles.length} 篇` : "")
            );
          }
          pw.startCloseTimer(6500);
        }
        else if (!isManual && (created > 0 || updated > 0)) {
          const autoPw = new Zotero.ProgressWindow();
          autoPw.changeHeadline(llmGenerated > 0 ? "AI 论文导读已自动生成" : "alphaXiv AI 总结已自动导入");
          autoPw.addDescription(createdTitles.slice(0, 3).join("\n"));
          autoPw.show();
          autoPw.startCloseTimer(4500);
        }

        return { total: targets.length, created, updated, llmGenerated, skipped, noSummary, errors };
      }
      finally {
        if (isManual) this._isBatchRunning = false;
      }
    }
  }

  root.AlphaXivSummaryPlugin = AlphaXivSummaryPlugin;
})(this);
