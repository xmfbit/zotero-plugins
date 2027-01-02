const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const PaperChatCore = require("../src/core.js");
const PaperChatMarkdown = require("../src/markdown.js");
const PaperChatLlm = require("../src/llm.js");

function loadSandboxedKatex() {
  const katexPath = path.join(__dirname, "../vendor/katex/katex.min.js");
  const code = fs.readFileSync(katexPath, "utf8");
  const scope = { console };
  scope.globalThis = scope;
  scope.self = scope;
  vm.runInNewContext(code, scope);
  assert.ok(scope.katex && typeof scope.katex.renderToString === "function", "katex must load in sandbox");
  return scope.katex;
}

function testKatexAndMarkdown() {
  const katex = loadSandboxedKatex();

  // Exact formula syntax from the user's screenshot: \[ ... \] and \( ... \)
  const screenshotSample = [
    "论文将原分数展开为：",
    "\\[",
    "Q_iK_j^\\top =\\gamma(Q_i)\\gamma(K_j)^\\top+\\Delta S_{ij}+b",
    "\\]",
    "其中 \\(\\Delta S_{ij}\\) 和 \\(b\\) 是由块均值产生的修正项（第 3 页，式 (5)）。",
  ].join("\n");

  const html = PaperChatMarkdown.renderMarkdown(screenshotSample, { katexImpl: katex });
  assert.ok(html.includes("katex-display"), "display \\[...\\] should render with katex-display");
  assert.ok(html.includes('class="katex"'), "inline \\(...\\) should render with katex");
  assert.ok(!html.includes("katex-error"), "KaTeX should render without errors");
  const withoutTexAnnotations = html
    .replace(/data-tex="[^"]*"/g, "")
    .replace(/<annotation[^>]*>[\s\S]*?<\/annotation>/g, "");
  assert.ok(!withoutTexAnnotations.includes("\\top") && !withoutTexAnnotations.includes("\\["), "raw LaTeX should not leak into rendered prose");
  assert.ok(html.includes('class="pc-page-ref" data-page="3"'), "Chinese page reference should become clickable");

  // Also test $$...$$, $...$, \begin{align}...\end{align}
  const mixed = [
    "Inline $x_i + y_j$ and equation:",
    "",
    "$$E = mc^2$$",
    "",
    "\\begin{align}",
    "a &= b + c \\\\",
    "d &= e + f",
    "\\end{align}",
  ].join("\n");
  const mixedHtml = PaperChatMarkdown.renderMarkdown(mixed, { katexImpl: katex });
  assert.ok(mixedHtml.includes("katex-display"), "align and $$ should render as display katex");
  assert.ok(mixedHtml.includes("pc-math-inline"), "inline $...$ should render");

  // Currency safety: must NOT render $5 and $10 or $100 as math
  const currency = "It costs $100 total, or between $5 and $10 per unit.";
  const currencyHtml = PaperChatMarkdown.renderMarkdown(currency, { katexImpl: katex });
  assert.ok(!currencyHtml.includes("pc-math-inline"), "currency amounts must not be parsed as math");
  assert.ok(currencyHtml.includes("$100") && currencyHtml.includes("$5"), "currency text should stay intact");

  // Code block protection & XSS escaping
  const codeAndXss = [
    "Use `$x$` literally and <script>alert(1)</script> safely.",
    "",
    "```python",
    "price = '$100'  # \\[not math\\]",
    "```",
  ].join("\n");
  const safeHtml = PaperChatMarkdown.renderMarkdown(codeAndXss, { katexImpl: katex });
  assert.ok(!safeHtml.includes("<script>"), "raw <script> must be escaped");
  assert.ok(safeHtml.includes("&lt;script&gt;"), "escaped script text preserved");
  assert.ok(safeHtml.includes("pc-code-block") && safeHtml.includes("\\[not math\\]"), "code block math should stay unrendered");

  // Tables and item refs
  const tableMd = [
    "| Model | Acc | Ref |",
    "| :--- | ---: | :---: |",
    "| Ours | 95.2 | [item:ABCD1234] |",
  ].join("\n");
  const tableHtml = PaperChatMarkdown.renderMarkdown(tableMd, { katexImpl: katex });
  assert.ok(tableHtml.includes("<table>") && tableHtml.includes('data-item-key="ABCD1234"'));

  // Zotero note HTML conversion
  const noteHtml = PaperChatMarkdown.convertMarkdownToZoteroNoteHtml(screenshotSample);
  assert.ok(noteHtml.includes('<pre class="math">$$'), "note HTML should use <pre class=\"math\">");
  assert.ok(noteHtml.includes('<span class="math">$\\Delta S_{ij}$</span>'), "note HTML should use <span class=\"math\">");
}

