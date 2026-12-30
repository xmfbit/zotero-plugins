/* global Zotero, ChromeUtils, Services, IOUtils, PathUtils, Ci, PaperTranslatorCore, PaperTranslatorWrapperSource */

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

  function buildSubprocessEnv(homeDir, extraEnv) {
    const extraDirs = [];
    if (homeDir) {
      extraDirs.push(`${homeDir}/.local/bin`);
      extraDirs.push(`${homeDir}/.local/share/uv/tools/babeldoc/bin`);
    }
    extraDirs.push("/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin");

    let currentPath = "";
    try {
      currentPath = Services?.env?.get("PATH") || "";
    }
    catch {}

    const parts = [];
    const seen = new Set();
    for (const dir of [...extraDirs, ...currentPath.split(":")]) {
      const d = dir.trim();
      if (d && !seen.has(d)) {
        seen.add(d);
        parts.push(d);
      }
    }

    return {
      PATH: parts.join(":"),
      PYTHONUNBUFFERED: "1",
      PYTHONIOENCODING: "utf-8",
      LC_ALL: "en_US.UTF-8",
      LANG: "en_US.UTF-8",
      ...(extraEnv || {}),
    };
  }

  async function findBabeldocBinary(configuredPath) {
    const homeDir = getHomeDir();
    const candidates = PaperTranslatorCore.getCandidateBabeldocPaths(homeDir, configuredPath);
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

  async function resolveBabeldocPython(babeldocBinaryPath) {
    const candidates = [];
    if (babeldocBinaryPath) {
      try {
        const scriptHead = await IOUtils.readUTF8(babeldocBinaryPath, { maxBytes: 512 });
        const shebangPy = PaperTranslatorCore.parsePythonFromShebang(scriptHead);
        if (shebangPy && shebangPy.startsWith("/")) {
          candidates.push(shebangPy);
        }
      }
      catch {}

      try {
        const parentDir = PathUtils.parent(babeldocBinaryPath);
        if (parentDir) {
          candidates.push(PathUtils.join(parentDir, "python"));
          candidates.push(PathUtils.join(parentDir, "python3"));
        }
      }
      catch {}
    }

    const homeDir = getHomeDir();
    if (homeDir) {
      candidates.push(`${homeDir}/.local/share/uv/tools/babeldoc/bin/python`);
      candidates.push(`${homeDir}/.local/share/uv/tools/babeldoc/bin/python3`);
    }

    const seen = new Set();
    for (const py of candidates) {
      if (!py || seen.has(py)) continue;
      seen.add(py);
      try {
        if (await IOUtils.exists(py)) {
          return py;
        }
      }
      catch {}
    }
    return null;
  }

  async function checkEnvironment(configuredPath) {
    const binaryPath = await findBabeldocBinary(configuredPath);
    if (!binaryPath) {
      return {
        ok: false,
        binaryPath: null,
        version: null,
        error: "未找到 babeldoc 可执行文件，请运行: uv tool install --python 3.12 BabelDOC",
      };
    }

    try {
      const Subprocess = getSubprocess();
      const homeDir = getHomeDir();
      const proc = await Subprocess.call({
        command: binaryPath,
        arguments: ["--version"],
        environment: buildSubprocessEnv(homeDir),
        environmentAppend: true,
        stdout: "pipe",
        stderr: "stdout",
      });

      let output = "";
      let chunk = "";
      while ((chunk = await proc.stdout.readString())) {
        output += chunk;
      }
      const { exitCode } = await proc.wait();
      const cleanOutput = output.trim();
      if (exitCode !== 0) {
        return {
          ok: false,
          binaryPath,
          version: null,
          error: cleanOutput || `babeldoc --version 退出码 ${exitCode}`,
        };
      }

      return {
        ok: true,
        binaryPath,
        version: cleanOutput || "babeldoc",
        error: null,
      };
    }
    catch (e) {
      return {
        ok: false,
        binaryPath,
        version: null,
        error: e?.message || String(e),
      };
    }
  }

  async function runBabeldoc({ binaryPath, args, workDir, wrapperOptions, onProgress }) {
    if (!binaryPath) {
      throw new Error("babeldoc binary path is empty");
    }

    const Subprocess = getSubprocess();
    const homeDir = getHomeDir();
    const safeCmd = PaperTranslatorCore.redactCommandForLog(binaryPath, args);
    const wOpts = wrapperOptions || {};
    const extraEnv = {
      ZOTERO_WRAPPER_SKIP_ALGORITHMS: wOpts.skipAlgorithms === false ? "0" : "1",
      ZOTERO_WRAPPER_SKIP_REFERENCES: wOpts.skipReferences === false ? "0" : "1",
    };

    let command = binaryPath;
    let finalArgs = args;
    const wrapperSrc =
      typeof PaperTranslatorWrapperSource === "string" ? PaperTranslatorWrapperSource : "";
    if (wrapperSrc && workDir) {
      const pythonPath = await resolveBabeldocPython(binaryPath);
      if (pythonPath) {
        const wrapperPath = PathUtils.join(workDir, "_babeldoc_wrapper.py");
        await IOUtils.writeUTF8(wrapperPath, wrapperSrc);
        command = pythonPath;
        finalArgs = [wrapperPath, ...args];
      }
    }

    Zotero.debug(`[Paper Translator] Running (${command}): ${safeCmd}`);

    const proc = await Subprocess.call({
      command,
      arguments: finalArgs,
      workdir: workDir || homeDir || undefined,
      environment: buildSubprocessEnv(homeDir, extraEnv),
      environmentAppend: true,
      stdout: "pipe",
      stderr: "stdout",
    });

    const tailLines = [];
    let buffer = "";
    let chunk = "";

    const handleLine = (rawLine) => {
      const line = rawLine.replace(/\r/g, "").trim();
      if (!line) return;
      tailLines.push(line);
      if (tailLines.length > 80) {
        tailLines.shift();
      }
      if (typeof onProgress === "function") {
        const parsed = PaperTranslatorCore.parseBabeldocProgressLine(line);
        if (parsed) {
          onProgress(parsed);
        }
      }
    };

    while ((chunk = await proc.stdout.readString())) {
      buffer += chunk;
      const parts = buffer.split(/[\r\n]+/);
      buffer = parts.pop() || "";
      for (const part of parts) {
        handleLine(part);
      }
    }
    if (buffer) {
      handleLine(buffer);
    }

    const { exitCode } = await proc.wait();
    if (exitCode !== 0) {
      const wrapperErr = PaperTranslatorCore.extractWrapperErrorSummary(tailLines);
      const tailSnippet = tailLines.slice(-12).join("\n");
      const headline = wrapperErr || `babeldoc exited with code ${exitCode}.`;
      throw new Error(
        `${headline}\nCommand: ${safeCmd}${tailSnippet ? `\nLogs:\n${tailSnippet}` : ""}`
      );
    }

    return {
      exitCode,
      tailLines,
    };
  }

  root.PaperTranslatorRunner = {
    getHomeDir,
    buildSubprocessEnv,
    findBabeldocBinary,
    resolveBabeldocPython,
    checkEnvironment,
    runBabeldoc,
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
