/* global Zotero, VenueTaggerCore, VenueTaggerProviders, Services, IOUtils, PathUtils, setTimeout, clearTimeout, setInterval, clearInterval */

(function (root) {
  "use strict";

  const PREF_PREFIX = "venueTagger.";
  const DEFAULT_PREFS = {
    autoCheckOnAdd: true,
    autoRecheckEnabled: true,
    recheckIntervalDays: 7,
    writeTags: true,
    writeExtra: true,
    includeYearInTag: true,
    backfillPublicationField: false,
    s2ApiKey: "",
  };

  const ADD_DEBOUNCE_MS = 3000;
  const BATCH_DELAY_MS = 350;
  const PERIODIC_POLL_MS = 6 * 3600 * 1000;
  const STARTUP_RECHECK_DELAY_MS = 25000;

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  class VenueTaggerPlugin {
    constructor({ id, version, rootURI }) {
      this.id = id;
      this.version = version;
      this.rootURI = rootURI;
      this._notifierID = null;
      this._pendingTimers = new Map();
      this._inFlightIds = new Set();
      this._registeredMenus = [];
      this._registeredColumnKey = null;
      this._recheckTimer = null;
      this._startupRecheckTimer = null;
      this._isBatchRunning = false;
      this._state = null;
    }

    static create(opts) {
      return new VenueTaggerPlugin(opts);
    }

    getPref(key) {
      const val = Zotero.Prefs.get(PREF_PREFIX + key, true);
      return val === undefined ? DEFAULT_PREFS[key] : val;
    }

    setPref(key, value) {
      Zotero.Prefs.set(PREF_PREFIX + key, value, true);
    }

    _initDefaultPrefs() {
      for (const [key, defVal] of Object.entries(DEFAULT_PREFS)) {
        if (Zotero.Prefs.get(PREF_PREFIX + key, true) === undefined) {
          Zotero.Prefs.set(PREF_PREFIX + key, defVal, true);
        }
      }
    }

    _attachFTLToWindow(win) {
      try {
        win?.MozXULElement?.insertFTLIfNeeded?.("venue-tagger.ftl");
      }
      catch (e) {
        Zotero.logError(e);
      }
    }

    _getStateFilePath() {
      return PathUtils.join(Zotero.Profile.dir, "venue-tagger-state.json");
    }

    async _loadState() {
      if (this._state) return this._state;
      const path = this._getStateFilePath();
      try {
        if (await IOUtils.exists(path)) {
          const raw = await IOUtils.readUTF8(path);
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === "object") {
            this._state = {
              lastSweepAt: Number(parsed.lastSweepAt) || 0,
              items: parsed.items && typeof parsed.items === "object" ? parsed.items : {},
            };
            return this._state;
          }
        }
      }
      catch {}
      this._state = { lastSweepAt: 0, items: {} };
      return this._state;
    }

    async _saveState() {
      if (!this._state) return;
      try {
        await IOUtils.writeUTF8(this._getStateFilePath(), JSON.stringify(this._state, null, 2));
      }
      catch (e) {
        Zotero.logError(e);
      }
    }

    async startup() {
      this._initDefaultPrefs();
      await this._loadState();

      for (const win of Zotero.getMainWindows()) {
        this._attachFTLToWindow(win);
      }

      this._registerColumn();
      this._registerMenus();
      await this._registerPrefPane();
      this._registerNotifier();
      this._schedulePeriodicRecheck();
      Zotero.debug(`[Venue Tagger] v${this.version} started`);
      await this._maybeRunSelftest();
    }

    async _maybeRunSelftest() {
      const outPath = typeof Services !== "undefined" && Services.env.get("ZOTERO_VENUE_SELFTEST");
      if (!outPath) return;
      const report = {
        ok: false,
        version: this.version,
        columnRegistered: Boolean(this._registeredColumnKey),
        prefPaneRegistered: false,
        menus: {},
        items: [],
      };
      try {
        const win = Zotero.getMainWindows()[0];
        const rawKeys = Services.env.get("ZOTERO_SELFTEST_ITEMS") || "";
        const keys = rawKeys.split(",").map((k) => k.trim()).filter(Boolean);
        const loadedItems = [];
        for (const key of keys) {
          const it = Zotero.Items.getByLibraryAndKey(Zotero.Libraries.userLibraryID, key);
          if (it) loadedItems.push(it);
        }

        if (win) {
          const doc = win.document;
          const itemPopup = doc.getElementById("zotero-itemmenu");
          if (itemPopup && loadedItems.length > 0) {
            Zotero.MenuManager.updateMenuPopup(itemPopup, "main/library/item", {
              getContext: () => ({ items: [loadedItems[0]], collectionTreeRows: [] }),
            });
          }
          const collPopup = doc.getElementById("zotero-collectionmenu");
          if (collPopup) {
            Zotero.MenuManager.updateMenuPopup(collPopup, "main/library/collection", {
              getContext: () => ({
                collectionTreeRows: [{ isCollection: () => false, isLibrary: () => true, isSearch: () => false }],
              }),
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
              .filter((el) => (el.dataset.l10nId || "").startsWith("venue-tagger-"))
              .map((el) => ({
                l10nId: el.dataset.l10nId || "",
                label: el.getAttribute("label") || el.label || "",
                hidden: Boolean(el.hidden),
              }));
          }
        }

        report.prefPaneRegistered = Zotero.PreferencePanes.pluginPanes.some((p) => p.id === "venue-tagger-prefpane");

        if (loadedItems.length > 0) {
          const forceRefresh = Services.env.get("ZOTERO_SELFTEST_FORCE") === "1";
          report.batchSummary = await this.checkItems(loadedItems, { source: "auto", forceRefresh });
          for (const it of loadedItems) {
            const extra = it.getField("extra", false, true) || "";
            report.items.push({
              key: it.key,
              title: it.getField("title", false, true) || "",
              extraVenue: VenueTaggerCore.readVenueFromExtra(extra),
              columnDisplay: this._getColumnDisplay(it),
              tags: it.getTags().map((t) => t.tag),
            });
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

      if (this._startupRecheckTimer) {
        clearTimeout(this._startupRecheckTimer);
        this._startupRecheckTimer = null;
      }
      if (this._recheckTimer) {
        clearInterval(this._recheckTimer);
        this._recheckTimer = null;
      }

      if (this._registeredColumnKey && Zotero.ItemTreeManager?.unregisterColumn) {
        try {
          Zotero.ItemTreeManager.unregisterColumn(this._registeredColumnKey);
        }
        catch (e) {
          Zotero.logError(e);
        }
        this._registeredColumnKey = null;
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
      Zotero.debug("[Venue Tagger] shutdown complete");
    }

    _getColumnDisplay(item) {
      if (!item || !item.isRegularItem || !item.isRegularItem() || item.deleted) {
        return "";
      }
      const extra = item.getField("extra", false, true) || "";
      const fromExtra = VenueTaggerCore.readVenueFromExtra(extra);
      if (fromExtra) return fromExtra;

      const dateText = item.getField("date", false, true) || "";
      const yMatch = dateText.match(/\b(199\d|20[0-3]\d)\b/);
      const yHint = yMatch ? Number(yMatch[1]) : null;
      const includeYear = Boolean(this.getPref("includeYearInTag"));

      for (const fName of ["conferenceName", "proceedingsTitle", "publicationTitle"]) {
        let val = "";
        try {
          val = item.getField(fName, false, true) || "";
        }
        catch {}
        const norm = VenueTaggerCore.normalizeVenueName(val, yHint);
        if (norm && norm.status === "formal") {
          return VenueTaggerCore.formatVenueDisplay(norm, { includeYear });
        }
      }
      return "";
    }

    _registerColumn() {
      if (!Zotero.ItemTreeManager?.registerColumn) return;
      try {
        const isZh = typeof Zotero.locale === "string" && Zotero.locale.toLowerCase().startsWith("zh");
        this._registeredColumnKey = Zotero.ItemTreeManager.registerColumn({
          dataKey: "venue",
          label: isZh ? "会议/期刊" : "Venue",
          pluginID: this.id,
          enabledTreeIDs: ["main"],
          flex: 1,
          minWidth: 70,
          zoteroPersist: ["width", "hidden", "sortDirection"],
          dataProvider: (item) => this._getColumnDisplay(item),
        });
      }
      catch (e) {
        Zotero.logError(e);
      }
    }

    async _registerPrefPane() {
      try {
        await Zotero.PreferencePanes.register({
          pluginID: this.id,
          id: "venue-tagger-prefpane",
          label: "Venue Tagger",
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
      };

      register("venue-tagger-item-menu", "main/library/item", [
        {
          menuType: "menuitem",
          l10nID: "venue-tagger-menu-check-items",
          icon: iconURI,
          onShowing: (_ev, context) => {
            context.setVisible(this._filterRegularItems(context.items).length > 0);
          },
          onCommand: (_ev, context) => {
            this.checkItems(context.items, { source: "manual", forceRefresh: false });
          },
        },
        {
          menuType: "menuitem",
          l10nID: "venue-tagger-menu-refresh-items",
          icon: iconURI,
          onShowing: (_ev, context) => {
            context.setVisible(this._filterRegularItems(context.items).length > 0);
          },
          onCommand: (_ev, context) => {
            this.checkItems(context.items, { source: "manual", forceRefresh: true });
          },
        },
      ]);

      register("venue-tagger-collection-menu", "main/library/collection", [
        {
          menuType: "menuitem",
          l10nID: "venue-tagger-menu-check-collection",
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

      register("venue-tagger-tools-menu", "main/menubar/tools", [
        {
          menuType: "menuitem",
          l10nID: "venue-tagger-menu-check-all",
          icon: iconURI,
          onCommand: () => {
            this.checkAllInLibrary({ source: "manual", onlyPending: true });
          },
        },
      ]);
    }

    _registerNotifier() {
      const observer = {
        notify: async (event, type, ids) => {
          if (type !== "item" || event !== "add") return;
          if (!this.getPref("autoCheckOnAdd")) return;
          for (const id of ids) {
            try {
              const added = Zotero.Items.get(id) || (await Zotero.Items.getAsync(id));
              if (!added || added.deleted) continue;
              const targetId = added.isAttachment && added.isAttachment() ? added.parentID : added.id;
              if (targetId) {
                this._scheduleAutoCheckForItemId(targetId);
              }
            }
            catch (e) {
              Zotero.logError(e);
            }
          }
        },
      };
      this._notifierID = Zotero.Notifier.registerObserver(observer, ["item"], "venue-tagger-observer");
    }

    _scheduleAutoCheckForItemId(itemID) {
      if (this._pendingTimers.has(itemID)) {
        clearTimeout(this._pendingTimers.get(itemID));
      }
      const timer = setTimeout(async () => {
        this._pendingTimers.delete(itemID);
        if (!this.getPref("autoCheckOnAdd")) return;
        try {
          const item = await Zotero.Items.getAsync(itemID);
          if (!item || !item.isRegularItem || !item.isRegularItem() || item.deleted) return;
          await this.checkItems([item], { source: "auto", forceRefresh: false });
        }
        catch (e) {
          Zotero.logError(e);
        }
      }, ADD_DEBOUNCE_MS);
      this._pendingTimers.set(itemID, timer);
    }

    _schedulePeriodicRecheck() {
      this._startupRecheckTimer = setTimeout(() => {
        this.maybeRunPeriodicRecheck().catch((e) => Zotero.logError(e));
      }, STARTUP_RECHECK_DELAY_MS);
      this._recheckTimer = setInterval(() => {
        this.maybeRunPeriodicRecheck().catch((e) => Zotero.logError(e));
      }, PERIODIC_POLL_MS);
    }

    async maybeRunPeriodicRecheck() {
      if (!this.getPref("autoRecheckEnabled")) return null;
      const state = await this._loadState();
      const days = Math.max(1, Number(this.getPref("recheckIntervalDays")) || 7);
      const intervalMs = days * 86400 * 1000;
      const now = Date.now();
      if (state.lastSweepAt && now - state.lastSweepAt < intervalMs) {
        return { skipped: true };
      }
      state.lastSweepAt = now;
      await this._saveState();
      return this.checkAllInLibrary({ source: "periodic", onlyPending: true });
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
        itemType: item.itemType,
        title: safeGet("title"),
        DOI: safeGet("DOI"),
        archiveID: safeGet("archiveID"),
        url: safeGet("url"),
        extra: safeGet("extra"),
        date: safeGet("date"),
        publicationTitle: safeGet("publicationTitle"),
        proceedingsTitle: safeGet("proceedingsTitle"),
        conferenceName: safeGet("conferenceName"),
      };
    }

    _filterRegularItems(items) {
      if (!Array.isArray(items)) return [];
      const seen = new Set();
      const matched = [];
      for (const item of items) {
        if (!item || !item.isRegularItem || !item.isRegularItem() || item.deleted) continue;
        // Skip standalone web notes/pages without academic metadata unless checked manually
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        matched.push(item);
      }
      return matched;
    }

    async _applyVenueResult(item, fields, result, prevVenue) {
      const includeYear = Boolean(this.getPref("includeYearInTag"));
      const writeTags = Boolean(this.getPref("writeTags"));
      const writeExtra = Boolean(this.getPref("writeExtra"));
      const backfill = Boolean(this.getPref("backfillPublicationField"));

      const display = VenueTaggerCore.formatVenueDisplay(result, { includeYear });
      let changed = false;

      if (writeExtra) {
        const nextExtra = VenueTaggerCore.upsertVenueInExtra(fields.extra, display);
        if (nextExtra !== fields.extra) {
          item.setField("extra", nextExtra);
          changed = true;
        }
      }

      if (backfill && result.status === "formal") {
        const targetField =
          fields.itemType === "conferencePaper"
            ? fields.proceedingsTitle !== undefined ? "proceedingsTitle" : "conferenceName"
            : "publicationTitle";
        let currentFieldVal = "";
        try {
          currentFieldVal = item.getField(targetField, false, true) || "";
        }
        catch {}
        if (!currentFieldVal.trim() || VenueTaggerCore.isPreprintVenue(currentFieldVal)) {
          try {
            item.setField(targetField, display);
            changed = true;
          }
          catch {}
        }
      }

      if (writeTags) {
        const existingTags = item.getTags().map((t) => t.tag);
        const { tagsToAdd, tagsToRemove } = VenueTaggerCore.computeTagUpdates(existingTags, {
          prevVenue,
          newVenue: display,
        });
        for (const t of tagsToRemove) {
          item.removeTag(t);
          changed = true;
        }
        for (const t of tagsToAdd) {
          item.addTag(t);
          changed = true;
        }
      }

      if (changed) {
        await item.saveTx();
      }
      return { display, changed };
    }

    async _processItem(item, { source = "manual", forceRefresh = false } = {}) {
      if (this._inFlightIds.has(item.id)) return { outcome: "skipped" };
      this._inFlightIds.add(item.id);

      try {
        const state = await this._loadState();
        const fields = this._extractItemFields(item);
        const extraVenue = VenueTaggerCore.readVenueFromExtra(fields.extra);
        const cached = state.items[item.key] || null;
        const currentStatus = extraVenue
          ? VenueTaggerCore.classifyStatusFromDisplay(extraVenue)
          : cached ? cached.status : "unchecked";

        if (!forceRefresh) {
          if (currentStatus === "formal") {
            return { outcome: "skipped_formal", display: extraVenue || (cached && cached.venue) };
          }
          if (source === "periodic") {
            const days = Math.max(1, Number(this.getPref("recheckIntervalDays")) || 7);
            if (cached && cached.checkedAt && Date.now() - cached.checkedAt < days * 86400 * 1000) {
              return { outcome: "skipped_recent" };
            }
          }
          if (source === "auto" && extraVenue) {
            return { outcome: "skipped_existing", display: extraVenue };
          }
        }

        const prevStatus = currentStatus;
        const prevVenue = extraVenue || (cached && cached.venue) || "";

        const resolved = await VenueTaggerProviders.resolveVenue({
          fields,
          s2ApiKey: String(this.getPref("s2ApiKey") || "").trim(),
          version: this.version,
        });

        const { display } = await this._applyVenueResult(item, fields, resolved, prevVenue);

        state.items[item.key] = {
          venue: display,
          status: resolved.status,
          source: resolved.source,
          checkedAt: Date.now(),
        };

        const upgraded = prevStatus !== "formal" && resolved.status === "formal";
        return {
          outcome: upgraded ? "upgraded" : resolved.status,
          status: resolved.status,
          source: resolved.source,
          display,
          upgraded,
        };
      }
      finally {
        this._inFlightIds.delete(item.id);
      }
    }

    async checkCollectionRows(rows) {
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

      return this.checkItems(items, { source: "manual", forceRefresh: false });
    }

    async checkAllInLibrary({ source = "manual", onlyPending = true } = {}) {
      const libraryID = Zotero.Libraries.userLibraryID;
      const all = await Zotero.Items.getAll(libraryID, true, false, false);
      let targets = this._filterRegularItems(all);
      if (onlyPending) {
        targets = targets.filter((it) => {
          const extraVenue = VenueTaggerCore.readVenueFromExtra(it.getField("extra", false, true) || "");
          if (extraVenue && VenueTaggerCore.classifyStatusFromDisplay(extraVenue) === "formal") {
            return false;
          }
          return true;
        });
      }
      return this.checkItems(targets, { source, forceRefresh: false });
    }

    async checkItems(rawItems, { source = "manual", forceRefresh = false } = {}) {
      const isManual = source === "manual";
      if (isManual && this._isBatchRunning) {
        const busyPw = new Zotero.ProgressWindow();
        busyPw.changeHeadline("Venue Tagger");
        busyPw.addDescription("已有会议/期刊检测任务正在运行，请稍候。");
        busyPw.show();
        busyPw.startCloseTimer(3000);
        return null;
      }

      const targets = this._filterRegularItems(rawItems);
      if (targets.length === 0) {
        if (isManual) {
          const emptyPw = new Zotero.ProgressWindow();
          emptyPw.changeHeadline("Venue Tagger");
          emptyPw.addDescription("未找到需要检测的论文条目。");
          emptyPw.show();
          emptyPw.startCloseTimer(3000);
        }
        return { total: 0, formal: 0, preprint: 0, unknown: 0, upgraded: 0, skipped: 0, errors: 0 };
      }

      if (isManual) this._isBatchRunning = true;
      let pw = null;
      let progressItem = null;

      try {
        if (isManual) {
          pw = new Zotero.ProgressWindow();
          pw.changeHeadline("Venue Tagger");
          progressItem = new pw.ItemProgress("search", `正在识别 ${targets.length} 篇论文的会议/期刊…`);
          pw.show();
        }

        let formal = 0;
        let preprint = 0;
        let unknown = 0;
        let upgraded = 0;
        let skipped = 0;
        let errors = 0;
        const upgradedLines = [];

        for (let i = 0; i < targets.length; i++) {
          if (i > 0 && targets.length > 1) {
            await sleep(BATCH_DELAY_MS);
          }
          const item = targets[i];
          const title = item.getField("title", false, true) || item.key;
          if (progressItem) {
            progressItem.setProgress(Math.round(((i + 1) / targets.length) * 100));
            progressItem.setText(`(${i + 1}/${targets.length}) ${title}`);
          }
          try {
            const res = await this._processItem(item, { source, forceRefresh });
            if (res.outcome && res.outcome.startsWith("skipped")) {
              skipped++;
            }
            else if (res.upgraded) {
              upgraded++;
              formal++;
              upgradedLines.push(`${title} → ${res.display}`);
            }
            else if (res.status === "formal") {
              formal++;
            }
            else if (res.status === "preprint") {
              preprint++;
            }
            else if (res.status === "unknown") {
              unknown++;
            }
          }
          catch (err) {
            errors++;
            Zotero.logError(err);
          }
        }

        await this._saveState();

        const summary =
          `正式会议/期刊: ${formal}` +
          (upgraded ? ` (新中稿升级: ${upgraded})` : "") +
          ` | 预印本(arXiv等): ${preprint} | Unknown: ${unknown}` +
          (skipped ? ` | 跳过: ${skipped}` : "") +
          (errors ? ` | 失败: ${errors}` : "");

        if (isManual && pw && progressItem) {
          progressItem.setProgress(100);
          progressItem.setText(summary);
          if (upgradedLines.length > 0) {
            pw.addDescription(upgradedLines.slice(0, 5).join("\n"));
          }
          pw.startCloseTimer(6000);
        }
        else if (!isManual && upgradedLines.length > 0) {
          const autoPw = new Zotero.ProgressWindow();
          autoPw.changeHeadline("发现新中稿会议/期刊论文");
          autoPw.addDescription(
            upgradedLines.slice(0, 4).join("\n") +
              (upgradedLines.length > 4 ? `\n…等共 ${upgradedLines.length} 篇` : "")
          );
          autoPw.show();
          autoPw.startCloseTimer(5000);
        }

        return { total: targets.length, formal, preprint, unknown, upgraded, skipped, errors };
      }
      finally {
        if (isManual) this._isBatchRunning = false;
      }
    }
  }

  root.VenueTaggerPlugin = VenueTaggerPlugin;
})(this);
