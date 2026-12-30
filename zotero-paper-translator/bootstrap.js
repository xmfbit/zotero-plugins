/* global Zotero, Services, Components, APP_SHUTDOWN */

var PaperTranslatorInstance = null;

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
      Cc: Components.classes,
      Ci: Components.interfaces,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
    };

    Services.scriptloader.loadSubScript(baseURI + "src/core.js", scope);
    Services.scriptloader.loadSubScript(baseURI + "src/wrapperSource.js", scope);
    Services.scriptloader.loadSubScript(baseURI + "src/runner.js", scope);
    Services.scriptloader.loadSubScript(baseURI + "src/plugin.js", scope);

    const PluginClass = scope.PaperTranslatorPlugin || globalThis.PaperTranslatorPlugin;
    if (!PluginClass) {
      throw new Error("PaperTranslatorPlugin not exported after loadSubScript");
    }

    PaperTranslatorInstance = PluginClass.create({
      id,
      version,
      rootURI: baseURI,
    });
    Zotero.PaperTranslator = PaperTranslatorInstance;
    await PaperTranslatorInstance.startup();
  }
  catch (e) {
    Zotero.logError(e);
  }
}

function onMainWindowLoad({ window }) {
  PaperTranslatorInstance?.onMainWindowLoad(window);
}

function onMainWindowUnload({ window }) {
  PaperTranslatorInstance?.onMainWindowUnload(window);
}

async function shutdown(data, reason) {
  if (typeof APP_SHUTDOWN !== "undefined" && reason === APP_SHUTDOWN) {
    return;
  }
  if (PaperTranslatorInstance) {
    await PaperTranslatorInstance.shutdown();
    PaperTranslatorInstance = null;
  }
  if (Zotero.PaperTranslator) {
    delete Zotero.PaperTranslator;
  }
}
