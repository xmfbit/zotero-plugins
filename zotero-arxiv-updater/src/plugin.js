/* global Zotero, ArxivUpdaterCore, setTimeout, clearTimeout, setInterval, clearInterval */

(function (root) {
  "use strict";

  const PREF_PREFIX = "arxivUpdater.";
  const DEFAULT_PREFS = {
    autoCheckEnabled: true,
    autoCheckIntervalHours: 24,
    keepOldVersions: true,
    syncDateForSynced: true,
    updateTitleAndAbstract: false,
    addUpdatedTag: false,
    lastAutoCheckTime: "0",
  };

  const ARXIV_BATCH_SIZE = 25;
  const ARXIV_BATCH_DELAY_MS = 3000;
  const STARTUP_CHECK_DELAY_MS = 15000;
  const HOURLY_TICK_MS = 3600 * 1000;

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  class ArxivUpdaterPlugin {
    constructor({ id, version, rootURI }) {
      this.id = id;
      this.version = version;
      this.rootURI = rootURI;
      this._registeredMenus = [];
      this._prefPaneID = null;
      this._startupTimer = null;
      this._intervalTimer = null;
      this._isChecking = false;
    }

    static create(opts) {
      return new ArxivUpdaterPlugin(opts);
    }

    getPref(key) {
      const val = Zotero.Prefs.get(PREF_PREFIX + key, true);
      if (val === undefined) {
        return DEFAULT_PREFS[key];
      }
      return val;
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
          win.MozXULElement.insertFTLIfNeeded("arxiv-updater.ftl");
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
      this._scheduleAutoChecks();
      Zotero.debug(`[arXiv Updater] v${this.version} started`);
      await this._maybeRunSelftest();
    }

    async _maybeRunSelftest() {
      const outPath = typeof Services !== "undefined" && Services.env.get("ZOTERO_ARXIV_UPDATER_SELFTEST");
      if (!outPath) return;
      const report = { ok: false, version: this.version, menus: {}, prefPaneRegistered: false, itemCheck: null };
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
              .filter((el) => (el.dataset.l10nId || "").startsWith("arxiv-updater-"))
              .map((el) => ({
                l10nId: el.dataset.l10nId || "",
                label: el.getAttribute("label") || el.label || "",
                hidden: Boolean(el.hidden),
              }));
          }
        }
        report.prefPaneRegistered = Zotero.PreferencePanes.pluginPanes.some((p) => p.id === "arxiv-updater-prefpane");
        if (testItem) {
          report.itemCheck = await this.checkItems([testItem], { source: "auto", forceDownload: false });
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
      if (this._startupTimer) {
        clearTimeout(this._startupTimer);
        this._startupTimer = null;
      }
      if (this._intervalTimer) {
        clearInterval(this._intervalTimer);
        this._intervalTimer = null;
      }
      for (const menuID of this._registeredMenus) {
        try {
          Zotero.MenuManager.unregisterMenu(menuID);
        }
        catch (e) {
          Zotero.logError(e);
        }
      }
      this._registeredMenus = [];
      Zotero.debug("[arXiv Updater] shutdown complete");
    }

    async _registerPrefPane() {
      try {
        this._prefPaneID = await Zotero.PreferencePanes.register({
          pluginID: this.id,
          id: "arxiv-updater-prefpane",
          label: "arXiv Updater",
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
          Zotero.warn(`[arXiv Updater] Failed to register menu ${menuID}`);
        }
      };

      // Item context menu: Check & Force Download
      register("arxiv-updater-item-menu", "main/library/item", [
        {
          menuType: "menuitem",
          l10nID: "arxiv-updater-menu-check-items",
          icon: iconURI,
          onShowing: (_ev, context) => {
            const hasArxiv = this._filterArxivItems(context.items).length > 0;
            context.setVisible(hasArxiv);
          },
          onCommand: (_ev, context) => {
            this.checkItems(context.items, { source: "manual", forceDownload: false });
          },
        },
        {
          menuType: "menuitem",
          l10nID: "arxiv-updater-menu-force-download",
          icon: iconURI,
          onShowing: (_ev, context) => {
            const hasArxiv = this._filterArxivItems(context.items).length > 0;
            context.setVisible(hasArxiv);
          },
          onCommand: (_ev, context) => {
            this.checkItems(context.items, { source: "manual", forceDownload: true });
          },
        },
      ]);

      // Collection context menu
      register("arxiv-updater-collection-menu", "main/library/collection", [
        {
          menuType: "menuitem",
          l10nID: "arxiv-updater-menu-check-collection",
          icon: iconURI,
          onShowing: (_ev, context) => {
            const rows = context.collectionTreeRows || [];
            const supported = rows.some((r) => r.isCollection() || r.isLibrary(true) || r.isSearch());
            context.setVisible(supported);
          },
          onCommand: (_ev, context) => {
            this.checkCollectionRows(context.collectionTreeRows || []);
          },
        },
      ]);

      // Tools menu: Check entire library
      register("arxiv-updater-tools-menu", "main/menubar/tools", [
        {
          menuType: "menuitem",
          l10nID: "arxiv-updater-menu-check-all",
          icon: iconURI,
          onCommand: () => {
            this.checkAllLibraryItems({ source: "manual" });
          },
        },
      ]);
    }

    _scheduleAutoChecks() {
      this._startupTimer = setTimeout(() => {
        this._maybeRunAutoCheck();
      }, STARTUP_CHECK_DELAY_MS);

      this._intervalTimer = setInterval(() => {
        this._maybeRunAutoCheck();
      }, HOURLY_TICK_MS);
    }

    async _maybeRunAutoCheck() {
      if (!this.getPref("autoCheckEnabled") || this._isChecking) {
        return;
      }
      const intervalHours = Math.max(1, Number(this.getPref("autoCheckIntervalHours")) || 24);
      const lastCheck = Number(this.getPref("lastAutoCheckTime")) || 0;
      const elapsedMs = Date.now() - lastCheck;
      if (elapsedMs < intervalHours * 3600 * 1000) {
        return;
      }
      await this.checkAllLibraryItems({ source: "auto" });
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
        date: safeGet("date"),
        title: safeGet("title"),
        dateAdded: item.dateAdded || "",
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
        const info = ArxivUpdaterCore.extractArxivInfo(fields);
        if (info) {
          seen.add(item.id);
          matched.push({ item, fields, info });
        }
      }
      return matched;
    }

    async checkCollectionRows(rows) {
      const items = [];
      const visitedCollections = new Set();

      const collectFromCollection = (coll) => {
        if (!coll || visitedCollections.has(coll.id)) return;
        visitedCollections.add(coll.id);
        items.push(...coll.getChildItems(false));
        for (const sub of coll.getChildCollections(false)) {
          collectFromCollection(sub);
        }
      };

      for (const row of rows) {
        if (row.isLibrary(true) && row.ref) {
          const all = await Zotero.Items.getAll(row.ref.libraryID, true, false, false);
          items.push(...all);
        }
        else if (row.isCollection() && row.ref) {
          collectFromCollection(row.ref);
        }
        else if (row.isSearch() && row.ref) {
          const ids = await row.ref.search();
          const loaded = await Zotero.Items.getAsync(ids);
          items.push(...loaded);
        }
      }

      return this.checkItems(items, { source: "manual", forceDownload: false });
    }

    async checkAllLibraryItems({ source = "manual" } = {}) {
      const libraryID = Zotero.Libraries.userLibraryID;
      const items = await Zotero.Items.getAll(libraryID, true, false, false);
      return this.checkItems(items, { source, forceDownload: false });
    }

    async _fetchArxivMetadataMap(baseIds) {
      const merged = new Map();
      for (let i = 0; i < baseIds.length; i += ARXIV_BATCH_SIZE) {
        if (i > 0) {
          await sleep(ARXIV_BATCH_DELAY_MS);
        }
        const chunk = baseIds.slice(i, i + ARXIV_BATCH_SIZE);
        const url = `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(chunk.join(","))}&max_results=${chunk.length}`;
        const req = await Zotero.HTTP.request("GET", url, {
          timeout: 30000,
          headers: {
            "User-Agent": `zotero-arxiv-updater/${this.version} (Zotero Plugin)`,
          },
        });
        const parsed = ArxivUpdaterCore.parseArxivAtomXml(req.responseText);
        for (const [k, v] of parsed.entries()) {
          merged.set(k, v);
        }
      }
      return merged;
    }

    async _getPdfAttachmentsMeta(item) {
      const attIDs = item.getAttachments(false);
      if (!attIDs.length) return { attItems: [], metaList: [] };
      const attItems = await Zotero.Items.getAsync(attIDs);
      const pdfItems = attItems.filter(
        (a) => a && !a.deleted && a.attachmentContentType === "application/pdf"
      );
      const metaList = pdfItems.map((a) => ({
        id: a.id,
        title: a.getField("title") || "",
        filename: a.attachmentFilename || "",
        contentType: a.attachmentContentType || "",
        dateAdded: a.dateAdded || "",
        deleted: Boolean(a.deleted),
      }));
      return { attItems: pdfItems, metaList };
    }

    async _applyUpdateForItem(entry, remote, { forceDownload }) {
      const { item, fields, info } = entry;
      const { attItems, metaList } = await this._getPdfAttachmentsMeta(item);
      const localState = ArxivUpdaterCore.detectLocalVersionState(fields, metaList);

      const syncDateForSynced = Boolean(this.getPref("syncDateForSynced"));
      const keepOldVersions = Boolean(this.getPref("keepOldVersions"));
      const updateTitleAndAbstract = Boolean(this.getPref("updateTitleAndAbstract"));
      const addUpdatedTag = Boolean(this.getPref("addUpdatedTag"));

      const decision = ArxivUpdaterCore.decideUpdateAction(localState, remote, {
        forceDownload,
        syncDateForSynced,
      });

      if (decision.action === "skip" || decision.action === "up_to_date") {
        return { status: "up_to_date", reason: decision.reason };
      }

      if (decision.action === "download_new") {
        const attMeta = ArxivUpdaterCore.buildAttachmentMeta(
          fields.title || remote.title,
          remote.baseId,
          remote.version,
          remote.updatedDate
        );

        const newAtt = await Zotero.Attachments.importFromURL({
          libraryID: item.libraryID,
          url: remote.pdfUrl,
          parentItemID: item.id,
          title: attMeta.title,
          fileBaseName: attMeta.fileBaseName,
          contentType: "application/pdf",
        });

        if (!newAtt || newAtt.attachmentContentType !== "application/pdf") {
          if (newAtt) {
            try {
              await newAtt.eraseTx();
            }
            catch (e) {
              Zotero.logError(e);
            }
          }
          throw new Error(`Downloaded attachment for ${remote.baseId}v${remote.version} is not a PDF`);
        }

        if (keepOldVersions) {
          // If there was a single unlabeled PDF and we know its version, label it clearly alongside the new version
          if (
            attItems.length === 1 &&
            localState.knownVersion !== null &&
            localState.knownVersion < remote.version
          ) {
            const oldTitle = (attItems[0].getField("title") || "").trim();
            if (!oldTitle || /^pdf$/i.test(oldTitle) || /^full text pdf$/i.test(oldTitle)) {
              attItems[0].setField("title", `PDF (v${localState.knownVersion})`);
              await attItems[0].saveTx();
            }
          }
        }
        else {
          for (const oldAtt of attItems) {
            oldAtt.deleted = true;
            await oldAtt.saveTx();
          }
        }

        await this._updateItemMetadata(item, fields, info, remote, {
          syncDate: true,
          updateTitleAndAbstract,
          addUpdatedTag,
        });
        return { status: "downloaded", version: remote.version };
      }

      if (decision.action === "sync_metadata_only") {
        await this._updateItemMetadata(item, fields, info, remote, {
          syncDate: syncDateForSynced,
          updateTitleAndAbstract: false,
          addUpdatedTag: false,
        });
        return { status: "synced", version: remote.version };
      }

      return { status: "up_to_date" };
    }

    async _updateItemMetadata(item, fields, info, remote, { syncDate, updateTitleAndAbstract, addUpdatedTag }) {
      let dirty = false;

      if (syncDate && remote.updatedDate && ArxivUpdaterCore.normalizeDateYMD(fields.date) !== remote.updatedDate) {
        item.setField("date", remote.updatedDate);
        dirty = true;
      }

      const newExtra = ArxivUpdaterCore.mergeExtraField(
        fields.extra,
        remote.baseId,
        remote.version,
        remote.updatedDate,
        remote.primaryCategory
      );
      if (newExtra !== (fields.extra || "")) {
        item.setField("extra", newExtra);
        dirty = true;
      }

      try {
        if (Zotero.ItemFields.isValidForType("archiveID", item.itemTypeID)) {
          const targetArchiveID = `arXiv:${remote.baseId}v${remote.version}`;
          if ((fields.archiveID || "") !== targetArchiveID) {
            item.setField("archiveID", targetArchiveID);
            dirty = true;
          }
        }
      }
      catch {}

      if (updateTitleAndAbstract) {
        if (remote.title && remote.title !== fields.title) {
          item.setField("title", remote.title);
          dirty = true;
        }
        if (remote.abstract) {
          const curAbs = item.getField("abstractNote", false, true) || "";
          if (remote.abstract !== curAbs) {
            item.setField("abstractNote", remote.abstract);
            dirty = true;
          }
        }
      }

      if (addUpdatedTag) {
        item.addTag("arXiv-updated");
        dirty = true;
      }

      if (dirty) {
        await item.saveTx();
      }
    }

    async checkItems(rawItems, { source = "manual", forceDownload = false } = {}) {
      if (this._isChecking) {
        if (source === "manual") {
          const pw = new Zotero.ProgressWindow();
          pw.changeHeadline("arXiv Version Updater");
          pw.addDescription("已有检查任务正在进行中，请稍候。");
          pw.show();
          pw.startCloseTimer(3000);
        }
        return null;
      }

      this._isChecking = true;
      const isManual = source === "manual";
      let pw = null;
      let mainProgress = null;

      try {
        const targets = this._filterArxivItems(rawItems);
        if (targets.length === 0) {
          if (isManual) {
            pw = new Zotero.ProgressWindow();
            pw.changeHeadline("arXiv Version Updater");
            pw.addDescription("未找到包含 arXiv ID 的文献条目。");
            pw.show();
            pw.startCloseTimer(3500);
          }
          if (source === "auto") {
            this.setPref("lastAutoCheckTime", String(Date.now()));
          }
          return { total: 0, downloaded: 0, synced: 0, upToDate: 0, errors: 0 };
        }

        if (isManual) {
          pw = new Zotero.ProgressWindow();
          pw.changeHeadline("arXiv Version Updater");
          mainProgress = new pw.ItemProgress("attachment-pdf", `正在向 arXiv 查询 ${targets.length} 篇文献…`);
          pw.show();
        }

        const uniqueIds = Array.from(new Set(targets.map((t) => t.info.baseId)));
        const remoteMap = await this._fetchArxivMetadataMap(uniqueIds);

        let downloaded = 0;
        let synced = 0;
        let upToDate = 0;
        let errors = 0;
        const downloadedTitles = [];

        for (let idx = 0; idx < targets.length; idx++) {
          const entry = targets[idx];
          const remote = remoteMap.get(entry.info.baseId);
          if (!remote) {
            upToDate++;
            continue;
          }
          if (mainProgress) {
            mainProgress.setProgress(Math.round(((idx + 1) / targets.length) * 100));
            mainProgress.setText(`正在检查 (${idx + 1}/${targets.length}): ${entry.fields.title || entry.info.baseId}`);
          }
          try {
            const res = await this._applyUpdateForItem(entry, remote, { forceDownload });
            if (res.status === "downloaded") {
              downloaded++;
              downloadedTitles.push(`${entry.fields.title || entry.info.baseId} → v${res.version}`);
            }
            else if (res.status === "synced") {
              synced++;
            }
            else {
              upToDate++;
            }
          }
          catch (err) {
            errors++;
            Zotero.logError(err);
          }
        }

        if (source === "auto") {
          this.setPref("lastAutoCheckTime", String(Date.now()));
        }

        const summary = `新版下载: ${downloaded} | 日期/版本同步: ${synced} | 已最新: ${upToDate}` + (errors ? ` | 失败: ${errors}` : "");

        if (isManual && pw && mainProgress) {
          mainProgress.setProgress(100);
          mainProgress.setText(summary);
          if (downloadedTitles.length > 0) {
            pw.addDescription(downloadedTitles.slice(0, 5).join("\n") + (downloadedTitles.length > 5 ? `\n…等共 ${downloadedTitles.length} 篇` : ""));
          }
          pw.startCloseTimer(6500);
        }
        else if (!isManual && (downloaded > 0 || errors > 0)) {
          const autoPw = new Zotero.ProgressWindow();
          autoPw.changeHeadline("arXiv 自动更新完成");
          autoPw.addDescription(summary + (downloadedTitles.length ? "\n" + downloadedTitles.slice(0, 4).join("\n") : ""));
          autoPw.show();
          autoPw.startCloseTimer(7000);
        }

        return { total: targets.length, downloaded, synced, upToDate, errors };
      }
      catch (e) {
        Zotero.logError(e);
        if (isManual) {
          const errPw = pw || new Zotero.ProgressWindow();
          errPw.changeHeadline("arXiv 检查失败");
          errPw.addDescription(String(e && e.message ? e.message : e));
          if (!pw) errPw.show();
          errPw.startCloseTimer(6000);
        }
        return null;
      }
      finally {
        this._isChecking = false;
      }
    }
  }

  root.ArxivUpdaterPlugin = ArxivUpdaterPlugin;
})(this);
