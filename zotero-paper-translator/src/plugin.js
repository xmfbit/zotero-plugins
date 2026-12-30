/* global Zotero, PaperTranslatorCore, PaperTranslatorRunner, IOUtils, PathUtils */

(function (root) {
  "use strict";

  const { PREF_PREFIX, ALPHAXIV_PREF_PREFIX, DEFAULT_PREFS } = PaperTranslatorCore;

  class PaperTranslatorPlugin {
    constructor({ id, version, rootURI }) {
      this.id = id;
      this.version = version;
      this.rootURI = rootURI;
      this._registeredMenus = [];
      this._inFlightIds = new Set();
      this._isRunningQueue = false;
    }

    static create(opts) {
      return new PaperTranslatorPlugin(opts);
    }

    getPref(key) {
      const val = Zotero.Prefs.get(PREF_PREFIX + key, true);
      return val === undefined ? DEFAULT_PREFS[key] : val;
    }

    setPref(key, value) {
      Zotero.Prefs.set(PREF_PREFIX + key, value, true);
    }

    _getAlphaXivFallbackPrefs() {
      const keys = ["geminiApiKey", "geminiBaseUrl", "openaiApiKey", "openaiBaseUrl"];
      const res = {};
      for (const k of keys) {
        const val = Zotero.Prefs.get(ALPHAXIV_PREF_PREFIX + k, true);
        if (val !== undefined) {
          res[k] = val;
        }
      }
      return res;
    }

    _initDefaultPrefs() {
      for (const [k, defVal] of Object.entries(DEFAULT_PREFS)) {
        if (Zotero.Prefs.get(PREF_PREFIX + k, true) === undefined) {
          Zotero.Prefs.set(PREF_PREFIX + k, defVal, true);
        }
      }
    }

    getResolvedProviderConfig() {
      const ownPrefs = {};
      for (const k of Object.keys(DEFAULT_PREFS)) {
        ownPrefs[k] = this.getPref(k);
      }
      return PaperTranslatorCore.resolveProviderConfig(ownPrefs, this._getAlphaXivFallbackPrefs());
    }

    _attachFTLToWindow(win) {
      try {
        if (win && win.MozXULElement && typeof win.MozXULElement.insertFTLIfNeeded === "function") {
          win.MozXULElement.insertFTLIfNeeded("paper-translator.ftl");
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
      Zotero.debug(`[Paper Translator] v${this.version} started`);
    }

    onMainWindowLoad(win) {
      this._attachFTLToWindow(win);
    }

    onMainWindowUnload() {}

    async shutdown() {
      for (const menuID of this._registeredMenus) {
        try {
          Zotero.MenuManager.unregisterMenu(menuID);
        }
        catch (e) {
          Zotero.logError(e);
        }
      }
      this._registeredMenus = [];
      Zotero.debug("[Paper Translator] shutdown complete");
    }

    async _registerPrefPane() {
      try {
        await Zotero.PreferencePanes.register({
          pluginID: this.id,
          id: "paper-translator-prefpane",
          label: "Paper PDF Translator",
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
          Zotero.warn(`[Paper Translator] Failed to register menu ${menuID}`);
        }
      };

      register("paper-translator-item-menu", "main/library/item", [
        {
          menuType: "menuitem",
          l10nID: "paper-translator-menu-translate-mono",
          icon: iconURI,
          onShowing: (_ev, context) => {
            context.setVisible(this._hasTranslatablePdf(context.items));
          },
          onCommand: (_ev, context) => {
            this.translateItems(context.items, { outputMode: "mono", force: false });
          },
        },
        {
          menuType: "menuitem",
          l10nID: "paper-translator-menu-translate-dual",
          icon: iconURI,
          onShowing: (_ev, context) => {
            context.setVisible(this._hasTranslatablePdf(context.items));
          },
          onCommand: (_ev, context) => {
            this.translateItems(context.items, { outputMode: "dual", force: false });
          },
        },
      ]);

      register("paper-translator-tools-menu", "main/menubar/tools", [
        {
          menuType: "menuitem",
          l10nID: "paper-translator-menu-check-env",
          icon: iconURI,
          onCommand: () => {
            this.showEnvironmentCheckPopup();
          },
        },
      ]);
    }

    _isPdfAttachment(item) {
      if (!item || item.deleted || !item.isAttachment || !item.isAttachment()) return false;
      if (item.attachmentContentType === "application/pdf") return true;
      const title = item.getField ? String(item.getField("title") || "") : "";
      return /\.pdf$/i.test(title);
    }

    _hasTranslatablePdf(items) {
      if (!Array.isArray(items) || items.length === 0) return false;
      for (const item of items) {
        if (!item || item.deleted) continue;
        if (this._isPdfAttachment(item)) return true;
        if (item.isRegularItem && item.isRegularItem() && item.getAttachments) {
          const attIds = item.getAttachments(false);
          for (const attId of attIds) {
            const att = Zotero.Items.get(attId);
            if (this._isPdfAttachment(att)) {
              return true;
            }
          }
        }
      }
      return false;
    }

    async _resolveJobTarget(rawItem) {
      if (!rawItem || rawItem.deleted) return null;

      if (this._isPdfAttachment(rawItem)) {
        const path = await rawItem.getFilePathAsync();
        if (!path || !(await IOUtils.exists(path))) return null;
        const parentItem = rawItem.parentID ? await Zotero.Items.getAsync(rawItem.parentID) : null;
        return {
          keyItemId: parentItem ? parentItem.id : rawItem.id,
          parentItem,
          sourceAttachment: rawItem,
          sourcePath: path,
          libraryID: parentItem ? parentItem.libraryID : rawItem.libraryID,
          displayTitle:
            (parentItem && parentItem.getField("title")) ||
            rawItem.getField("title") ||
            PathUtils.filename(path),
        };
      }

      if (rawItem.isRegularItem && rawItem.isRegularItem()) {
        const attIds = rawItem.getAttachments(false);
        if (!attIds.length) return null;
        const atts = await Zotero.Items.getAsync(attIds);

        let fallbackAtt = null;
        let fallbackPath = null;
        for (const att of atts) {
          if (!this._isPdfAttachment(att)) continue;
          let path = null;
          try {
            path = await att.getFilePathAsync();
          }
          catch {}
          if (!path || !(await IOUtils.exists(path))) continue;

          const attTitle = String(att.getField("title") || "");
          const fileName = PathUtils.filename(path);
          if (!PaperTranslatorCore.isTranslatedPdfName(attTitle) && !PaperTranslatorCore.isTranslatedPdfName(fileName)) {
            return {
              keyItemId: rawItem.id,
              parentItem: rawItem,
              sourceAttachment: att,
              sourcePath: path,
              libraryID: rawItem.libraryID,
              displayTitle: rawItem.getField("title") || attTitle || fileName,
            };
          }
          if (!fallbackAtt) {
            fallbackAtt = att;
            fallbackPath = path;
          }
        }

        if (fallbackAtt && fallbackPath) {
          return {
            keyItemId: rawItem.id,
            parentItem: rawItem,
            sourceAttachment: fallbackAtt,
            sourcePath: fallbackPath,
            libraryID: rawItem.libraryID,
            displayTitle: rawItem.getField("title") || fallbackAtt.getField("title") || PathUtils.filename(fallbackPath),
          };
        }
      }

      return null;
    }

    async _hasExistingTranslation(parentItem, variant) {
      if (!parentItem || !parentItem.getAttachments) return false;
      const attIds = parentItem.getAttachments(false);
      if (!attIds.length) return false;
      const atts = await Zotero.Items.getAsync(attIds);
      const tagRe = variant === "dual" ? /\[ZH-EN\]/i : /\[ZH\]/i;
      for (const att of atts) {
        if (!this._isPdfAttachment(att)) continue;
        const title = String(att.getField("title") || "");
        if (tagRe.test(title)) return true;
        try {
          const p = await att.getFilePathAsync();
          if (p && tagRe.test(PathUtils.filename(p))) return true;
        }
        catch {}
      }
      return false;
    }

    async runEnvironmentCheck() {
      const configuredPath = this.getPref("babeldocPath");
      const envRes = await PaperTranslatorRunner.checkEnvironment(configuredPath);
      const providerCfg = this.getResolvedProviderConfig();
      return {
        ...envRes,
        provider: providerCfg.provider,
        model: providerCfg.model,
        baseUrl: providerCfg.baseUrl,
        hasApiKey: Boolean(providerCfg.apiKey),
        keySource: providerCfg.keySource,
      };
    }

    async showEnvironmentCheckPopup() {
      const res = await this.runEnvironmentCheck();
      const pw = new Zotero.ProgressWindow();
      pw.changeHeadline("Paper PDF Translator");
      if (res.ok) {
        pw.addDescription(`引擎就绪: ${res.version} (${res.binaryPath})`);
      }
      else {
        pw.addDescription(`引擎异常: ${res.error}`);
      }
      const keyDesc = res.hasApiKey
        ? `已配置 (${res.keySource === "alphaxivSummary" ? "复用 alphaXiv Key" : "插件配置"})`
        : "未配置 API Key（请到设置中填写）";
      pw.addDescription(`模型: ${res.provider} / ${res.model} · Key: ${keyDesc}`);
      pw.show();
      pw.startCloseTimer(6000);
      return res;
    }

    async translateItems(rawItems, { outputMode, force = false } = {}) {
      if (this._isRunningQueue) {
        const busyPw = new Zotero.ProgressWindow();
        busyPw.changeHeadline("Paper PDF Translator");
        busyPw.addDescription("已有 PDF 翻译任务正在进行中，请稍候。");
        busyPw.show();
        busyPw.startCloseTimer(3500);
        return null;
      }

      this._isRunningQueue = true;
      const pw = new Zotero.ProgressWindow();
      pw.changeHeadline("Paper PDF Translator");

      try {
        const envCheck = await PaperTranslatorRunner.checkEnvironment(this.getPref("babeldocPath"));
        if (!envCheck.ok || !envCheck.binaryPath) {
          pw.addDescription(envCheck.error || "未检测到 babeldoc，请运行 uv tool install --python 3.12 BabelDOC");
          pw.show();
          pw.startCloseTimer(8000);
          return { total: 0, translated: 0, skipped: 0, errors: 1 };
        }

        const providerConfig = this.getResolvedProviderConfig();
        if (!providerConfig.apiKey) {
          pw.addDescription(`未配置 ${providerConfig.provider.toUpperCase()} API Key，请前往「设置 → Paper PDF Translator」填写。`);
          pw.show();
          pw.startCloseTimer(7000);
          return { total: 0, translated: 0, skipped: 0, errors: 1 };
        }

        const jobs = [];
        const seenKeys = new Set();
        for (const item of rawItems || []) {
          const job = await this._resolveJobTarget(item);
          if (!job) continue;
          if (seenKeys.has(job.keyItemId) || this._inFlightIds.has(job.keyItemId)) continue;
          seenKeys.add(job.keyItemId);
          jobs.push(job);
        }

        if (jobs.length === 0) {
          pw.addDescription("所选条目中没有可翻译的本地 PDF 附件。");
          pw.show();
          pw.startCloseTimer(3500);
          return { total: 0, translated: 0, skipped: 0, errors: 0 };
        }

        const effectiveMode = PaperTranslatorCore.normalizeOutputMode(outputMode || this.getPref("outputMode"));
        const sourceLang = this.getPref("sourceLang");
        const targetLang = this.getPref("targetLang");
        const qps = this.getPref("qps");
        const extraArgs = this.getPref("extraArgs");
        const skipExisting = Boolean(this.getPref("skipExisting")) && !force;

        const mainProg = new pw.ItemProgress(
          "attachment-pdf",
          `准备翻译 ${jobs.length} 篇 PDF（${providerConfig.provider}: ${providerConfig.model}）…`
        );
        pw.show();

        let translated = 0;
        let skipped = 0;
        let errors = 0;
        let lastError = "";

        for (let idx = 0; idx < jobs.length; idx++) {
          const job = jobs[idx];
          this._inFlightIds.add(job.keyItemId);

          try {
            if (skipExisting && job.parentItem) {
              const needMono = effectiveMode === "mono" || effectiveMode === "both";
              const needDual = effectiveMode === "dual" || effectiveMode === "both";
              const hasMono = !needMono || (await this._hasExistingTranslation(job.parentItem, "mono"));
              const hasDual = !needDual || (await this._hasExistingTranslation(job.parentItem, "dual"));
              if (hasMono && hasDual) {
                skipped++;
                mainProg.setText(`(${idx + 1}/${jobs.length}) 已跳过（已有译本）: ${job.displayTitle}`);
                continue;
              }
            }

            mainProg.setProgress(0);
            mainProg.setText(`(${idx + 1}/${jobs.length}) 正在解析与翻译: ${job.displayTitle}`);

            const tmpDir = PathUtils.join(
              PathUtils.tempDir,
              `zotero-paper-translator-${Date.now()}-${job.keyItemId}`
            );
            await IOUtils.makeDirectory(tmpDir, { ignoreExisting: true, createAncestors: true });

            try {
              const args = PaperTranslatorCore.buildBabeldocArgs({
                inputPath: job.sourcePath,
                outputDir: tmpDir,
                providerConfig,
                outputMode: effectiveMode,
                sourceLang,
                targetLang,
                qps,
                extraArgs,
              });

              await PaperTranslatorRunner.runBabeldoc({
                binaryPath: envCheck.binaryPath,
                args,
                workDir: tmpDir,
                wrapperOptions: {
                  skipAlgorithms: Boolean(this.getPref("skipAlgorithms")),
                  skipReferences: Boolean(this.getPref("skipReferences")),
                },
                onProgress: ({ percent, stage }) => {
                  if (percent !== null) {
                    mainProg.setProgress(percent);
                  }
                  const stageTxt = stage ? `${stage} ` : "";
                  const pctTxt = percent !== null ? `${percent}% ` : "";
                  mainProg.setText(`(${idx + 1}/${jobs.length}) ${stageTxt}${pctTxt}- ${job.displayTitle}`);
                },
              });

              const dirEntries = await IOUtils.getChildren(tmpDir);
              const selectedOutputs = PaperTranslatorCore.selectOutputPdfFiles(dirEntries, effectiveMode);
              if (selectedOutputs.length === 0) {
                throw new Error(`BabelDOC completed but no output PDF found in ${tmpDir}`);
              }

              const sourceNameBase =
                (job.parentItem && job.parentItem.getField("title")) ||
                PathUtils.filename(job.sourcePath);

              for (const out of selectedOutputs) {
                const desiredTitle = PaperTranslatorCore.buildOutputAttachmentTitle(sourceNameBase, out.variant);
                const cleanFileName = PaperTranslatorCore.sanitizeFileName(desiredTitle);
                const stagedPath = PathUtils.join(tmpDir, cleanFileName);
                if (out.path !== stagedPath) {
                  await IOUtils.copy(out.path, stagedPath);
                }

                await Zotero.Attachments.importFromFile({
                  file: stagedPath,
                  parentItemID: job.parentItem ? job.parentItem.id : undefined,
                  libraryID: job.libraryID,
                  title: desiredTitle,
                  contentType: "application/pdf",
                });
              }

              translated++;
              mainProg.setProgress(100);
              mainProg.setText(`(${idx + 1}/${jobs.length}) 已完成: ${job.displayTitle}`);
            }
            finally {
              try {
                await IOUtils.remove(tmpDir, { recursive: true });
              }
              catch (cleanupErr) {
                Zotero.logError(cleanupErr);
              }
            }
          }
          catch (err) {
            errors++;
            lastError = err?.message || String(err);
            Zotero.logError(err);
          }
          finally {
            this._inFlightIds.delete(job.keyItemId);
          }
        }

        mainProg.setProgress(100);
        if (errors > 0) {
          mainProg.setIcon("error");
          mainProg.setText(`翻译完成：成功 ${translated}，跳过 ${skipped}，失败 ${errors}`);
          pw.addDescription(lastError.split("\n")[0].slice(0, 220));
          pw.startCloseTimer(9000);
        }
        else {
          mainProg.setIcon("tick");
          mainProg.setText(`翻译完成：成功 ${translated} 篇，跳过 ${skipped} 篇`);
          pw.startCloseTimer(5000);
        }

        return { total: jobs.length, translated, skipped, errors };
      }
      finally {
        this._isRunningQueue = false;
      }
    }
  }

  root.PaperTranslatorPlugin = PaperTranslatorPlugin;
})(typeof globalThis !== "undefined" ? globalThis : this);