function testTypographyAndSizing() {
  const narrow = PaperChatCore.computeScaledFontSize(300, 1.0, true);
  const medium = PaperChatCore.computeScaledFontSize(500, 1.0, true);
  const wide = PaperChatCore.computeScaledFontSize(800, 1.0, true);
  assert.ok(narrow < medium && medium < wide, `expected monotonic font scaling: ${narrow} < ${medium} < ${wide}`);

  const fixedNarrow = PaperChatCore.computeScaledFontSize(300, 1.0, false);
  const fixedWide = PaperChatCore.computeScaledFontSize(800, 1.0, false);
  assert.strictEqual(fixedNarrow, 14);
  assert.strictEqual(fixedWide, 14);

  const zoomed = PaperChatCore.computeScaledFontSize(500, 1.2, true);
  assert.ok(zoomed > medium, "zoom > 1 should enlarge font");

  assert.strictEqual(PaperChatCore.clampSidebarWidth(120, 1400), 280);
  assert.strictEqual(PaperChatCore.clampSidebarWidth(1300, 1400), Math.floor(1400 * 0.72));
}

function testPaperContextAndQmd() {
  const pages = Array.from({ length: 10 }, (_, idx) => ({
    pageNumber: idx + 1,
    text: `Page ${idx + 1} content ` + "x".repeat(400),
  }));
  const context = PaperChatCore.buildPaperContextBlock(
    { title: "Test Paper", year: "2026", itemKey: "ITEM0001" },
    pages,
    { currentPage: 6, maxChars: 2400 }
  );
  assert.ok(context.length <= 2400, "context must respect maxChars");
  assert.ok(context.includes("[Page 6]"), "current page must be prioritized");
  assert.ok(context.includes("[Page 1]"), "first page must be included");

  const qmdStdout = [
    "Warning: something minor",
    JSON.stringify([
      {
        docid: "#abc123",
        score: 0.89,
        file: "qmd://papers/WXYZ9876.md",
        line: 42,
        title: "Quantized Attention",
        snippet: "Q_i K_j^T expansion",
      },
    ]),
  ].join("\n");
  const hits = PaperChatCore.parseQmdJsonOutput(qmdStdout);
  assert.strictEqual(hits.length, 1);
  assert.strictEqual(hits[0].itemKey, "WXYZ9876");
  assert.strictEqual(hits[0].score, 0.89);

  const mdMirror = PaperChatCore.buildQmdMirrorMarkdown(
    { itemKey: "WXYZ9876", title: 'Quote "Paper"', authors: "Alice", year: "2026", abstract: "Abs" },
    ["Note 1"],
    "Full text body"
  );
  assert.ok(mdMirror.includes('zoteroUri: "zotero://select/library/items/WXYZ9876"'));
  assert.ok(mdMirror.includes("## Full Text") && mdMirror.includes("Full text body"));

  const paths = PaperChatCore.buildCandidateQmdPaths("/Users/me", "/custom/qmd", ["v20.11.0", "v24.16.0"]);
  assert.strictEqual(paths[0], "/custom/qmd");
  assert.strictEqual(paths[1], "/Users/me/.nvm/versions/node/v24.16.0/bin/qmd");
  assert.strictEqual(paths[2], "/Users/me/.nvm/versions/node/v20.11.0/bin/qmd");
}

