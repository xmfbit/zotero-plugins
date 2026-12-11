/* global Zotero, Services, Components, APP_SHUTDOWN */

var ArxivUpdaterInstance = null;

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

  ArxivUpdaterInstance = scope.ArxivUpdaterPlugin.create({
    id,
    version,
    rootURI: baseURI,
  });
  Zotero.ArxivUpdater = ArxivUpdaterInstance;
  await ArxivUpdaterInstance.startup();
}

function onMainWindowLoad({ window }) {
  ArxivUpdaterInstance?.onMainWindowLoad(window);
}

function onMainWindowUnload({ window }) {
  ArxivUpdaterInstance?.onMainWindowUnload(window);
}

async function shutdown({ reason }) {
  if (typeof APP_SHUTDOWN !== "undefined" && reason === APP_SHUTDOWN) {
    return;
  }
  if (ArxivUpdaterInstance) {
    await ArxivUpdaterInstance.shutdown();
    ArxivUpdaterInstance = null;
  }
  if (Zotero.ArxivUpdater) {
    delete Zotero.ArxivUpdater;
  }
}
