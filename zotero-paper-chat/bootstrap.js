/* global Zotero, Services, ChromeUtils, IOUtils, PathUtils, Components, APP_SHUTDOWN */

var PaperChatInstance = null;

function install() {}

function uninstall() {}

async function startup({ id, version, rootURI, resourceURI }) {
  try {
    await Zotero.initializationPromise;
    await Zotero.uiReadyPromise;

    const baseURI = rootURI || (resourceURI && resourceURI.spec);
    const scope = {
      Zotero,
      Services,
      ChromeUtils,
      IOUtils,
      PathUtils,
      Components,
      Blob: typeof Blob !== "undefined" ? Blob : undefined,
      Uint8Array: typeof Uint8Array !== "undefined" ? Uint8Array : undefined,
      btoa: typeof btoa !== "undefined" ? btoa : undefined,
      URL: typeof URL !== "undefined" ? URL : undefined,
      TextDecoder: typeof TextDecoder !== "undefined" ? TextDecoder : undefined,
      TextEncoder: typeof TextEncoder !== "undefined" ? TextEncoder : undefined,
      Cc: Components.classes,
      Ci: Components.interfaces,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
    };
    scope.globalThis = scope;
    scope.self = scope;

    Services.scriptloader.loadSubScript(baseURI + "vendor/katex/katex.min.js", scope);
    Services.scriptloader.loadSubScript(baseURI + "src/core.js", scope);
    Services.scriptloader.loadSubScript(baseURI + "src/markdown.js", scope);
    Services.scriptloader.loadSubScript(baseURI + "src/llm.js", scope);
    Services.scriptloader.loadSubScript(baseURI + "src/pdfContext.js", scope);
    Services.scriptloader.loadSubScript(baseURI + "src/qmd.js", scope);
    Services.scriptloader.loadSubScript(baseURI + "src/plugin.js", scope);

    const PluginClass = scope.PaperChatPlugin || globalThis.PaperChatPlugin;
    if (!PluginClass) {
      throw new Error("PaperChatPlugin not exported after loadSubScript");
    }

    PaperChatInstance = PluginClass.create({
      id,
      version,
      rootURI: baseURI,
    });
    Zotero.PaperChat = PaperChatInstance;
    await PaperChatInstance.startup();
  }
  catch (e) {
    Zotero.logError(e);
  }
}

function onMainWindowLoad({ window }) {
  PaperChatInstance?.onMainWindowLoad(window);
}

function onMainWindowUnload({ window }) {
  PaperChatInstance?.onMainWindowUnload(window);
}

async function shutdown(data, reason) {
  if (typeof APP_SHUTDOWN !== "undefined" && reason === APP_SHUTDOWN) {
    return;
  }
  if (PaperChatInstance) {
    await PaperChatInstance.shutdown();
    PaperChatInstance = null;
  }
  if (Zotero.PaperChat) {
    delete Zotero.PaperChat;
  }
}
