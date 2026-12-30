"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const core = require("../src/core.js");
const wrapperSource = require("../src/wrapperSource.js");

function testNormalizeOpenAICompatBaseUrl() {
  assert.strictEqual(
    core.normalizeOpenAICompatBaseUrl("gemini", ""),
    "https://generativelanguage.googleapis.com/v1beta/openai"
  );
  assert.strictEqual(
    core.normalizeOpenAICompatBaseUrl("gemini", "https://generativelanguage.googleapis.com"),
    "https://generativelanguage.googleapis.com/v1beta/openai"
  );
  assert.strictEqual(
    core.normalizeOpenAICompatBaseUrl("gemini", "https://generativelanguage.googleapis.com/v1beta/"),
    "https://generativelanguage.googleapis.com/v1beta/openai"
  );
  assert.strictEqual(
    core.normalizeOpenAICompatBaseUrl("gemini", "https://my-proxy.example.com/v1/"),
    "https://my-proxy.example.com/v1"
  );
  assert.strictEqual(
    core.normalizeOpenAICompatBaseUrl("openai", ""),
    "https://api.openai.com/v1"
  );
  assert.strictEqual(
    core.normalizeOpenAICompatBaseUrl("openai", "https://api.openai.com/v1/"),
    "https://api.openai.com/v1"
  );
}

function testDefaultModelsAndResolveProviderConfig() {
  assert.strictEqual(core.DEFAULT_PREFS.provider, "openai");
  assert.strictEqual(core.DEFAULT_PREFS.openaiModel, "gpt-6-luna");
  assert.strictEqual(core.DEFAULT_PREFS.geminiModel, "gemini-4-neon");
  assert.strictEqual(core.DEFAULT_PREFS.skipAlgorithms, true);
  assert.strictEqual(core.DEFAULT_PREFS.skipReferences, true);
  assert(core.OPENAI_MODELS.includes("gpt-6-luna"));
  assert(core.OPENAI_MODELS.includes("gpt-6.3-astra"));
  assert(core.OPENAI_MODELS.every((m) => /^gpt-6/i.test(m)));
  assert(core.GEMINI_MODELS.includes("gemini-4-neon"));
  assert(core.GEMINI_MODELS.every((m) => /^gemini-4-/i.test(m)));

  const cfgDefaultOpenAI = core.resolveProviderConfig(
    { openaiApiKey: "" },
    { openaiApiKey: "sk-alphaxiv-key" }
  );
  assert.strictEqual(cfgDefaultOpenAI.provider, "openai");
  assert.strictEqual(cfgDefaultOpenAI.apiKey, "sk-alphaxiv-key");
  assert.strictEqual(cfgDefaultOpenAI.model, "gpt-6-luna");
  assert.strictEqual(cfgDefaultOpenAI.keySource, "alphaxivSummary");

  const cfgFallbackGemini = core.resolveProviderConfig(
    { provider: "gemini", geminiApiKey: "" },
    {
      geminiApiKey: "AIza-alphaxiv-key",
      geminiBaseUrl: "https://generativelanguage.googleapis.com",
    }
  );
  assert.strictEqual(cfgFallbackGemini.provider, "gemini");
  assert.strictEqual(cfgFallbackGemini.apiKey, "AIza-alphaxiv-key");
  assert.strictEqual(cfgFallbackGemini.model, "gemini-4-neon");
  assert.strictEqual(cfgFallbackGemini.keySource, "alphaxivSummary");
  assert.strictEqual(
    cfgFallbackGemini.baseUrl,
    "https://generativelanguage.googleapis.com/v1beta/openai"
  );

  const cfgOwn = core.resolveProviderConfig(
    {
      provider: "openai",
      openaiApiKey: "sk-own-key",
      openaiModel: "gpt-6.2-astra",
      openaiBaseUrl: "https://custom.openai.local/v1/",
    },
    { openaiApiKey: "sk-alphaxiv-key" }
  );
  assert.strictEqual(cfgOwn.provider, "openai");
  assert.strictEqual(cfgOwn.apiKey, "sk-own-key");
  assert.strictEqual(cfgOwn.keySource, "plugin");
  assert.strictEqual(cfgOwn.model, "gpt-6.2-astra");
  assert.strictEqual(cfgOwn.baseUrl, "https://custom.openai.local/v1");
}

