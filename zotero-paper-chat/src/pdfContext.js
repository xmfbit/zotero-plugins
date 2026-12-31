/* global Zotero, Services, IOUtils, PathUtils */

(function (root) {
  "use strict";

  const PDFJS_MODULE_URL = "resource://zotero/reader/pdf/build/pdf.mjs";
  const PDFJS_WORKER_URL = "resource://zotero/reader/pdf/build/pdf.worker.mjs";
  const PDFJS_CMAP_URL = "resource://zotero/reader/pdf/web/cmaps/";
  const PDFJS_FONT_URL = "resource://zotero/reader/pdf/web/standard_fonts/";
  const PDFJS_WASM_URL = "resource://zotero/reader/pdf/web/wasm/";

  const _pageCache = new Map();
  const MAX_CACHE_ITEMS = 12;

  function getMainWindow(explicitWin) {
    if (explicitWin && explicitWin.document) return explicitWin;
    const win =
      (typeof Zotero !== "undefined" && Zotero.getMainWindows && Zotero.getMainWindows()[0]) ||
      (typeof Services !== "undefined" && Services.wm && Services.wm.getMostRecentWindow("navigator:browser"));
    if (!win || !win.document) {
      throw new Error("No Zotero window available for PDF.js");
    }
    return win;
  }

  function configurePdfJs(mod) {
    if (mod && mod.GlobalWorkerOptions) {
      mod.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
    }
    return mod;
  }

  async function loadViaModuleScript(win) {
    return new Promise((resolve, reject) => {
      const doc = win.document;
      const rootEl = doc.documentElement || doc.body;
      if (!rootEl) {
        reject(new Error("Zotero window has no documentElement"));
        return;
      }

      const cbName = "__paperChatPdfJsReady_" + Date.now() + "_" + Math.floor(Math.random() * 1e6);
      const script = doc.createElementNS("http://www.w3.org/1999/xhtml", "script");
      script.type = "module";

      const cleanup = () => {
        try {
          delete win[cbName];
        }
        catch {}
        try {
          script.remove();
        }
        catch {}
      };

      win[cbName] = (mod) => {
        cleanup();
        win.__paperChatPdfJs = configurePdfJs(mod);
        resolve(win.__paperChatPdfJs);
      };

      script.textContent = `
        import * as pdfjsLib from ${JSON.stringify(PDFJS_MODULE_URL)};
        if (window.${cbName}) {
          window.${cbName}(pdfjsLib);
        }
      `;
      script.addEventListener("error", () => {
        cleanup();
        reject(new Error("Failed to execute module script for pdf.mjs"));
      });
      rootEl.appendChild(script);
    });
  }

  async function loadPdfJs(win) {
    if (win.__paperChatPdfJs) {
      return configurePdfJs(win.__paperChatPdfJs);
    }
    try {
      const mod = await win.Function("url", "return import(url);")(PDFJS_MODULE_URL);
      if (mod && typeof mod.getDocument === "function") {
        win.__paperChatPdfJs = configurePdfJs(mod);
        return win.__paperChatPdfJs;
      }
    }
    catch {}

    return loadViaModuleScript(win);
  }

  async function openPdfDoc(attachmentItem, explicitWin) {
    const win = getMainWindow(explicitWin);
    const pdfPath = await attachmentItem.getFilePathAsync();
    if (!pdfPath || !(await IOUtils.exists(pdfPath))) {
      throw new Error("PDF file not found on disk");
    }
    const pdfBytes = await IOUtils.read(pdfPath);
    const pdfjs = await loadPdfJs(win);
    const winBytes = new win.Uint8Array(pdfBytes);

    const loadingTask = pdfjs.getDocument({
      data: winBytes,
      cMapUrl: PDFJS_CMAP_URL,
      cMapPacked: true,
      standardFontDataUrl: PDFJS_FONT_URL,
      wasmUrl: PDFJS_WASM_URL,
      isEvalSupported: false,
      verbosity: 0,
    });
    const pdfDoc = await loadingTask.promise;
    return { pdfDoc, pdfPath, win };
  }

  function joinTextItems(items) {
    if (!Array.isArray(items) || items.length === 0) return "";
    const parts = [];
    for (const item of items) {
      if (!item || typeof item.str !== "string") continue;
      parts.push(item.str);
      if (item.hasEOL) parts.push("\n");
      else if (item.str && !item.str.endsWith(" ")) parts.push(" ");
    }
    return parts.join("").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  async function extractPdfPages(attachmentItem, explicitWin) {
    if (!attachmentItem) return { pageCount: 0, pages: [] };
    const cacheKey = `${attachmentItem.id}:${attachmentItem.dateModified || ""}`;
    if (_pageCache.has(cacheKey)) {
      return _pageCache.get(cacheKey);
    }

    let result = null;
    try {
      const { pdfDoc } = await openPdfDoc(attachmentItem, explicitWin);
      const pages = [];
      try {
        for (let p = 1; p <= pdfDoc.numPages; p++) {
          const page = await pdfDoc.getPage(p);
          try {
            const content = await page.getTextContent();
            pages.push({
              pageNumber: p,
              text: joinTextItems(content?.items),
            });
          }
          finally {
            try {
              page.cleanup();
            }
            catch {}
          }
        }
        result = { pageCount: pdfDoc.numPages, pages };
      }
      finally {
        try {
          await pdfDoc.destroy();
        }
        catch {}
      }
    }
    catch (err) {
      Zotero.debug(`[Paper Chat] PDF.js text extraction failed, trying .zotero-ft-cache: ${err}`);
      const pdfPath = await attachmentItem.getFilePathAsync();
      if (pdfPath) {
        const ftPath = PathUtils.join(PathUtils.parent(pdfPath), ".zotero-ft-cache");
        if (await IOUtils.exists(ftPath)) {
          const text = await IOUtils.readUTF8(ftPath);
          result = {
            pageCount: 1,
            pages: [{ pageNumber: 1, text: String(text || "").trim() }],
          };
        }
      }
      if (!result) throw err;
    }

    if (_pageCache.size >= MAX_CACHE_ITEMS) {
      const firstKey = _pageCache.keys().next().value;
      if (firstKey !== undefined) _pageCache.delete(firstKey);
    }
    _pageCache.set(cacheKey, result);
    return result;
  }

  function canvasToJpegBase64(canvas, quality = 0.88) {
    const dataUrl = canvas.toDataURL("image/jpeg", quality);
    const commaIdx = dataUrl.indexOf(",");
    return commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : "";
  }

  async function renderPdfPageImage(attachmentItem, pageNumber, explicitWin, { scale = 1.75, maxDim = 1600 } = {}) {
    const { pdfDoc, win } = await openPdfDoc(attachmentItem, explicitWin);
    const doc = win.document;
    try {
      const targetPage = Math.max(1, Math.min(pdfDoc.numPages, Number(pageNumber) || 1));
      const page = await pdfDoc.getPage(targetPage);
      try {
        const rawViewport = page.getViewport({ scale });
        let finalScale = scale;
        const largest = Math.max(rawViewport.width, rawViewport.height);
        if (largest > maxDim) {
          finalScale = (scale * maxDim) / largest;
        }
        const viewport = finalScale === scale ? rawViewport : page.getViewport({ scale: finalScale });
        const canvas = doc.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
        canvas.width = Math.max(1, Math.round(viewport.width));
        canvas.height = Math.max(1, Math.round(viewport.height));
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport }).promise;

        return {
          base64: canvasToJpegBase64(canvas, 0.88),
          mimeType: "image/jpeg",
          width: canvas.width,
          height: canvas.height,
          pageNumber: targetPage,
        };
      }
      finally {
        try {
          page.cleanup();
        }
        catch {}
      }
    }
    finally {
      try {
        await pdfDoc.destroy();
      }
      catch {}
    }
  }

  const PaperChatPdfContext = {
    extractPdfPages,
    renderPdfPageImage,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = PaperChatPdfContext;
  }
  if (root) {
    root.PaperChatPdfContext = PaperChatPdfContext;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
