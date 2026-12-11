/* global Zotero, Services, Components, APP_SHUTDOWN */

var AlphaXivSummaryInstance = null;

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
      Cc: Components.classes,
      Ci: Components.interfaces,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
    };

    Services.scriptloader.loadSubScript(baseURI + "src/core.js", scope);
    Services.scriptloader.loadSubScript(baseURI + "src/plugin.js", scope);

    const PluginClass = scope.AlphaXivSummaryPlugin || globalThis.AlphaXivSummaryPlugin;
    if (!PluginClass) {
      throw new Error("AlphaXivSummaryPlugin not exported after loadSubScript");
    }

    AlphaXivSummaryInstance = PluginClass.create({
      id,
      version,
      rootURI: baseURI,
    });
    Zotero.AlphaXivSummary = AlphaXivSummaryInstance;
    await AlphaXivSummaryInstance.startup();
  }
  catch (e) {
    Zotero.logError(e);
  }
}

function onMainWindowLoad({ window }) {
  AlphaXivSummaryInstance?.onMainWindowLoad(window);
}

function onMainWindowUnload({ window }) {
  AlphaXivSummaryInstance?.onMainWindowUnload(window);
}

async function shutdown(data, reason) {
  if (typeof APP_SHUTDOWN !== "undefined" && reason === APP_SHUTDOWN) {
    return;
  }
  if (AlphaXivSummaryInstance) {
    await AlphaXivSummaryInstance.shutdown();
    AlphaXivSummaryInstance = null;
  }
  if (Zotero.AlphaXivSummary) {
    delete Zotero.AlphaXivSummary;
  }
}