function testLlmSseParsing() {
  const sseChunk =
    'data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n' +
    'data: {"choices":[{"delta":{"content":"world"}}]}\n\n' +
    "data: [DONE]\n\n" +
    'data: {"partial":';

  const parsed = PaperChatLlm.parseSseBuffer(sseChunk);
  assert.strictEqual(parsed.events.length, 3);
  assert.strictEqual(PaperChatLlm.extractStreamDelta("openai", parsed.events[0].data), "Hello ");
  assert.strictEqual(PaperChatLlm.extractStreamDelta("openai", parsed.events[1].data), "world");
  assert.strictEqual(parsed.events[2].done, true);
  assert.strictEqual(parsed.rest, 'data: {"partial":');

  const geminiDelta = PaperChatLlm.extractStreamDelta("gemini", {
    candidates: [{ content: { parts: [{ text: "thought", thought: true }, { text: "answer" }] } }],
  });
  assert.strictEqual(geminiDelta, "answer");

  const claudeDelta = PaperChatLlm.extractStreamDelta("claude", {
    type: "content_block_delta",
    delta: { type: "text_delta", text: "chunk" },
  });
  assert.strictEqual(claudeDelta, "chunk");
}

function testModelCatalogAndHelpers() {
  const { MODEL_CATALOG, encodeModelChoice, decodeModelChoice, buildGroupedModelOptions } = PaperChatCore;

  assert.ok(MODEL_CATALOG.gemini.some((m) => m.id === "gemini-4-carbon"));
  assert.ok(MODEL_CATALOG.gemini.some((m) => m.id === "gemini-4-neon"));
  assert.ok(MODEL_CATALOG.gemini.some((m) => m.id === "gemini-3.8-flash"));
  assert.ok(MODEL_CATALOG.openai.some((m) => m.id === "gpt-6.3-astra"));
  assert.ok(MODEL_CATALOG.openai.some((m) => m.id === "gpt-6.2-sol"));
  assert.ok(MODEL_CATALOG.openai.some((m) => m.id === "gpt-6-luna"));
  assert.ok(MODEL_CATALOG.claude.some((m) => m.id === "claude-opus-5-6"));
  assert.ok(MODEL_CATALOG.claude.some((m) => m.id === "claude-sonnet-5-6"));
  assert.ok(MODEL_CATALOG.claude.some((m) => m.id === "claude-haiku-5-5"));

  const encoded = encodeModelChoice("openai", "gpt-6.3-astra");
  assert.strictEqual(encoded, "openai::gpt-6.3-astra");
  assert.deepStrictEqual(decodeModelChoice(encoded), { provider: "openai", model: "gpt-6.3-astra" });
  assert.strictEqual(decodeModelChoice("invalid-no-sep"), null);
  assert.strictEqual(decodeModelChoice("unknown::model"), null);

  const groups = buildGroupedModelOptions(
    { openai: "my-local-qwen", gemini: "gemini-4-neon" },
    { gemini: true, openai: false, claude: true }
  );
  assert.strictEqual(groups.length, 3);
  assert.strictEqual(groups[0].provider, "gemini");
  assert.strictEqual(groups[0].hasKey, true);
  assert.strictEqual(groups[0].models.filter((m) => m.id === "gemini-4-neon").length, 1);

  assert.strictEqual(groups[1].provider, "openai");
  assert.strictEqual(groups[1].hasKey, false);
  assert.strictEqual(groups[1].models[0].id, "my-local-qwen");
  assert.strictEqual(groups[1].models[0].isCustom, true);
}

testKatexAndMarkdown();
testTypographyAndSizing();
testPaperContextAndQmd();
testLlmSseParsing();
testModelCatalogAndHelpers();

require("./qmd.test.js")()
  .then(() => console.log("All zotero-paper-chat tests passed!"))
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
