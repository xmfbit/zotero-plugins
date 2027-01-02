/* global Zotero, ChromeUtils, Services, IOUtils, PathUtils, Ci, PaperChatCore */

(function (root) {
  "use strict";

  let _Subprocess = null;
  function getSubprocess() {
    if (!_Subprocess) {
      const mod = ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs");
      _Subprocess = mod.Subprocess;
    }
    return _Subprocess;
  }

  function getHomeDir() {
    try {
      const envHome = Services?.env?.get("HOME");
      if (envHome) return envHome;
    }
    catch {}
    try {
      if (typeof PathUtils !== "undefined" && PathUtils.homeDir) {
        return PathUtils.homeDir;
      }
    }
    catch {}
    try {
      return Services.dirsvc.get("Home", Ci.nsIFile).path;
    }
    catch {}
    return "";
  }

  async function listNvmNodeVersions(homeDir) {
    if (!homeDir) return [];
    const nvmDir = PathUtils.join(homeDir, ".nvm", "versions", "node");
    try {
      if (!(await IOUtils.exists(nvmDir))) return [];
      const children = await IOUtils.getChildren(nvmDir);
      return children.map((p) => PathUtils.filename(p)).filter(Boolean);
    }
    catch {
      return [];
    }
  }

  async function findQmdBinary(configuredPath = "") {
    const homeDir = getHomeDir();
    const nvmVersions = await listNvmNodeVersions(homeDir);
    const candidates = PaperChatCore.buildCandidateQmdPaths(homeDir, configuredPath, nvmVersions);
    for (const p of candidates) {
      try {
        if (await IOUtils.exists(p)) {
          return p;
        }
      }
      catch {}
    }
    return null;
  }

  function buildQmdEnv(qmdBinaryPath) {
    const homeDir = getHomeDir();
    const extraDirs = [];
    if (qmdBinaryPath) {
      const binDir = PathUtils.parent(qmdBinaryPath);
      if (binDir) extraDirs.push(binDir);
    }
    extraDirs.push("/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin");

    let currentPath = "";
    try {
      currentPath = Services?.env?.get("PATH") || "";
    }
    catch {}

    const parts = [];
    const seen = new Set();
    for (const d of [...extraDirs, ...currentPath.split(":")]) {
      const clean = String(d || "").trim();
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        parts.push(clean);
      }
    }

    const env = {
      PATH: parts.join(":"),
      LC_ALL: "en_US.UTF-8",
      LANG: "en_US.UTF-8",
    };
    if (homeDir) {
      env.HOME = homeDir;
    }
    return env;
  }

  async function readAllPipe(pipe) {
    if (!pipe) return "";
    let out = "";
    let chunk = "";
    while ((chunk = await pipe.readString())) {
      out += chunk;
    }
    return out;
  }

  async function runQmd(args, { qmdPath = "", timeoutMs = 45000 } = {}) {
    const binaryPath = await findQmdBinary(qmdPath);
    if (!binaryPath) {
      throw new Error("未找到 qmd 可执行文件，请在设置中指定路径或确认已安装 qmd");
    }

    const Subprocess = getSubprocess();
    const homeDir = getHomeDir();
    const proc = await Subprocess.call({
      command: binaryPath,
      arguments: args,
      workdir: homeDir || undefined,
      environment: buildQmdEnv(binaryPath),
      environmentAppend: true,
      stdout: "pipe",
      stderr: "pipe",
    });

    let timedOut = false;
    const timer = timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          try {
            proc.kill();
          }
          catch {}
        }, timeoutMs)
      : null;

    try {
      const [stdout, stderr, waitRes] = await Promise.all([
        readAllPipe(proc.stdout),
        readAllPipe(proc.stderr),
        proc.wait(),
      ]);
      if (timedOut) {
        throw new Error(`qmd 执行超时 (${Math.round(timeoutMs / 1000)}s)`);
      }
      return {
        exitCode: waitRes.exitCode,
        stdout,
        stderr,
        binaryPath,
      };
    }
    finally {
      if (timer) clearTimeout(timer);
    }
  }

  function stripHtmlToText(html) {
    return String(html || "")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<\/(?:p|div|li|h[1-6]|tr|pre|blockquote)>/gi, "\n")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, "")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function formatCreators(item) {
    try {
      const creators = item.getCreators ? item.getCreators() : [];
      return creators
        .map((c) => [c.firstName, c.lastName].filter(Boolean).join(" ").trim() || c.name || "")
        .filter(Boolean)
        .join(", ");
    }
    catch {
      return "";
    }
  }

  function getDefaultMirrorDir() {
    const homeDir = getHomeDir();
    if (!homeDir) {
      throw new Error("Cannot determine HOME directory for QMD mirror");
    }
    return PathUtils.join(homeDir, ".cache", "zotero-paper-chat", "qmd-papers");
  }

  async function ensureQmdCollection({ collectionName, mirrorDir, qmdPath }) {
    const listRes = await runQmd(["collection", "list"], { qmdPath, timeoutMs: 20000 });
    const hasCollection = new RegExp(`(^|\\s)${collectionName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\s|$|:)`, "m").test(
      listRes.stdout
    );
    if (!hasCollection) {
      const addRes = await runQmd(
        ["collection", "add", mirrorDir, "--name", collectionName],
        { qmdPath, timeoutMs: 30000 }
      );
      if (addRes.exitCode !== 0) {
        throw new Error(`qmd collection add failed: ${addRes.stderr || addRes.stdout}`);
      }
    }
  }

  async function syncZoteroLibraryToQmd({
    collectionName = "papers",
    mirrorDir = "",
    runEmbed = false,
    qmdPath = "",
    onProgress,
  } = {}) {
    const targetDir = mirrorDir ? String(mirrorDir).trim() : getDefaultMirrorDir();
    await IOUtils.makeDirectory(targetDir, { ignoreExisting: true, createAncestors: true });

    const statePath = PathUtils.join(targetDir, "sync-state.json");
    let syncState = {};
    try {
      if (await IOUtils.exists(statePath)) {
        syncState = JSON.parse(await IOUtils.readUTF8(statePath)) || {};
      }
    }
    catch {
      syncState = {};
    }

    const libraryID = Zotero.Libraries.userLibraryID;
    const allItems = await Zotero.Items.getAll(libraryID, true, false, false);
    const regularItems = allItems.filter((it) => it && !it.deleted && it.isRegularItem && it.isRegularItem());

    let written = 0;
    let skipped = 0;
    const activeKeys = new Set();

    for (let idx = 0; idx < regularItems.length; idx++) {
      const item = regularItems[idx];
      const key = item.key;
      activeKeys.add(key);

      const mdPath = PathUtils.join(targetDir, `${key}.md`);
      // Child data can change without touching the regular item's dateModified.
      // Snapshot the cheap cache metadata before the early skip; only read
      // full-text cache contents when rebuilding the Markdown.
      const notes = (await Zotero.Items.getAsync(item.getNotes(false)))
        .filter((n) => n && !n.deleted);
      const attachments = await Zotero.Items.getAsync(item.getAttachments(false));
      const cacheEntries = [];
      let retryNeeded = false;
      for (const att of attachments) {
        if (!att || att.deleted || !att.isPDFAttachment || !att.isPDFAttachment()) continue;
        try {
          // For linked PDFs, Zotero keeps the text cache in its own attachment
          // storage directory, not alongside the linked file.
          const ftPath = Zotero.Fulltext.getItemCacheFile(att).path;
          if (!(await IOUtils.exists(ftPath))) {
            cacheEntries.push({ key: att.key, path: ftPath, present: false });
            continue;
          }
          const { size, lastModified } = await IOUtils.stat(ftPath);
          cacheEntries.push({ key: att.key, path: ftPath, present: true, size, lastModified });
          if (!Number.isFinite(size) || !Number.isFinite(lastModified)) retryNeeded = true;
        }
        catch {
          // A transient lookup/stat failure must not mark this item current.
          retryNeeded = true;
        }
      }

      // Versioned signature invalidates the legacy parent-timestamp sync state
      // once, so previously omitted text is recovered on the next sync.
      const signature = JSON.stringify([
        2,
        String(item.dateModified || ""),
        notes.map((n) => [n.key, String(n.dateModified || "")]),
        cacheEntries,
      ]);
      const mdExists = await IOUtils.exists(mdPath);
      if (!retryNeeded && mdExists && syncState[key] === signature) {
        skipped++;
        continue;
      }

      if (typeof onProgress === "function" && idx % 10 === 0) {
        onProgress(`导出论文到 Markdown (${idx + 1}/${regularItems.length})...`);
      }

      const notesTexts = notes
        .map((n) => stripHtmlToText(n.getNote()))
        .filter(Boolean);

      let fulltext = "";
      for (const cache of cacheEntries) {
        if (!cache.present) continue;
        try {
          const ftContent = await IOUtils.readUTF8(cache.path);
          if (ftContent && ftContent.trim()) {
            fulltext = ftContent.trim();
            break;
          }
        }
        catch {
          retryNeeded = true;
        }
      }

      const dateStr = String(item.getField("date") || "");
      const yearMatch = dateStr.match(/\b(\d{4})\b/);
      const itemMeta = {
        itemKey: key,
        title: String(item.getField("title") || "").trim(),
        authors: formatCreators(item),
        year: yearMatch ? yearMatch[1] : dateStr,
        venue: String(item.getField("publicationTitle") || item.getField("proceedingsTitle") || item.getField("conferenceName") || "").trim(),
        abstract: String(item.getField("abstractNote") || "").trim(),
      };

      const mdContent = PaperChatCore.buildQmdMirrorMarkdown(itemMeta, notesTexts, fulltext);
      await IOUtils.writeUTF8(mdPath, mdContent);
      syncState[key] = retryNeeded ? null : signature;
      written++;
    }

    // Prune deleted items from mirrorDir
    for (const oldKey of Object.keys(syncState)) {
      if (!activeKeys.has(oldKey)) {
        try {
          const oldPath = PathUtils.join(targetDir, `${oldKey}.md`);
          if (await IOUtils.exists(oldPath)) await IOUtils.remove(oldPath);
        }
        catch {}
        delete syncState[oldKey];
      }
    }

    await IOUtils.writeUTF8(statePath, JSON.stringify(syncState, null, 2));

    if (typeof onProgress === "function") {
      onProgress(`正在更新 QMD collection "${collectionName}"...`);
    }
    await ensureQmdCollection({ collectionName, mirrorDir: targetDir, qmdPath });

    const updateRes = await runQmd(["update"], { qmdPath, timeoutMs: 120000 });
    if (updateRes.exitCode !== 0) {
      throw new Error(`qmd update failed: ${updateRes.stderr || updateRes.stdout}`);
    }

    let embedded = false;
    if (runEmbed) {
      if (typeof onProgress === "function") {
        onProgress(`正在生成向量索引 (qmd embed)...`);
      }
      const embedRes = await runQmd(["embed", "-c", collectionName], { qmdPath, timeoutMs: 600000 });
      if (embedRes.exitCode !== 0) {
        throw new Error(`qmd embed failed: ${embedRes.stderr || embedRes.stdout}`);
      }
      embedded = true;
    }

    return {
      total: regularItems.length,
      written,
      skipped,
      collectionName,
      mirrorDir: targetDir,
      embedded,
    };
  }

  async function searchQmdPapers({
    query,
    collectionName = "papers",
    mode = "search",
    limit = 6,
    qmdPath = "",
  }) {
    const cleanQuery = String(query || "").trim();
    if (!cleanQuery) return [];

    let args;
    if (mode === "query") {
      args = ["query", cleanQuery, "-c", collectionName, "--json", "-n", String(limit)];
    }
    else if (mode === "query-fast") {
      args = ["query", cleanQuery, "-c", collectionName, "--no-rerank", "--json", "-n", String(limit)];
    }
    else {
      args = ["search", cleanQuery, "-c", collectionName, "--json", "-n", String(limit)];
    }

    const timeoutMs = mode === "search" ? 20000 : 90000;
    const res = await runQmd(args, { qmdPath, timeoutMs });
    if (res.exitCode !== 0) {
      throw new Error(res.stderr || res.stdout || `qmd exited with ${res.exitCode}`);
    }
    return PaperChatCore.parseQmdJsonOutput(res.stdout);
  }

  const PaperChatQmd = {
    findQmdBinary,
    buildQmdEnv,
    runQmd,
    getDefaultMirrorDir,
    syncZoteroLibraryToQmd,
    searchQmdPapers,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = PaperChatQmd;
  }
  if (root) {
    root.PaperChatQmd = PaperChatQmd;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
