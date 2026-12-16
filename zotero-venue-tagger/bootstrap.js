/* global Zotero, Services, ChromeUtils, IOUtils, PathUtils, Components, APP_SHUTDOWN */

var VenueTaggerInstance = null;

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
      URL: typeof URL !== "undefined" ? URL : undefined,
      Cc: Components.classes,
      Ci: Components.interfaces,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
    };

    Services.scriptloader.loadSubScript(baseURI + "src/core.js", scope);
    Services.scriptloader.loadSubScript(baseURI + "src/providers.js", scope);
    Services.scriptloader.loadSubScript(baseURI + "src/plugin.js", scope);

    const PluginClass = scope.VenueTaggerPlugin || globalThis.VenueTaggerPlugin;
    if (!PluginClass) {
      throw new Error("VenueTaggerPlugin not exported after loadSubScript");
    }

    VenueTaggerInstance = PluginClass.create({
      id,
      version,
      rootURI: baseURI,
    });
    Zotero.VenueTagger = VenueTaggerInstance;
    await VenueTaggerInstance.startup();
  }
  catch (e) {
    Zotero.logError(e);
  }
}

function onMainWindowLoad({ window }) {
  VenueTaggerInstance?.onMainWindowLoad(window);
}

function onMainWindowUnload({ window }) {
  VenueTaggerInstance?.onMainWindowUnload(window);
}

async function shutdown(data, reason) {
  if (typeof APP_SHUTDOWN !== "undefined" && reason === APP_SHUTDOWN) {
    return;
  }
  if (VenueTaggerInstance) {
    await VenueTaggerInstance.shutdown();
    VenueTaggerInstance = null;
  }
  if (Zotero.VenueTagger) {
    delete Zotero.VenueTagger;
  }
}
