/* global Zotero, AlphaXivCore, Services */

(function (root) {
  "use strict";

  const PDFJS_MODULE_URL = "resource://zotero/reader/pdf/build/pdf.mjs";
  const PDFJS_WORKER_URL = "resource://zotero/reader/pdf/build/pdf.worker.mjs";
  const PDFJS_CMAP_URL = "resource://zotero/reader/pdf/web/cmaps/";
  const PDFJS_FONT_URL = "resource://zotero/reader/pdf/web/standard_fonts/";
  const PDFJS_WASM_URL = "resource://zotero/reader/pdf/web/wasm/";

  function getMainWindow() {
    const win =
      (typeof Zotero !== "undefined" && Zotero.getMainWindows && Zotero.getMainWindows()[0]) ||
      (typeof Services !== "undefined" && Services.wm && Services.wm.getMostRecentWindow("navigator:browser"));
    if (!win || !win.document) {
      throw new Error("No Zotero window available for PDF.js rendering");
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

      const cbName = "__alphaXivPdfJsReady_" + Date.now() + "_" + Math.floor(Math.random() * 1e6);
      const errName = "__alphaXivPdfJsErr_" + Date.now() + "_" + Math.floor(Math.random() * 1e6);
      const script = doc.createElementNS("http://www.w3.org/1999/xhtml", "script");
      script.type = "module";

      const cleanup = () => {
        try {
          delete win[cbName];
        }
        catch {}
        try {
          delete win[errName];
        }
        catch {}
        try {
          script.remove();
        }
        catch {}
      };

      win[cbName] = (mod) => {
        cleanup();
        win.__alphaXivPdfJs = configurePdfJs(mod);
        resolve(win.__alphaXivPdfJs);
      };
      win[errName] = (errMsg) => {
        cleanup();
        reject(new Error(errMsg || "Module script failed to load pdf.mjs"));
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
    if (win.__alphaXivPdfJs) {
      return configurePdfJs(win.__alphaXivPdfJs);
    }

    let importErr = null;
    try {
      const mod = await win.Function("url", "return import(url);")(PDFJS_MODULE_URL);
      if (mod && typeof mod.getDocument === "function") {
        win.__alphaXivPdfJs = configurePdfJs(mod);
        return win.__alphaXivPdfJs;
      }
    }
    catch (e) {
      importErr = e;
    }

    try {
      return await loadViaModuleScript(win);
    }
    catch (scriptErr) {
      const msg1 = importErr ? importErr.message || String(importErr) : "unknown";
      const msg2 = scriptErr ? scriptErr.message || String(scriptErr) : "unknown";
      throw new Error(`Failed to load Zotero pdf.mjs (win.Function import: ${msg1}; module script: ${msg2})`);
    }
  }

  function canvasToPngBlob(canvas) {
    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error("canvas.toBlob returned null"));
      }, "image/png");
    });
  }

  async function cropFiguresFromPdf(pdfBytes, figures, { scale = 2.0, pad = 0.015 } = {}) {
    const results = new Map();
    if (!pdfBytes || !pdfBytes.length || !Array.isArray(figures) || figures.length === 0) {
      return results;
    }

    const targets = figures.filter(
      (f) => f && f.id && Number.isInteger(Number(f.page)) && Number(f.page) > 0 && f.bbox
    );
    if (targets.length === 0) return results;

    const win = getMainWindow();
    const doc = win.document;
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
    const pageCache = new Map();

    try {
      for (const fig of targets) {
        const pageNum = Number(fig.page);
        if (pageNum < 1 || pageNum > pdfDoc.numPages) continue;

        const norm = AlphaXivCore.normalizeBbox(fig.bbox, pad);
        if (!norm) continue;

        let pageCanvas = pageCache.get(pageNum);
        if (!pageCanvas) {
          const page = await pdfDoc.getPage(pageNum);
          try {
            const viewport = page.getViewport({ scale });
            pageCanvas = doc.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
            pageCanvas.width = Math.max(1, Math.round(viewport.width));
            pageCanvas.height = Math.max(1, Math.round(viewport.height));
            const ctx = pageCanvas.getContext("2d");
            await page.render({ canvasContext: ctx, viewport }).promise;
            pageCache.set(pageNum, pageCanvas);
          }
          finally {
            try {
              page.cleanup();
            }
            catch {}
          }
        }

        const sx = Math.max(0, Math.floor(norm.x1 * pageCanvas.width));
        const sy = Math.max(0, Math.floor(norm.y1 * pageCanvas.height));
        const sw = Math.min(pageCanvas.width - sx, Math.max(1, Math.ceil((norm.x2 - norm.x1) * pageCanvas.width)));
        const sh = Math.min(pageCanvas.height - sy, Math.max(1, Math.ceil((norm.y2 - norm.y1) * pageCanvas.height)));
        if (sw < 16 || sh < 16) continue;

        const cropCanvas = doc.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
        cropCanvas.width = sw;
        cropCanvas.height = sh;
        const cropCtx = cropCanvas.getContext("2d");
        cropCtx.drawImage(pageCanvas, sx, sy, sw, sh, 0, 0, sw, sh);

        const blob = await canvasToPngBlob(cropCanvas);
        results.set(String(fig.id).trim().toUpperCase(), {
          blob,
          caption: fig.caption || "",
          page: pageNum,
          width: sw,
          height: sh,
        });
      }
    }
    finally {
      pageCache.clear();
      try {
        await pdfDoc.destroy();
      }
      catch {}
    }

    return results;
  }

  const exported = {
    cropFiguresFromPdf,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = exported;
  }
  root.AlphaXivPdfFigures = exported;
})(this);