function testBuildBabeldocArgsAndRedact() {
  const providerConfig = {
    provider: "openai",
    apiKey: "sk-SecretKey123",
    model: "gpt-6-luna",
    baseUrl: "https://api.openai.com/v1",
  };

  const monoArgs = core.buildBabeldocArgs({
    inputPath: "/tmp/in.pdf",
    outputDir: "/tmp/out",
    providerConfig,
    outputMode: "mono",
    sourceLang: "en",
    targetLang: "zh",
    qps: 4,
    extraArgs: "--translate-table-text --custom-system-prompt 'keep terms'",
  });

  assert(monoArgs.includes("--no-dual"));
  assert(!monoArgs.includes("--no-mono"));
  assert(monoArgs.includes("--watermark-output-mode"));
  assert.strictEqual(monoArgs[monoArgs.indexOf("--watermark-output-mode") + 1], "no_watermark");
  assert(monoArgs.includes("--openai"));
  assert(monoArgs.includes("--translate-table-text"));
  assert.strictEqual(monoArgs[monoArgs.indexOf("--custom-system-prompt") + 1], "keep terms");

  const dualArgs = core.buildBabeldocArgs({
    inputPath: "/tmp/in.pdf",
    outputDir: "/tmp/out",
    providerConfig,
    outputMode: "dual",
  });
  assert(dualArgs.includes("--no-mono"));
  assert(!dualArgs.includes("--no-dual"));

  const bothArgs = core.buildBabeldocArgs({
    inputPath: "/tmp/in.pdf",
    outputDir: "/tmp/out",
    providerConfig,
    outputMode: "both",
  });
  assert(!bothArgs.includes("--no-mono"));
  assert(!bothArgs.includes("--no-dual"));

  const logged = core.redactCommandForLog("/Users/me/.local/bin/babeldoc", monoArgs);
  assert(!logged.includes("sk-SecretKey123"));
  assert(logged.includes("--openai-api-key ***"));
}

function testAttachmentNamesAndSelection() {
  assert.strictEqual(core.isTranslatedPdfName("Attention [ZH].pdf"), true);
  assert.strictEqual(core.isTranslatedPdfName("Attention [ZH-EN].pdf"), true);
  assert.strictEqual(core.isTranslatedPdfName("paper.no_watermark.zh.mono.pdf"), true);
  assert.strictEqual(core.isTranslatedPdfName("Attention Is All You Need.pdf"), false);

  assert.strictEqual(
    core.buildOutputAttachmentTitle("Attention Is All You Need.pdf", "mono"),
    "Attention Is All You Need [ZH].pdf"
  );
  assert.strictEqual(
    core.buildOutputAttachmentTitle("Attention [ZH]", "dual"),
    "Attention [ZH-EN].pdf"
  );

  const selectedMono = core.selectOutputPdfFiles(
    ["/tmp/out/in.zh.mono.pdf", "/tmp/out/in.no_watermark.zh.mono.pdf"],
    "mono"
  );
  assert.deepStrictEqual(selectedMono, [
    { variant: "mono", path: "/tmp/out/in.no_watermark.zh.mono.pdf" },
  ]);

  const selectedBoth = core.selectOutputPdfFiles(
    ["/tmp/out/in.no_watermark.zh.mono.pdf", "/tmp/out/in.no_watermark.zh.dual.pdf"],
    "both"
  );
  assert.deepStrictEqual(selectedBoth, [
    { variant: "mono", path: "/tmp/out/in.no_watermark.zh.mono.pdf" },
    { variant: "dual", path: "/tmp/out/in.no_watermark.zh.dual.pdf" },
  ]);

  const fallbackSingle = core.selectOutputPdfFiles(["/tmp/out/custom_output.pdf"], "mono");
  assert.deepStrictEqual(fallbackSingle, [
    { variant: "mono", path: "/tmp/out/custom_output.pdf" },
  ]);
}

function testProgressCandidateShebangAndWrapperParity() {
  const p1 = core.parseBabeldocProgressLine("Translating paragraphs... 42%");
  assert.deepStrictEqual(p1, {
    percent: 42,
    stage: "调用大模型翻译",
    line: "Translating paragraphs... 42%",
  });

  const paths = core.getCandidateBabeldocPaths("/Users/meifeng", "/custom/babeldoc");
  assert.strictEqual(paths[0], "/custom/babeldoc");
  assert(paths.includes("/Users/meifeng/.local/bin/babeldoc"));
  assert(paths.includes("/opt/homebrew/bin/babeldoc"));

  assert.strictEqual(
    core.parsePythonFromShebang("#!/Users/me/.local/share/uv/tools/babeldoc/bin/python\n# -*- coding: utf-8 -*-"),
    "/Users/me/.local/share/uv/tools/babeldoc/bin/python"
  );
  assert.strictEqual(
    core.parsePythonFromShebang("#!/usr/bin/env python3\nimport sys"),
    "python3"
  );
  assert.strictEqual(core.parsePythonFromShebang("import sys"), null);

  assert.strictEqual(
    core.extractWrapperErrorSummary(["some info", "PREFLIGHT_ERROR: AuthenticationError: Invalid key"]),
    "AuthenticationError: Invalid key"
  );
  assert.strictEqual(
    core.extractWrapperErrorSummary(["TRANSLATION_VERIFICATION_FAILED: 0 Chinese characters"]),
    "0 Chinese characters"
  );
  assert.strictEqual(core.extractWrapperErrorSummary(["normal log"]), null);

  const pyPath = path.join(__dirname, "..", "src", "babeldoc_wrapper.py");
  const pyContents = fs.readFileSync(pyPath, "utf8");
  assert.strictEqual(wrapperSource, pyContents, "wrapperSource.js must match babeldoc_wrapper.py");
}

testNormalizeOpenAICompatBaseUrl();
testDefaultModelsAndResolveProviderConfig();
testBuildBabeldocArgsAndRedact();
testAttachmentNamesAndSelection();
testProgressCandidateShebangAndWrapperParity();
console.log("All zotero-paper-translator core tests passed.");
