/* global Zotero, Services, Components, APP_SHUTDOWN */

var AlphaXivSummaryInstance = null;

function install() {}

function uninstall() {}

async function startup({ id, version, rootURI, resourceURI }) {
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
    Cc: Components.classes,
    Ci: Components.interfaces,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  };

  Services.scriptloader.loadSubScript(baseURI + "src/core.js", scope);
  Services.scriptloader.loadSubScript(baseURI + "src/plugin.js", scope);

  AlphaXivSummaryInstance = scope.AlphaXivSummaryPlugin.create({
    id,
    version,
    rootURI: baseURI,
  });
  Zotero.AlphaXivSummary = AlphaXivSummaryInstance;
  await AlphaXivSummaryInstance.startup();
}

function onMainWindowLoad({ window }) {
  AlphaXivSummaryInstance?.onMainWindowLoad(window);
}

function onMainWindowUnload({ window }) {
  AlphaXivSummaryInstance?.onMainWindowUnload(window);
}

async function shutdown({ reason }) {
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
