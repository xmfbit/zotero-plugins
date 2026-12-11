/* global Zotero, AlphaXivCore, Blob, setTimeout, clearTimeout */

(function (root) {
  "use strict";

  const PREF_PREFIX = "alphaxivSummary.";
  const DEFAULT_PREFS = {
    autoFetchOnAdd: true,
    language: "zh",
    includeFullOverview: true,
    includeCitations: true,
    embedImages: true,
    fillEmptyAbstract: true,
    tagNote: true,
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
        if (testItem) {
          const forceRefresh = Services.env.get("ZOTERO_SELFTEST_FORCE") === "1";
          report.itemFetch = await this.fetchForItems([testItem], { source: "auto", forceRefresh });
          const notes = await Zotero.Items.getAsync(testItem.getNotes(false));
          const axNote = notes.find((n) => !n.deleted && AlphaXivCore.isAlphaXivNoteHtml(n.getNote()));
          if (axNote) {
            const rawHtml = axNote.getNote();
            const embeddedMatches = rawHtml.match(/<img\b[^>]*data-attachment-key=/gi) || [];
            const displayMathMatches = rawHtml.match(/<pre\b[^>]*class="math"/gi) || [];
            const inlineMathMatches = rawHtml.match(/<span\b[^>]*class="math"/gi) || [];
            const withoutMathPre = rawHtml.replace(/<pre\b[^>]*class="math"[^>]*>[\s\S]*?<\/pre>/gi, "");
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
              embeddedImgCount: embeddedMatches.length,
              resolvedDataUriCount: resolvedCount,
              hasEscapedImgTag: rawHtml.includes("&lt;img"),
              displayMathCount: displayMathMatches.length,
              inlineMathCount: inlineMathMatches.length,
              hasRawDisplayMath: withoutMathPre.includes("$$"),
            };
          }
        }
        report.ok = true;
      }
      catch (e) {
        report.error = e ? (e.stack || e.message || String(e)) : "unknown error";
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
            context.setVisible(this._filterArxivItems(context.items).length > 0);
          },
          onCommand: (_ev, context) => {
            this.fetchForItems(context.items, { source: "manual", forceRefresh: false });
          },
        },
        {
          menuType: "menuitem",
          l10nID: "alphaxiv-menu-refresh-items",
          icon: iconURI,
          onShowing: (_ev, context) => {
            context.setVisible(this._filterArxivItems(context.items).length > 0);
          },
          onCommand: (_ev, context) => {
            this.fetchForItems(context.items, { source: "manual", forceRefresh: true });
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
        notify: (event, type, ids) => {
          if (type !== "item" || event !== "add") return;
          if (!this.getPref("autoFetchOnAdd")) return;
          for (const id of ids) {
            this._scheduleAutoFetchForItemId(id);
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
          const fields = this._extractItemFields(item);
          const baseId = AlphaXivCore.extractArxivBaseId(fields);
          if (!baseId) return;
          await this.fetchForItems([item], { source: "auto", forceRefresh: false });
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

    _filterArxivItems(items) {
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
        if (baseId) {
          seen.add(item.id);
          matched.push({ item, fields, baseId });
        }
      }
      return matched;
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

    async _processEntry(entry, { forceRefresh }) {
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
        const fetched = await this._fetchFromAlphaXiv(baseId, preferredLang);

        if (fetched.status === "not_found" || fetched.status === "no_overview") {
          return { status: "no_summary" };
        }

        const includeFullOverview = Boolean(this.getPref("includeFullOverview"));
        const includeCitations = Boolean(this.getPref("includeCitations"));
        const embedImages = Boolean(this.getPref("embedImages"));
        const fillEmptyAbstract = Boolean(this.getPref("fillEmptyAbstract"));
        const tagNote = Boolean(this.getPref("tagNote"));

        const renderParams = {
          baseId,
          paperMeta: fetched.paperMeta,
          overviewData: fetched.overviewData || null,
          rawMarkdown: fetched.rawMarkdown || null,
          lang: fetched.lang,
          options: { includeFullOverview, includeCitations },
        };

        const imageUrls =
          embedImages && includeFullOverview
            ? AlphaXivCore.extractImageUrls({
                overviewData: fetched.overviewData || null,
                rawMarkdown: fetched.rawMarkdown || null,
              })
            : [];

        let outcome;
        if (existingNote) {
          const oldImageAttIds = existingNote.getAttachments(false);
          const imageMap = imageUrls.length ? await this._importNoteImages(existingNote, imageUrls) : new Map();
          const html = AlphaXivCore.renderSummaryNoteHtml({ ...renderParams, imageMap });

          existingNote.setNote(html);
          if (tagNote) {
            existingNote.addTag("alphaXiv");
          }
          await existingNote.saveTx();

          if (imageMap.size > 0 && oldImageAttIds.length > 0) {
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
          outcome = "updated";
        }
        else {
          const note = new Zotero.Item("note");
          note.libraryID = item.libraryID;
          note.parentID = item.id;
          note.setNote(AlphaXivCore.renderSummaryNoteHtml(renderParams));
          if (tagNote) {
            note.addTag("alphaXiv");
          }
          await note.saveTx();

          if (imageUrls.length) {
            const imageMap = await this._importNoteImages(note, imageUrls);
            if (imageMap.size > 0) {
              note.setNote(AlphaXivCore.renderSummaryNoteHtml({ ...renderParams, imageMap }));
              await note.saveTx();
            }
          }
          outcome = "created";
        }

        if (fillEmptyAbstract && !fields.abstractNote.trim()) {
          const abs = AlphaXivCore.pickAbstractForItem(fetched.paperMeta, fetched.overviewData);
          if (abs) {
            item.setField("abstractNote", abs);
            await item.saveTx();
          }
        }

        return { status: outcome, lang: fetched.lang };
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

      return this.fetchForItems(items, { source: "manual", forceRefresh: false });
    }

    async fetchAllMissingInLibrary({ source = "manual" } = {}) {
      const libraryID = Zotero.Libraries.userLibraryID;
      const items = await Zotero.Items.getAll(libraryID, true, false, false);
      return this.fetchForItems(items, { source, forceRefresh: false });
    }

    async fetchForItems(rawItems, { source = "manual", forceRefresh = false } = {}) {
      const isManual = source === "manual";
      if (isManual && this._isBatchRunning) {
        const busyPw = new Zotero.ProgressWindow();
        busyPw.changeHeadline("alphaXiv AI Summary");
        busyPw.addDescription("已有批量获取任务正在运行，请稍候。");
        busyPw.show();
        busyPw.startCloseTimer(3000);
        return null;
      }

      const targets = this._filterArxivItems(rawItems);
      if (targets.length === 0) {
        if (isManual) {
          const emptyPw = new Zotero.ProgressWindow();
          emptyPw.changeHeadline("alphaXiv AI Summary");
          emptyPw.addDescription("未找到包含 arXiv ID 的文献条目。");
          emptyPw.show();
          emptyPw.startCloseTimer(3500);
        }
        return { total: 0, created: 0, updated: 0, skipped: 0, noSummary: 0, errors: 0 };
      }

      if (isManual) this._isBatchRunning = true;
      let pw = null;
      let progressItem = null;

      try {
        if (isManual) {
          pw = new Zotero.ProgressWindow();
          pw.changeHeadline("alphaXiv AI Summary");
          progressItem = new pw.ItemProgress("note", `正在从 alphaXiv 获取 ${targets.length} 篇论文的 AI 总结…`);
          pw.show();
        }

        let created = 0;
        let updated = 0;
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
            progressItem.setText(`(${i + 1}/${targets.length}) ${entry.fields.title || entry.baseId}`);
          }
          try {
            const res = await this._processEntry(entry, { forceRefresh });
            if (res.status === "created") {
              created++;
              createdTitles.push(entry.fields.title || entry.baseId);
            }
            else if (res.status === "updated") {
              updated++;
              createdTitles.push(entry.fields.title || entry.baseId);
            }
            else if (res.status === "already_exists" || res.status === "skipped") {
              skipped++;
            }
            else if (res.status === "no_summary") {
              noSummary++;
            }
          }
          catch (err) {
            errors++;
            Zotero.logError(err);
          }
        }

        const summary =
          `新增总结: ${created} | 更新: ${updated} | 已有跳过: ${skipped} | 暂无总结: ${noSummary}` +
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
          autoPw.changeHeadline("alphaXiv AI 总结已自动导入");
          autoPw.addDescription(createdTitles.slice(0, 3).join("\n"));
          autoPw.show();
          autoPw.startCloseTimer(4500);
        }

        return { total: targets.length, created, updated, skipped, noSummary, errors };
      }
      finally {
        if (isManual) this._isBatchRunning = false;
      }
    }
  }

  root.AlphaXivSummaryPlugin = AlphaXivSummaryPlugin;
})(this);
