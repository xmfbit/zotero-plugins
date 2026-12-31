/* global Zotero, Services, IOUtils, PathUtils, PaperChatCore, PaperChatMarkdown, PaperChatLlm, PaperChatPdfContext, PaperChatQmd */

(function (root) {
  "use strict";

  const XHTML_NS = "http://www.w3.org/1999/xhtml";
  const PREF_PREFIX = PaperChatCore.PREF_PREFIX;

  const QUICK_PROMPTS_ZH = [
    { label: "核心总结", prompt: "请梳理这篇论文的核心问题、主要方法与关键结论，并指出对应页码 [p. N]。" },
    { label: "推导公式", prompt: "请结合当前阅读页上下文，逐项解释关键数学公式的符号含义与推导逻辑。" },
    { label: "实验与消融", prompt: "总结本文的实验设置、对比基线、核心指标结果及消融实验结论。" },
    { label: "局限与启发", prompt: "客观分析这篇论文的局限性、隐含假设以及对后续研究的启发。" },
  ];

  const QUICK_PROMPTS_EN = [
    { label: "Summary", prompt: "Summarize the core problem, proposed method, and main findings with page citations [p. N]." },
    { label: "Math", prompt: "Explain the key mathematical equations and symbol definitions around the current page." },
    { label: "Experiments", prompt: "Summarize the experimental setup, baselines, main results, and ablations." },
    { label: "Limitations", prompt: "Analyze the paper's limitations, assumptions, and takeaways for future work." },
  ];

  class PaperChatPlugin {
    static create(meta) {
      return new PaperChatPlugin(meta);
    }

    constructor({ id, version, rootURI }) {
      this.id = id;
      this.version = version;
      this.rootURI = rootURI;
      this._registeredMenus = [];
      this._notifierID = null;
      this._windowStates = new WeakMap();
      this._activeRequests = new Map();
      this._historyCache = new Map();
    }

    getPref(key, fallback) {
      const def = fallback !== undefined ? fallback : PaperChatCore.DEFAULT_PREFS[key];
      const val = Zotero.Prefs.get(PREF_PREFIX + key, true);
      return val === undefined ? def : val;
    }

    setPref(key, value) {
      Zotero.Prefs.set(PREF_PREFIX + key, value, true);
    }

    _initDefaultPrefs() {
      for (const [k, defVal] of Object.entries(PaperChatCore.DEFAULT_PREFS)) {
        if (Zotero.Prefs.get(PREF_PREFIX + k, true) === undefined) {
          Zotero.Prefs.set(PREF_PREFIX + k, defVal, true);
        }
      }
      // If no API key is configured yet, silently import from alphaXiv Summary if present
      const activeProv = String(this.getPref("llmProvider") || "gemini").toLowerCase();
      if (!String(this.getPref(`${activeProv}ApiKey`) || "").trim()) {
        this.importApiSettingsFromAlphaXiv({ onlyIfEmpty: true });
      }
    }

    importApiSettingsFromAlphaXiv({ onlyIfEmpty = false } = {}) {
      const keys = [
        "llmProvider",
        "geminiApiKey",
        "geminiModel",
        "geminiBaseUrl",
        "openaiApiKey",
        "openaiModel",
        "openaiBaseUrl",
        "claudeApiKey",
        "claudeModel",
        "claudeBaseUrl",
      ];
      let imported = 0;
      for (const k of keys) {
        const srcVal = Zotero.Prefs.get(`alphaxivSummary.${k}`, true);
        if (srcVal === undefined || String(srcVal).trim() === "") continue;
        const curVal = this.getPref(k, "");
        if (onlyIfEmpty && String(curVal || "").trim() !== "" && !k.endsWith("Model") && !k.endsWith("BaseUrl") && k !== "llmProvider") {
          continue;
        }
        this.setPref(k, String(srcVal).trim());
        imported++;
      }
      return imported;
    }

    _attachFTLToWindow(win) {
      try {
        if (win && win.MozXULElement && typeof win.MozXULElement.insertFTLIfNeeded === "function") {
          win.MozXULElement.insertFTLIfNeeded("paper-chat.ftl");
        }
      }
      catch (e) {
        Zotero.logError(e);
      }
    }

    async startup() {
      this._initDefaultPrefs();
      await this._registerPrefPane();
      this._registerMenus();
      this._registerReaderListeners();
      this._registerNotifier();

      for (const win of Zotero.getMainWindows()) {
        this._attachFTLToWindow(win);
        this._setupWindow(win);
      }

      Zotero.debug(`[Paper AI Chat] v${this.version} started`);
    }

    onMainWindowLoad(win) {
      this._attachFTLToWindow(win);
      this._setupWindow(win);
    }

    onMainWindowUnload(win) {
      this._teardownWindow(win);
    }

    async shutdown() {
      for (const controller of this._activeRequests.values()) {
        try {
          controller.abort();
        }
        catch {}
      }
      this._activeRequests.clear();

      if (this._notifierID) {
        try {
          Zotero.Notifier.unregisterObserver(this._notifierID);
        }
        catch (e) {
          Zotero.logError(e);
        }
        this._notifierID = null;
      }

      try {
        Zotero.Reader._unregisterEventListenerByPluginID?.(this.id);
      }
      catch {}

      for (const menuID of this._registeredMenus) {
        try {
          Zotero.MenuManager.unregisterMenu(menuID);
        }
        catch (e) {
          Zotero.logError(e);
        }
      }
      this._registeredMenus = [];

      for (const win of Zotero.getMainWindows()) {
        this._teardownWindow(win);
      }

      Zotero.debug("[Paper AI Chat] shutdown complete");
    }

    async _registerPrefPane() {
      try {
        await Zotero.PreferencePanes.register({
          pluginID: this.id,
          id: "paper-chat-prefpane",
          label: "Paper AI Chat",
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
      const regKey = Zotero.MenuManager.registerMenu({
        menuID: "paper-chat-tools-menu",
        pluginID: this.id,
        target: "main/menubar/tools",
        menus: [
          {
            menuType: "menuitem",
            l10nID: "paper-chat-menu-toggle",
            icon: iconURI,
            onCommand: () => {
              const win = Zotero.getMainWindows()[0];
              if (win) this.toggleSidebar(win);
            },
          },
          {
            menuType: "menuitem",
            l10nID: "paper-chat-menu-sync-qmd",
            icon: iconURI,
            onCommand: () => {
              this.syncQmdLibraryWithProgress();
            },
          },
        ],
      });
      if (regKey) {
        this._registeredMenus.push(regKey);
      }
    }

    _registerReaderListeners() {
      if (!Zotero.Reader || typeof Zotero.Reader.registerEventListener !== "function") return;

      Zotero.Reader.registerEventListener(
        "renderToolbar",
        (event) => {
          const { doc, append } = event;
          if (!doc || typeof append !== "function") return;
          const btn = doc.createElement("button");
          btn.className = "toolbar-button paper-chat-toolbar-btn";
          btn.type = "button";
          btn.title = "Paper AI Chat (Cmd/Ctrl+Shift+L)";
          btn.setAttribute("aria-label", "Paper AI Chat");

          const img = doc.createElement("img");
          img.src = this.rootURI + "icons/icon.svg";
          img.alt = "Paper AI Chat";
          img.style.width = "16px";
          img.style.height = "16px";
          img.style.display = "block";
          btn.appendChild(img);

          btn.addEventListener("click", (ev) => {
            ev.preventDefault();
            const win = Zotero.getMainWindow() || Zotero.getMainWindows()[0];
            if (win) this.toggleSidebar(win);
          });

          append(btn);
        },
        this.id
      );

      Zotero.Reader.registerEventListener(
        "renderTextSelectionPopup",
        (event) => {
          const { doc, params, append } = event;
          const selectedText = String(params?.annotation?.text || "").trim();
          if (!selectedText || !doc || typeof append !== "function") return;

          const btn = doc.createElement("button");
          btn.type = "button";
          btn.className = "paper-chat-selection-btn";
          btn.textContent = "Ask AI";
          btn.style.cssText =
            "border:1px solid rgba(128,128,128,0.35);border-radius:6px;padding:3px 9px;font-size:12px;font-weight:600;cursor:pointer;background:Canvas;color:CanvasText;";

          btn.addEventListener("click", (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            const win = Zotero.getMainWindow() || Zotero.getMainWindows()[0];
            if (!win) return;
            const pageIndex = params?.annotation?.position?.pageIndex;
            const pageNum = Number.isInteger(pageIndex) ? pageIndex + 1 : null;
            this.askWithSelection(win, selectedText, pageNum);
          });

          append(btn);
        },
        this.id
      );
    }

    _registerNotifier() {
      const observer = {
        notify: (event, type, ids) => {
          if (type !== "tab") return;
          if (event === "select" || event === "load" || event === "close") {
            for (const win of Zotero.getMainWindows()) {
              this.refreshActivePaperForWindow(win);
            }
          }
        },
      };
      this._notifierID = Zotero.Notifier.registerObserver(observer, ["tab"], "paper-chat-tab-observer");
    }

    _injectWindowStyles(win) {
      const doc = win.document;
      if (!doc) return;
      const head = doc.head || doc.documentElement;
      if (!head) return;

      const existing = doc.querySelectorAll('link[data-paper-chat-style="true"]');
      if (existing.length > 0) return;

      for (const relPath of ["vendor/katex/katex.min.css", "src/sidebar.css"]) {
        const link = doc.createElementNS(XHTML_NS, "link");
        link.rel = "stylesheet";
        link.href = this.rootURI + relPath;
        link.setAttribute("data-paper-chat-style", "true");
        head.appendChild(link);
      }
    }

    _createEl(doc, tag, className, text) {
      const el = doc.createElementNS(XHTML_NS, tag);
      if (className) el.className = className;
      if (text !== undefined && text !== null) el.textContent = text;
      return el;
    }

    _setupWindow(win) {
      if (!win || !win.document || this._windowStates.has(win)) return;
      this._injectWindowStyles(win);

      const doc = win.document;
      const contextPane = doc.getElementById("zotero-context-pane");
      if (!contextPane || !contextPane.parentElement) {
        Zotero.warn("[Paper AI Chat] Could not find #zotero-context-pane in window");
        return;
      }

      const resizer = this._createEl(doc, "div");
      resizer.id = "paper-chat-resizer";
      resizer.hidden = true;

      const sidebar = this._createEl(doc, "aside");
      sidebar.id = "paper-chat-sidebar";
      sidebar.hidden = true;

      // Header
      const header = this._createEl(doc, "div", "pc-header");
      const titleWrap = this._createEl(doc, "div", "pc-title-wrap");
      const titleRow = this._createEl(doc, "div", "pc-title-row");
      const brand = this._createEl(doc, "span", "pc-brand", "Paper AI Chat");
      const widthBadge = this._createEl(doc, "span", "pc-width-badge", "");
      titleRow.append(brand, widthBadge);

      const paperTitleEl = this._createEl(doc, "div", "pc-paper-title", "未选择论文");
      titleWrap.append(titleRow, paperTitleEl);

      const headerActions = this._createEl(doc, "div", "pc-header-actions");
      const closeBtn = this._createEl(doc, "button", "pc-icon-btn", "×");
      closeBtn.type = "button";
      closeBtn.title = "关闭侧边栏";
      headerActions.append(closeBtn);
      header.append(titleWrap, headerActions);

      // Toolbar: Model selector + quick actions
      const toolbar = this._createEl(doc, "div", "pc-toolbar");
      const modelSelect = this._createEl(doc, "select", "pc-model-select");
      modelSelect.title = "切换大模型";
      const toolbarActions = this._createEl(doc, "div", "pc-header-actions");
      const syncBtn = this._createEl(doc, "button", "pc-icon-btn", "同步QMD");
      syncBtn.type = "button";
      syncBtn.title = "同步 Zotero 论文到本机 QMD 索引";
      const saveAllBtn = this._createEl(doc, "button", "pc-icon-btn", "存笔记");
      saveAllBtn.type = "button";
      saveAllBtn.title = "将当前对话保存为 Zotero 子笔记";
      const clearBtn = this._createEl(doc, "button", "pc-icon-btn", "清空");
      clearBtn.type = "button";
      toolbarActions.append(syncBtn, saveAllBtn, clearBtn);
      toolbar.append(modelSelect, toolbarActions);

      // Quick prompt bar
      const quickBar = this._createEl(doc, "div", "pc-quick-bar");

      // Messages list
      const messagesEl = this._createEl(doc, "div", "pc-messages");

      // Composer
      const composer = this._createEl(doc, "div", "pc-composer");
      const quoteBanner = this._createEl(doc, "div", "pc-quote-banner");
      quoteBanner.hidden = true;
      const quoteTextEl = this._createEl(doc, "div", "pc-quote-text");
      const quoteClearBtn = this._createEl(doc, "button", "pc-mini-btn", "×");
      quoteClearBtn.type = "button";
      quoteBanner.append(quoteTextEl, quoteClearBtn);

      const toggles = this._createEl(doc, "div", "pc-toggles");
      const makeToggle = (labelText, checked) => {
        const lbl = this._createEl(doc, "label", "pc-toggle-label");
        const cb = this._createEl(doc, "input");
        cb.type = "checkbox";
        cb.checked = Boolean(checked);
        const span = this._createEl(doc, "span", "", labelText);
        lbl.append(cb, span);
        return { lbl, cb };
      };
      const fulltextToggle = makeToggle("全文", this.getPref("includeFulltext", true));
      const pageImgToggle = makeToggle("当前页图像", this.getPref("includePageImage", false));
      const qmdToggle = makeToggle("搜全库 (QMD)", false);
      toggles.append(fulltextToggle.lbl, pageImgToggle.lbl, qmdToggle.lbl);

      const inputRow = this._createEl(doc, "div", "pc-input-row");
      const textarea = this._createEl(doc, "textarea", "pc-textarea");
      textarea.placeholder = "向论文提问（支持公式、页码跳转；Enter 发送，Shift+Enter 换行）";

      const sendRow = this._createEl(doc, "div", "pc-send-row");
      const statusEl = this._createEl(doc, "div", "pc-status", "");
      const sendBtns = this._createEl(doc, "div", "pc-send-btns");
      const stopBtn = this._createEl(doc, "button", "pc-secondary-btn", "停止");
      stopBtn.type = "button";
      stopBtn.hidden = true;
      const sendBtn = this._createEl(doc, "button", "pc-primary-btn", "发送");
      sendBtn.type = "button";
      sendBtns.append(stopBtn, sendBtn);
      sendRow.append(statusEl, sendBtns);
      inputRow.append(textarea, sendRow);

      composer.append(quoteBanner, toggles, inputRow);
      sidebar.append(header, toolbar, quickBar, messagesEl, composer);

      const parentBox = contextPane.parentElement;
      parentBox.insertBefore(resizer, contextPane.nextSibling);
      parentBox.insertBefore(sidebar, resizer.nextSibling);

      const state = {
        win,
        resizer,
        sidebar,
        widthBadge,
        paperTitleEl,
        modelSelect,
        syncBtn,
        quickBar,
        messagesEl,
        quoteBanner,
        quoteTextEl,
        fulltextCb: fulltextToggle.cb,
        pageImgCb: pageImgToggle.cb,
        qmdCb: qmdToggle.cb,
        textarea,
        statusEl,
        sendBtn,
        stopBtn,
        activeItemKey: "",
        activePaperTitle: "",
        quotedSelection: null,
        messages: [],
        resizeObserver: null,
        onSelectionChange: null,
        onKeyDown: null,
      };
      this._windowStates.set(win, state);

      // Populate toolbar model selector & quick prompt chips
      this._populateModelSelect(state);
      this._renderQuickPrompts(state);

      modelSelect.addEventListener("change", () => {
        const choice = PaperChatCore.decodeModelChoice(modelSelect.value);
        if (!choice) return;
        this.setPref("llmProvider", choice.provider);
        this.setPref(`${choice.provider}Model`, choice.model);
        this.refreshAllSidebarsModelSelect();
        const hasKey = Boolean(String(this.getPref(`${choice.provider}ApiKey`, "") || "").trim());
        state.statusEl.textContent = hasKey
          ? `已切换模型：${choice.provider} / ${choice.model}`
          : `已选 ${choice.provider} / ${choice.model}（未填该提供商 API Key）`;
      });

      // Initialize saved width & open state
      const savedWidth = PaperChatCore.clampSidebarWidth(this.getPref("sidebarWidth", 420), win.innerWidth);
      sidebar.style.width = `${savedWidth}px`;
      this._updateSidebarTypography(state, savedWidth);

      // Wire drag resizer
      this._bindResizerEvents(state);

      // ResizeObserver keeps font scaled smoothly if window or pane changes size
      if (typeof win.ResizeObserver === "function") {
        state.resizeObserver = new win.ResizeObserver((entries) => {
          for (const entry of entries) {
            const w = entry.contentRect?.width || sidebar.getBoundingClientRect().width;
            if (w > 0) {
              this._updateSidebarTypography(state, w);
            }
          }
        });
        state.resizeObserver.observe(sidebar);
      }

      // Wire buttons
      closeBtn.addEventListener("click", () => this.setSidebarOpen(win, false));
      clearBtn.addEventListener("click", () => this.clearConversation(win));
      saveAllBtn.addEventListener("click", () => this.saveConversationAsNote(win));
      syncBtn.addEventListener("click", () => this.syncQmdLibraryWithProgress(state));
      quoteClearBtn.addEventListener("click", () => this._clearQuote(state));

      fulltextToggle.cb.addEventListener("change", () => {
        this.setPref("includeFulltext", Boolean(fulltextToggle.cb.checked));
      });
      pageImgToggle.cb.addEventListener("change", () => {
        this.setPref("includePageImage", Boolean(pageImgToggle.cb.checked));
      });

      sendBtn.addEventListener("click", () => this.sendCurrentInput(win));
      stopBtn.addEventListener("click", () => this.abortActiveRequest(state.activeItemKey));
      textarea.addEventListener("keydown", (ev) => {
        if ((ev.key === "Enter" && !ev.shiftKey) || (ev.key === "Enter" && (ev.metaKey || ev.ctrlKey))) {
          ev.preventDefault();
          this.sendCurrentInput(win);
        }
      });

      // Delegated clicks inside messages (page jump, item jump, copy code/tex, save single message)
      messagesEl.addEventListener("click", (ev) => this._handleMessageAreaClick(win, state, ev));

      // Library selection change
      const onSelect = () => this.refreshActivePaperForWindow(win);
      state.onSelectionChange = onSelect;
      win.ZoteroPane?.itemsView?.onSelectionChange?.addListener?.(onSelect);

      // Shortcut Cmd/Ctrl + Shift + L
      state.onKeyDown = (ev) => {
        if ((ev.metaKey || ev.ctrlKey) && ev.shiftKey && String(ev.key || "").toLowerCase() === "l") {
          ev.preventDefault();
          this.toggleSidebar(win);
        }
      };
      win.addEventListener("keydown", state.onKeyDown);

      // Restore open state if previously opened
      if (this.getPref("sidebarOpen", false)) {
        this.setSidebarOpen(win, true);
      }
      this.refreshActivePaperForWindow(win);
    }

    _teardownWindow(win) {
      const state = this._windowStates.get(win);
      if (!state) return;

      try {
        state.resizeObserver?.disconnect();
      }
      catch {}
      try {
        if (state.onSelectionChange) {
          win.ZoteroPane?.itemsView?.onSelectionChange?.removeListener?.(state.onSelectionChange);
        }
      }
      catch {}
      try {
        if (state.onKeyDown) {
          win.removeEventListener("keydown", state.onKeyDown);
        }
      }
      catch {}

      try {
        state.resizer?.remove();
        state.sidebar?.remove();
      }
      catch {}

      try {
        const links = win.document?.querySelectorAll('link[data-paper-chat-style="true"]');
        if (links) {
          for (const l of links) l.remove();
        }
      }
      catch {}

      this._windowStates.delete(win);
    }

    _bindResizerEvents(state) {
      const { win, resizer, sidebar } = state;
      let dragging = false;
      let startX = 0;
      let startWidth = 420;

      resizer.addEventListener("pointerdown", (ev) => {
        if (ev.button !== 0) return;
        ev.preventDefault();
        dragging = true;
        startX = ev.clientX;
        startWidth = sidebar.getBoundingClientRect().width || Number(this.getPref("sidebarWidth", 420)) || 420;
        resizer.classList.add("pc-dragging");
        try {
          resizer.setPointerCapture(ev.pointerId);
        }
        catch {}
      });

      resizer.addEventListener("pointermove", (ev) => {
        if (!dragging) return;
        const delta = startX - ev.clientX;
        const nextWidth = PaperChatCore.clampSidebarWidth(startWidth + delta, win.innerWidth);
        sidebar.style.width = `${nextWidth}px`;
        this._updateSidebarTypography(state, nextWidth);
      });

      const finishDrag = (ev) => {
        if (!dragging) return;
        dragging = false;
        resizer.classList.remove("pc-dragging");
        try {
          if (ev.pointerId !== undefined) resizer.releasePointerCapture(ev.pointerId);
        }
        catch {}
        const finalWidth = Math.round(sidebar.getBoundingClientRect().width);
        if (finalWidth >= 280) {
          this.setPref("sidebarWidth", finalWidth);
        }
      };

      resizer.addEventListener("pointerup", finishDrag);
      resizer.addEventListener("pointercancel", finishDrag);
    }

    _updateSidebarTypography(state, widthPx) {
      const autoScale = Boolean(this.getPref("autoScaleFont", true));
      const zoom = Number(this.getPref("fontZoom", "1.0")) || 1.0;
      const fontSize = PaperChatCore.computeScaledFontSize(widthPx, zoom, autoScale);
      state.sidebar.style.setProperty("--pc-font-size", `${fontSize}px`);
      state.widthBadge.textContent = `${Math.round(widthPx)}px · ${fontSize}px`;
    }

    refreshAllSidebarsTypography() {
      for (const win of Zotero.getMainWindows()) {
        const state = this._windowStates.get(win);
        if (!state) continue;
        const w = state.sidebar.getBoundingClientRect().width || Number(this.getPref("sidebarWidth", 420));
        this._updateSidebarTypography(state, w);
        this._renderQuickPrompts(state);
      }
    }

    _populateModelSelect(state) {
      if (!state?.modelSelect) return;
      const doc = state.win.document;
      const activeProvider = String(this.getPref("llmProvider", "gemini") || "gemini").toLowerCase();
      const activeModel = String(
        this.getPref(`${activeProvider}Model`, PaperChatCore.PROVIDER_DEFAULTS[activeProvider]?.model || "") || ""
      ).trim();

      const customModelsByProvider = {
        gemini: this.getPref("geminiModel", ""),
        openai: this.getPref("openaiModel", ""),
        claude: this.getPref("claudeModel", ""),
      };
      const configuredProviders = {
        gemini: Boolean(String(this.getPref("geminiApiKey", "") || "").trim()),
        openai: Boolean(String(this.getPref("openaiApiKey", "") || "").trim()),
        claude: Boolean(String(this.getPref("claudeApiKey", "") || "").trim()),
      };

      const groups = PaperChatCore.buildGroupedModelOptions(customModelsByProvider, configuredProviders);
      state.modelSelect.replaceChildren();

      for (const g of groups) {
        const optgroup = this._createEl(doc, "optgroup");
        optgroup.label = g.hasKey ? `${g.groupLabel} ✓` : g.groupLabel;
        for (const m of g.models) {
          const opt = this._createEl(doc, "option", "", m.label);
          opt.value = m.value;
          optgroup.appendChild(opt);
        }
        state.modelSelect.appendChild(optgroup);
      }

      const targetVal = PaperChatCore.encodeModelChoice(activeProvider, activeModel);
      if (targetVal) {
        state.modelSelect.value = targetVal;
      }
    }

    refreshAllSidebarsModelSelect() {
      for (const win of Zotero.getMainWindows()) {
        const state = this._windowStates.get(win);
        if (!state) continue;
        this._populateModelSelect(state);
      }
    }

    _renderQuickPrompts(state) {
      const isZh = String(this.getPref("language", "zh")).toLowerCase().startsWith("zh");
      const list = isZh ? QUICK_PROMPTS_ZH : QUICK_PROMPTS_EN;
      const doc = state.win.document;
      state.quickBar.replaceChildren();
      for (const item of list) {
        const btn = this._createEl(doc, "button", "pc-chip-btn", item.label);
        btn.type = "button";
        btn.addEventListener("click", () => {
          state.textarea.value = item.prompt;
          this.sendCurrentInput(state.win);
        });
        state.quickBar.appendChild(btn);
      }
    }

    setSidebarOpen(win, open) {
      const state = this._windowStates.get(win);
      if (!state) return;
      const isOpen = Boolean(open);
      state.sidebar.hidden = !isOpen;
      state.resizer.hidden = !isOpen;
      this.setPref("sidebarOpen", isOpen);
      if (isOpen) {
        const w = PaperChatCore.clampSidebarWidth(this.getPref("sidebarWidth", 420), win.innerWidth);
        state.sidebar.style.width = `${w}px`;
        this._updateSidebarTypography(state, w);
        this.refreshActivePaperForWindow(win);
      }
    }

    toggleSidebar(win) {
      const state = this._windowStates.get(win);
      if (!state) return;
      this.setSidebarOpen(win, state.sidebar.hidden);
    }

    askWithSelection(win, text, pageNumber) {
      const state = this._windowStates.get(win);
      if (!state) return;
      this.setSidebarOpen(win, true);
      state.quotedSelection = { text: String(text || "").trim(), pageNumber };
      state.quoteTextEl.textContent = pageNumber ? `[p. ${pageNumber}] ${state.quotedSelection.text}` : state.quotedSelection.text;
      state.quoteBanner.hidden = false;
      state.textarea.focus();
    }

    _clearQuote(state) {
      state.quotedSelection = null;
      state.quoteTextEl.textContent = "";
      state.quoteBanner.hidden = true;
    }

    async _resolveActivePaper(win) {
      const tabID = win.Zotero_Tabs?.selectedID;
      let reader = null;
      let attachment = null;
      let regularItem = null;
      let currentPage = 1;

      if (tabID && tabID !== "zotero-pane") {
        reader = Zotero.Reader.getByTabID(tabID);
        if (reader && reader.itemID) {
          attachment = await Zotero.Items.getAsync(reader.itemID);
          if (attachment) {
            if (attachment.parentItemID) {
              regularItem = await Zotero.Items.getAsync(attachment.parentItemID);
            }
            else if (attachment.isRegularItem?.()) {
              regularItem = attachment;
            }
            const stateIdx =
              reader?._internalReader?._state?.primaryViewStats?.pageIndex ??
              reader?._internalReader?._primaryViewStats?.pageIndex ??
              attachment.getAttachmentLastPageIndex?.();
            if (Number.isInteger(Number(stateIdx)) && Number(stateIdx) >= 0) {
              currentPage = Number(stateIdx) + 1;
            }
          }
        }
      }

      if (!regularItem && !attachment) {
        const selected = win.ZoteroPane?.getSelectedItems?.() || [];
        const first = selected[0];
        if (first) {
          if (first.isAttachment?.()) {
            attachment = first;
            if (first.parentItemID) {
              regularItem = await Zotero.Items.getAsync(first.parentItemID);
            }
          }
          else if (first.isRegularItem?.()) {
            regularItem = first;
          }
        }
      }

      if (regularItem && !attachment) {
        const attIDs = regularItem.getAttachments(false);
        const atts = await Zotero.Items.getAsync(attIDs);
        attachment = atts.find((a) => a && !a.deleted && a.isPDFAttachment?.()) || null;
      }

      const primary = regularItem || attachment;
      if (!primary) return null;

      const title = String(primary.getField?.("title") || attachment?.getField?.("title") || primary.key).trim();
      const dateStr = String(regularItem?.getField?.("date") || "");
      const yearMatch = dateStr.match(/\b(\d{4})\b/);
      const creators = regularItem?.getCreators?.() || [];
      const authors = creators
        .map((c) => [c.firstName, c.lastName].filter(Boolean).join(" ").trim() || c.name || "")
        .filter(Boolean)
        .join(", ");

      return {
        itemKey: primary.key,
        primaryItem: primary,
        regularItem,
        attachment,
        reader,
        currentPage,
        meta: {
          itemKey: primary.key,
          title,
          authors,
          year: yearMatch ? yearMatch[1] : dateStr,
          venue: String(
            regularItem?.getField?.("publicationTitle") ||
              regularItem?.getField?.("proceedingsTitle") ||
              regularItem?.getField?.("conferenceName") ||
              ""
          ).trim(),
          abstract: String(regularItem?.getField?.("abstractNote") || "").trim(),
        },
      };
    }

    async refreshActivePaperForWindow(win) {
      const state = this._windowStates.get(win);
      if (!state) return;
      const ctx = await this._resolveActivePaper(win);
      if (!ctx) {
        state.activeItemKey = "";
        state.activePaperTitle = "";
        state.paperTitleEl.textContent = "未选择论文";
        state.messages = [];
        this._renderMessages(state);
        return;
      }

      const changed = state.activeItemKey !== ctx.itemKey;
      state.activeItemKey = ctx.itemKey;
      state.activePaperTitle = ctx.meta.title;
      state.paperTitleEl.textContent = ctx.meta.title;

      if (changed) {
        state.messages = await this._loadHistory(ctx.itemKey);
        this._renderMessages(state);
      }
    }

    _getHistoryDir() {
      return PathUtils.join(Zotero.Profile.dir, "paper-chat-history");
    }

    async _loadHistory(itemKey) {
      if (!itemKey) return [];
      if (this._historyCache.has(itemKey)) {
        return this._historyCache.get(itemKey);
      }
      const path = PathUtils.join(this._getHistoryDir(), `${itemKey}.json`);
      try {
        if (await IOUtils.exists(path)) {
          const data = JSON.parse(await IOUtils.readUTF8(path));
          if (Array.isArray(data)) {
            this._historyCache.set(itemKey, data);
            return data;
          }
        }
      }
      catch {}
      this._historyCache.set(itemKey, []);
      return [];
    }

    async _saveHistory(itemKey, messages) {
      if (!itemKey) return;
      this._historyCache.set(itemKey, messages);
      try {
        const dir = this._getHistoryDir();
        await IOUtils.makeDirectory(dir, { ignoreExisting: true, createAncestors: true });
        const path = PathUtils.join(dir, `${itemKey}.json`);
        await IOUtils.writeUTF8(path, JSON.stringify(messages, null, 2));
      }
      catch (e) {
        Zotero.logError(e);
      }
    }

    async clearConversation(win) {
      const state = this._windowStates.get(win);
      if (!state) return;
      state.messages = [];
      if (state.activeItemKey) {
        await this._saveHistory(state.activeItemKey, []);
      }
      this._renderMessages(state);
    }

    _mountRenderedHtml(win, targetEl, html) {
      const doc = win.document;
      if (!html) {
        targetEl.replaceChildren();
        return;
      }
      const parsed = new win.DOMParser().parseFromString(`<div class="pc-root">${html}</div>`, "text/html");
      const container = parsed.body?.firstElementChild;
      if (!container) {
        targetEl.textContent = html;
        return;
      }
      const frag = doc.createDocumentFragment();
      for (const child of Array.from(container.childNodes)) {
        frag.appendChild(doc.importNode(child, true));
      }
      targetEl.replaceChildren(frag);
    }

    _createMessageElement(state, msg, index) {
      const doc = state.win.document;
      const isUser = msg.role === "user";
      const wrap = this._createEl(doc, "div", `pc-msg ${isUser ? "pc-msg-user" : "pc-msg-assistant"}`);
      wrap.dataset.msgIndex = String(index);

      const head = this._createEl(doc, "div", "pc-msg-head");
      const roleEl = this._createEl(doc, "span", "pc-msg-role", isUser ? "你" : "AI");
      const actions = this._createEl(doc, "div", "pc-msg-actions");
      const copyBtn = this._createEl(doc, "button", "pc-mini-btn pc-msg-copy", "复制MD");
      copyBtn.type = "button";
      actions.appendChild(copyBtn);
      if (!isUser) {
        const noteBtn = this._createEl(doc, "button", "pc-mini-btn pc-msg-note", "存笔记");
        noteBtn.type = "button";
        actions.appendChild(noteBtn);
      }
      head.append(roleEl, actions);

      const body = this._createEl(doc, "div", "pc-msg-body");
      const html = PaperChatMarkdown.renderMarkdown(msg.content || "");
      this._mountRenderedHtml(state.win, body, html);

      wrap.append(head, body);
      return { wrap, body };
    }

    _renderMessages(state) {
      const doc = state.win.document;
      if (!state.messages || state.messages.length === 0) {
        const empty = this._createEl(doc, "div", "pc-empty-state");
        empty.appendChild(this._createEl(doc, "p", "", "打开任意论文 PDF 后即可在此提问，支持："));
        const ul = this._createEl(doc, "ul");
        for (const tip of [
          "完整离线 KaTeX 公式渲染（支持 $$、\\[...\\]、\\(...\\)、align）",
          "拖拽左边缘自由调宽，字体与公式自动随宽度放缩",
          "勾选「当前页图像」可直读图表、双栏版式与复杂公式",
          "勾选「搜全库 (QMD)」可跨论文检索并点击跳转条目",
        ]) {
          ul.appendChild(this._createEl(doc, "li", "", tip));
        }
        empty.appendChild(ul);
        state.messagesEl.replaceChildren(empty);
        return;
      }

      const frag = doc.createDocumentFragment();
      state.messages.forEach((msg, idx) => {
        frag.appendChild(this._createMessageElement(state, msg, idx).wrap);
      });
      state.messagesEl.replaceChildren(frag);
      state.messagesEl.scrollTop = state.messagesEl.scrollHeight;
    }

    async _handleMessageAreaClick(win, state, ev) {
      const target = ev.target;
      if (!target || !target.closest) return;

      const pageLink = target.closest(".pc-page-ref");
      if (pageLink) {
        ev.preventDefault();
        const pageNum = Number(pageLink.dataset.page);
        if (Number.isInteger(pageNum) && pageNum > 0) {
          await this._jumpToPage(win, pageNum);
        }
        return;
      }

      const itemLink = target.closest(".pc-item-ref");
      if (itemLink) {
        ev.preventDefault();
        const key = String(itemLink.dataset.itemKey || "").trim();
        if (key) {
          await this._jumpToItem(win, key);
        }
        return;
      }

      const copyTexBtn = target.closest(".pc-copy-tex");
      if (copyTexBtn) {
        ev.preventDefault();
        const block = copyTexBtn.closest(".pc-math-block");
        const tex = block?.dataset?.tex || "";
        if (tex) {
          this._copyText(win, tex);
          copyTexBtn.textContent = "已复制";
          setTimeout(() => {
            copyTexBtn.textContent = "TeX";
          }, 1200);
        }
        return;
      }

      const copyCodeBtn = target.closest(".pc-copy-code");
      if (copyCodeBtn) {
        ev.preventDefault();
        const block = copyCodeBtn.closest(".pc-code-block");
        const codeText = block?.querySelector("pre code")?.textContent || "";
        if (codeText) {
          this._copyText(win, codeText);
          copyCodeBtn.textContent = "已复制";
          setTimeout(() => {
            copyCodeBtn.textContent = "Copy";
          }, 1200);
        }
        return;
      }

      const msgEl = target.closest(".pc-msg");
      if (!msgEl) return;
      const idx = Number(msgEl.dataset.msgIndex);
      const msg = state.messages[idx];
      if (!msg) return;

      if (target.closest(".pc-msg-copy")) {
        this._copyText(win, msg.content || "");
        state.statusEl.textContent = "已复制 Markdown";
      }
      else if (target.closest(".pc-msg-note")) {
        await this.saveMessagesAsNote(win, [msg]);
      }
    }

    _copyText(win, text) {
      try {
        const helper = Components.classes["@mozilla.org/widget/clipboardhelper;1"].getService(
          Components.interfaces.nsIClipboardHelper
        );
        helper.copyString(String(text || ""));
      }
      catch {
        win.navigator?.clipboard?.writeText?.(String(text || ""));
      }
    }

    async _jumpToPage(win, pageNum) {
      const tabID = win.Zotero_Tabs?.selectedID;
      const reader = tabID && tabID !== "zotero-pane" ? Zotero.Reader.getByTabID(tabID) : null;
      if (reader && typeof reader.navigate === "function") {
        await reader.navigate({ pageIndex: Math.max(0, pageNum - 1) });
      }
    }

    async _jumpToItem(win, itemKey) {
      const item = Zotero.Items.getByLibraryAndKey(Zotero.Libraries.userLibraryID, itemKey);
      if (!item) return;
      if (win.Zotero_Tabs?.select) {
        win.Zotero_Tabs.select("zotero-pane");
      }
      await win.ZoteroPane?.selectItem?.(item.id);
    }

    abortActiveRequest(itemKey) {
      const controller = this._activeRequests.get(itemKey);
      if (controller) {
        controller.abort();
        this._activeRequests.delete(itemKey);
      }
    }

    async sendCurrentInput(win) {
      const state = this._windowStates.get(win);
      if (!state) return;

      const userInput = String(state.textarea.value || "").trim();
      if (!userInput) return;

      const ctx = await this._resolveActivePaper(win);
      if (!ctx) {
        state.statusEl.textContent = "请先在 Zotero 中打开或选中一篇论文";
        return;
      }

      if (state.activeItemKey !== ctx.itemKey) {
        state.activeItemKey = ctx.itemKey;
        state.activePaperTitle = ctx.meta.title;
        state.paperTitleEl.textContent = ctx.meta.title;
        state.messages = await this._loadHistory(ctx.itemKey);
      }

      const provider = String(this.getPref("llmProvider", "gemini") || "gemini").toLowerCase();
      const apiKey = String(this.getPref(`${provider}ApiKey`, "") || "").trim();
      const model = String(this.getPref(`${provider}Model`, "") || "").trim();
      const baseUrl = String(this.getPref(`${provider}BaseUrl`, "") || "").trim();
      if (!apiKey) {
        state.statusEl.textContent = `请先在设置中填写 ${provider} API Key`;
        return;
      }

      // Build display user message (with optional quoted selection)
      let displayUserText = userInput;
      const selection = state.quotedSelection;
      if (selection && selection.text) {
        const prefix = selection.pageNumber ? `> [p. ${selection.pageNumber}] ${selection.text}` : `> ${selection.text}`;
        displayUserText = `${prefix}\n\n${userInput}`;
      }

      state.textarea.value = "";
      this._clearQuote(state);

      state.messages.push({ role: "user", content: displayUserText });
      const assistantMsg = { role: "assistant", content: "" };
      state.messages.push(assistantMsg);
      this._renderMessages(state);

      const lastMsgBody = state.messagesEl.lastElementChild?.querySelector(".pc-msg-body");

      state.sendBtn.disabled = true;
      state.stopBtn.hidden = false;

      const controller = new win.AbortController();
      this.abortActiveRequest(ctx.itemKey);
      this._activeRequests.set(ctx.itemKey, controller);

      try {
        let paperBlock = "";
        if (state.fulltextCb.checked && ctx.attachment) {
          state.statusEl.textContent = "正在读取论文全文...";
          const extracted = await PaperChatPdfContext.extractPdfPages(ctx.attachment, win);
          paperBlock = PaperChatCore.buildPaperContextBlock(ctx.meta, extracted.pages, {
            currentPage: ctx.currentPage,
          });
        }

        let pageImage = null;
        if (state.pageImgCb.checked && ctx.attachment) {
          state.statusEl.textContent = `正在渲染第 ${ctx.currentPage} 页图像...`;
          pageImage = await PaperChatPdfContext.renderPdfPageImage(ctx.attachment, ctx.currentPage, win);
        }

        let qmdContextBlock = "";
        if (state.qmdCb.checked && this.getPref("enableQmd", true)) {
          state.statusEl.textContent = "正在通过 QMD 检索全库相关论文...";
          try {
            const hits = await PaperChatQmd.searchQmdPapers({
              query: userInput,
              collectionName: String(this.getPref("qmdCollection", "papers") || "papers"),
              mode: String(this.getPref("qmdMode", "search") || "search"),
              limit: Number(this.getPref("qmdTopK", 6)) || 6,
              qmdPath: String(this.getPref("qmdPath", "") || ""),
            });
            qmdContextBlock = PaperChatCore.formatQmdContextForPrompt(hits);
          }
          catch (qmdErr) {
            Zotero.debug(`[Paper AI Chat] QMD search failed: ${qmdErr}`);
            state.statusEl.textContent = `QMD 检索跳过：${qmdErr?.message || qmdErr}`;
          }
        }

        const systemPrompt = PaperChatCore.buildSystemPrompt({
          lang: this.getPref("language", "zh"),
          hasPaperText: Boolean(paperBlock),
          hasPageImage: Boolean(pageImage),
          hasSelection: Boolean(selection?.text),
          hasQmdContext: Boolean(qmdContextBlock),
          paperMeta: ctx.meta,
        });

        // Build LLM conversation history: inject paper & QMD context into first user message or system context
        const llmMessages = [];
        const prior = state.messages.slice(0, -1); // exclude empty assistant placeholder
        const contextSections = [];
        if (paperBlock) contextSections.push(paperBlock);
        if (qmdContextBlock) contextSections.push(qmdContextBlock);
        const contextPrefix = contextSections.length ? `${contextSections.join("\n\n===\n\n")}\n\n===\n\n` : "";

        for (let i = 0; i < prior.length; i++) {
          const m = prior[i];
          if (i === 0 && m.role === "user" && contextPrefix) {
            llmMessages.push({ role: "user", content: `${contextPrefix}${m.content}` });
          }
          else {
            llmMessages.push({ role: m.role, content: m.content });
          }
        }

        state.statusEl.textContent = `思考中 (${provider}/${model})...`;

        let lastRenderTime = 0;
        const renderIncremental = (accText, force = false) => {
          assistantMsg.content = accText;
          const now = Date.now();
          if (!force && now - lastRenderTime < 65) return;
          lastRenderTime = now;
          if (lastMsgBody) {
            const html = PaperChatMarkdown.renderMarkdown(accText);
            this._mountRenderedHtml(win, lastMsgBody, html);
            state.messagesEl.scrollTop = state.messagesEl.scrollHeight;
          }
        };

        const finalText = await PaperChatLlm.streamChatCompletion({
          provider,
          apiKey,
          model,
          baseUrl,
          systemPrompt,
          messages: llmMessages,
          currentTurnImageBase64: pageImage?.base64 || "",
          currentTurnImageMime: pageImage?.mimeType || "image/jpeg",
          signal: controller.signal,
          fetchFn: win.fetch.bind(win),
          onDelta: (acc) => renderIncremental(acc, false),
        });

        renderIncremental(finalText || assistantMsg.content, true);
        await this._saveHistory(ctx.itemKey, state.messages);
        state.statusEl.textContent = "完成";
      }
      catch (err) {
        if (err && err.name === "AbortError") {
          state.statusEl.textContent = "已停止生成";
          if (!assistantMsg.content) {
            assistantMsg.content = "*（已中止生成）*";
          }
          this._renderMessages(state);
          await this._saveHistory(ctx.itemKey, state.messages);
        }
        else {
          const errMsg = err?.message || String(err);
          assistantMsg.content = `**请求失败**：\`${errMsg}\``;
          this._renderMessages(state);
          state.statusEl.textContent = `错误：${errMsg.slice(0, 60)}`;
          Zotero.logError(err);
        }
      }
      finally {
        if (this._activeRequests.get(ctx.itemKey) === controller) {
          this._activeRequests.delete(ctx.itemKey);
        }
        state.sendBtn.disabled = false;
        state.stopBtn.hidden = true;
      }
    }

    async saveConversationAsNote(win) {
      const state = this._windowStates.get(win);
      if (!state || !state.messages.length) return;
      await this.saveMessagesAsNote(win, state.messages);
    }

    async saveMessagesAsNote(win, messages) {
      const state = this._windowStates.get(win);
      const ctx = await this._resolveActivePaper(win);
      if (!ctx || !ctx.primaryItem) return;

      const htmlParts = [`<h1>Paper AI Chat: ${PaperChatMarkdown.escapeHtml(ctx.meta.title)}</h1>`];
      for (const m of messages) {
        if (!m || !String(m.content || "").trim()) continue;
        const roleHeading = m.role === "user" ? "<h2>Question</h2>" : "<h2>Answer</h2>";
        htmlParts.push(roleHeading);
        htmlParts.push(PaperChatMarkdown.convertMarkdownToZoteroNoteHtml(m.content));
      }

      const note = new Zotero.Item("note");
      note.libraryID = ctx.primaryItem.libraryID;
      if (ctx.regularItem) {
        note.parentID = ctx.regularItem.id;
      }
      else if (ctx.attachment?.parentItemID) {
        note.parentID = ctx.attachment.parentItemID;
      }
      note.setNote(htmlParts.join("\n"));
      await note.saveTx();
      if (state) {
        state.statusEl.textContent = "已保存为 Zotero 笔记";
      }
    }

    async syncQmdLibrary({ onProgress } = {}) {
      return PaperChatQmd.syncZoteroLibraryToQmd({
        collectionName: String(this.getPref("qmdCollection", "papers") || "papers"),
        mirrorDir: String(this.getPref("qmdMirrorDir", "") || ""),
        runEmbed: Boolean(this.getPref("qmdAutoEmbed", false)),
        qmdPath: String(this.getPref("qmdPath", "") || ""),
        onProgress,
      });
    }

    async syncQmdLibraryWithProgress(state) {
      const startedAt = Date.now();
      if (state) {
        state.statusEl.textContent = "正在同步到 QMD...";
        if (state.syncBtn) {
          state.syncBtn.disabled = true;
          state.syncBtn.textContent = "同步中...";
        }
      }
      const pw = new Zotero.ProgressWindow({ closeOnClick: true });
      pw.changeHeadline("Paper AI Chat — QMD 同步");
      const prog = new pw.ItemProgress(this.rootURI + "icons/icon.svg", "正在导出 Zotero 论文并更新 QMD 索引...");
      pw.show();

      try {
        const res = await this.syncQmdLibrary({
          onProgress: (msg) => {
            if (state) state.statusEl.textContent = msg;
            prog.setText(msg);
          },
        });
        const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
        const doneMsg = `QMD 同步完成 (${elapsedSec}s)：共 ${res.total} 篇（更新 ${res.written}，跳过 ${res.skipped}）`;
        if (state) state.statusEl.textContent = doneMsg;
        prog.setProgress(100);
        prog.setText(doneMsg);
        pw.startCloseTimer(4000);
      }
      catch (err) {
        const errMsg = `QMD 同步失败：${err?.message || String(err)}`;
        if (state) state.statusEl.textContent = errMsg;
        prog.setError();
        prog.setText(errMsg);
        pw.startCloseTimer(6000);
        Zotero.logError(err);
      }
      finally {
        if (state?.syncBtn) {
          state.syncBtn.disabled = false;
          state.syncBtn.textContent = "同步QMD";
        }
      }
    }
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = PaperChatPlugin;
  }
  if (root) {
    root.PaperChatPlugin = PaperChatPlugin;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
