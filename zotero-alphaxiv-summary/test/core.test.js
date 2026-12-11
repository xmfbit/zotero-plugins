"use strict";

const assert = require("assert");
const fs = require("fs");
const https = require("https");
const path = require("path");
const vm = require("vm");
const core = require("../src/core.js");

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    https
      .get(
        url,
        { headers: { "User-Agent": "zotero-alphaxiv-summary-test/1.0", Accept: "application/json" } },
        (res) => {
          let data = "";
          res.on("data", (chunk) => (data += chunk));
          res.on("end", () => {
            let parsed = null;
            try {
              parsed = JSON.parse(data);
            }
            catch {}
            resolve({ status: res.statusCode, body: data, json: parsed });
          });
        }
      )
      .on("error", reject);
  });
}

function testExtractArxivBaseId() {
  assert.strictEqual(core.extractArxivBaseId({ url: "https://www.alphaxiv.org/abs/2207.00032" }), "2207.00032");
  assert.strictEqual(core.extractArxivBaseId({ url: "https://www.alphaxiv.org/overview/2207.00032.md" }), "2207.00032");
  assert.strictEqual(core.extractArxivBaseId({ url: "https://arxiv.org/pdf/2504.14519v1.pdf" }), "2504.14519");
  assert.strictEqual(core.extractArxivBaseId({ DOI: "10.48550/arXiv.2610.28096" }), "2610.28096");
  assert.strictEqual(core.extractArxivBaseId({ archiveID: "arXiv:2612.15211v2" }), "2612.15211");
  assert.strictEqual(core.extractArxivBaseId({ extra: "arXiv:hep-th/9901001v2" }), "hep-th/9901001");
  assert.strictEqual(core.extractArxivBaseId({ url: "https://mp.weixin.qq.com/s/LfKFDMMVoMuxdSX03QveXw" }), null);
}

function testMarkdownToZoteroHtml() {
  const md = [
    "# Main Title",
    "",
    "Paragraph with **bold**, *italic*, `inlineCode`, ![Fig 1](https://paper-assets.alphaxiv.org/img.png), and [alphaXiv](https://www.alphaxiv.org/abs/2207.00032) plus [bad](javascript:alert(1)).",
    "",
    "> Quote line 1",
    "> Quote line 2",
    "",
    "- Bullet 1",
    "- Bullet 2",
    "",
    "1. Step one",
    "2. Step two",
    "",
    "| Col A | Col B |",
    "|---|---|",
    "| 1 | 2 |",
    "",
    "```python",
    "print('<hello>')",
    "```",
  ].join("\n");

  const html = core.markdownToZoteroHtml(md);
  assert.ok(html.includes("<h2>Main Title</h2>"));
  assert.ok(html.includes("<strong>bold</strong>"));
  assert.ok(html.includes("<em>italic</em>"));
  assert.ok(html.includes("<code>inlineCode</code>"));
  assert.ok(html.includes('<em>[配图]</em> <a href="https://paper-assets.alphaxiv.org/img.png">Fig 1</a>'));
  assert.ok(!html.includes('!<a'));
  assert.ok(html.includes('<a href="https://www.alphaxiv.org/abs/2207.00032">alphaXiv</a>'));
  assert.ok(!html.includes('<a href="javascript:'));
  assert.ok(html.includes("<blockquote><p>Quote line 1 Quote line 2</p></blockquote>"));
  assert.ok(html.includes("<ul><li>Bullet 1</li><li>Bullet 2</li></ul>"));
  assert.ok(html.includes("<ol><li>Step one</li><li>Step two</li></ol>"));
  assert.ok(html.includes("<table><thead><tr><th>Col A</th><th>Col B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>"));
  assert.ok(html.includes("<pre><code>print(&#39;&lt;hello&gt;&#39;)</code></pre>"));

  const htmlImgMd = [
    'Before <img src="https://paper-assets.alphaxiv.org/figures/2505.13389v5/img-3.jpeg" alt="Attention Visualization" style="width: 100%;"> after',
    "",
    "![Second Fig](https://paper-assets.alphaxiv.org/figures/2505.13389v5/img-4.jpeg)",
  ].join("\n");

  const urls = core.extractImageUrls({ rawMarkdown: htmlImgMd });
  assert.deepStrictEqual(urls, [
    "https://paper-assets.alphaxiv.org/figures/2505.13389v5/img-4.jpeg",
    "https://paper-assets.alphaxiv.org/figures/2505.13389v5/img-3.jpeg",
  ]);

  const imgMap = new Map([
    ["https://paper-assets.alphaxiv.org/figures/2505.13389v5/img-3.jpeg", { attachmentKey: "KEY33333" }],
    ["https://paper-assets.alphaxiv.org/figures/2505.13389v5/img-4.jpeg", { attachmentKey: "KEY44444" }],
  ]);
  const embeddedHtml = core.markdownToZoteroHtml(htmlImgMd, imgMap);
  assert.ok(embeddedHtml.includes('<img data-attachment-key="KEY33333" alt="Attention Visualization" />'));
  assert.ok(embeddedHtml.includes('<img data-attachment-key="KEY44444" alt="Second Fig" />'));
  assert.ok(!embeddedHtml.includes("&lt;img"));

  const fallbackHtml = core.markdownToZoteroHtml(htmlImgMd);
  assert.ok(!fallbackHtml.includes("&lt;img"));
  assert.ok(fallbackHtml.includes('<em>[配图]</em> <a href="https://paper-assets.alphaxiv.org/figures/2505.13389v5/img-3.jpeg">Attention Visualization</a>'));

  // Math rendering tests (display + inline + currency/code safety)
  const mathMd = [
    "Inline $O_c$, $a * b * c$, $1.57\\times$, \\(x_i\\), and code `$x$` plus currency $10 and $20 today.",
    "",
    "$$",
    "O = O_c \\odot G_c + O_f \\odot G_f",
    "$$",
    "",
    "$$ y = W x + b $$",
    "",
    "\\[ E = mc^2 \\]",
  ].join("\n");
  const mathHtml = core.markdownToZoteroHtml(mathMd);
  assert.ok(mathHtml.includes('<span class="math">$O_c$</span>'));
  assert.ok(mathHtml.includes('<span class="math">$a * b * c$</span>'));
  assert.ok(mathHtml.includes('<span class="math">$1.57\\times$</span>'));
  assert.ok(mathHtml.includes('<span class="math">$x_i$</span>'));
  assert.ok(mathHtml.includes("<code>$x$</code>"));
  assert.ok(mathHtml.includes("currency $10 and $20 today."));
  assert.ok(!mathHtml.includes('<span class="math">$10'));
  assert.ok(mathHtml.includes('<pre class="math">$$O = O_c \\odot G_c + O_f \\odot G_f$$</pre>'));
  assert.ok(mathHtml.includes('<pre class="math">$$y = W x + b$$</pre>'));
  assert.ok(mathHtml.includes('<pre class="math">$$E = mc^2$$</pre>'));
}

function testNoteDetectionAndRendering() {
  const html = core.renderSummaryNoteHtml({
    baseId: "2207.00032",
    paperMeta: { versionId: "v-123", versionLabel: "v1", citationsCount: 985, abstract: "Orig abstract" },
    overviewData: {
      title: "DeepSpeed 推理",
      abstract: "中文摘要内容",
      summary: {
        summary: "核心总结",
        originalProblem: ["问题1"],
        solution: ["方法1"],
        results: ["结果1"],
        keyInsights: ["启发1"],
      },
      overview: "## 简介\n\n详细导读内容",
      citations: [{ title: "FasterTransformer", fullCitation: "NVIDIA", justification: "Baseline" }],
    },
    lang: "zh",
    options: { includeFullOverview: true, includeCitations: true },
  });

  assert.strictEqual(core.isAlphaXivNoteHtml(html, "2207.00032"), true);
  assert.strictEqual(core.isAlphaXivNoteHtml(html, "9999.99999"), true);
  assert.strictEqual(core.isAlphaXivNoteHtml("<p>普通读书笔记</p>", "2207.00032"), false);
  assert.ok(html.includes("[alphaXiv AI 总结] DeepSpeed 推理"));
  assert.ok(html.includes("问题1"));
  assert.ok(html.includes("方法1"));
  assert.ok(html.includes("结果1"));
  assert.ok(html.includes("启发1"));
  assert.ok(html.includes("中文摘要内容"));
  assert.ok(html.includes("详细导读内容"));
  assert.ok(html.includes("FasterTransformer"));
  assert.strictEqual(core.pickAbstractForItem({ abstract: "En" }, { abstract: "中文" }), "中文");
}

async function testLiveAlphaXivApi() {
  // 1. 2207.00032 -> should return paper meta + zh overview + en overview
  const p1 = await fetchJson("https://api.alphaxiv.org/papers/v3/2207.00032");
  assert.strictEqual(p1.status, 200);
  assert.ok(p1.json && p1.json.versionId);

  const oz = await fetchJson(`https://api.alphaxiv.org/papers/v3/${p1.json.versionId}/overview/zh`);
  assert.strictEqual(oz.status, 200);
  assert.ok(oz.json && oz.json.summary && oz.json.summary.summary);
  assert.ok(oz.json.overview && oz.json.overview.length > 500);

  const rendered = core.renderSummaryNoteHtml({
    baseId: "2207.00032",
    paperMeta: p1.json,
    overviewData: oz.json,
    lang: "zh",
  });
  assert.ok(rendered.length > 5000);
  assert.strictEqual(core.isAlphaXivNoteHtml(rendered, "2207.00032"), true);

  // 2. 2504.14519 (SlimPipe) -> should have zh overview
  const p2 = await fetchJson("https://api.alphaxiv.org/papers/v3/2504.14519");
  assert.strictEqual(p2.status, 200);
  const p2zh = await fetchJson(`https://api.alphaxiv.org/papers/v3/${p2.json.versionId}/overview/zh`);
  assert.strictEqual(p2zh.status, 200);
  assert.ok(p2zh.json && p2zh.json.title);

  // 3. 2610.28096 (KPage) -> paper exists (200), overview not generated yet (404)
  const p3 = await fetchJson("https://api.alphaxiv.org/papers/v3/2610.28096");
  assert.strictEqual(p3.status, 200);
  const p3zh = await fetchJson(`https://api.alphaxiv.org/papers/v3/${p3.json.versionId}/overview/zh`);
  assert.strictEqual(p3zh.status, 404);

  // 4. 9999.99999 -> 404 handled cleanly
  const p4 = await fetchJson("https://api.alphaxiv.org/papers/v3/9999.99999");
  assert.strictEqual(p4.status, 404);

  // 5. 2505.13389 (VSA) -> contains HTML <img> tags in overview/zh
  const p5 = await fetchJson("https://api.alphaxiv.org/papers/v3/2505.13389");
  assert.strictEqual(p5.status, 200);
  const p5zh = await fetchJson(`https://api.alphaxiv.org/papers/v3/${p5.json.versionId}/overview/zh`);
  assert.strictEqual(p5zh.status, 200);
  const p5Urls = core.extractImageUrls({ overviewData: p5zh.json });
  assert.ok(p5Urls.length >= 5, `Expected >=5 figure URLs in VSA overview, got ${p5Urls.length}`);
  assert.ok(p5Urls.some((u) => u.includes("img-3.jpeg")));
  const p5Html = core.renderSummaryNoteHtml({
    baseId: "2505.13389",
    paperMeta: p5.json,
    overviewData: p5zh.json,
    lang: "zh",
  });
  assert.ok(p5Html.includes('<pre class="math">$$O = O_c \\odot G_c + O_f \\odot G_f$$</pre>'));
  assert.ok(p5Html.includes('<span class="math">$O_c$</span>'));
}

function testLoadSubScriptScopeExport() {
  const ctx = vm.createContext({
    Zotero: {},
    setTimeout,
    clearTimeout,
  });
  const scope = {};
  ctx.__scope = scope;
  const coreSrc = fs.readFileSync(path.join(__dirname, "../src/core.js"), "utf8");
  const pluginSrc = fs.readFileSync(path.join(__dirname, "../src/plugin.js"), "utf8");
  vm.runInContext(`(function() {\n${coreSrc}\n}).call(__scope);`, ctx);
  assert.ok(scope.AlphaXivCore, "AlphaXivCore must attach to loadSubScript scope");
  ctx.AlphaXivCore = scope.AlphaXivCore;
  vm.runInContext(`(function() {\n${pluginSrc}\n}).call(__scope);`, ctx);
  assert.ok(scope.AlphaXivSummaryPlugin, "AlphaXivSummaryPlugin must attach to loadSubScript scope");
}

function testFluentLabelAttributes() {
  const pluginSrc = fs.readFileSync(path.join(__dirname, "../src/plugin.js"), "utf8");
  const ids = Array.from(pluginSrc.matchAll(/l10nID:\s*"([^"]+)"/g), (m) => m[1]);
  assert.ok(ids.length >= 4);
  for (const loc of ["zh-CN", "en-US"]) {
    const ftl = fs.readFileSync(path.join(__dirname, `../locale/${loc}/alphaxiv-summary.ftl`), "utf8");
    for (const id of ids) {
      const re = new RegExp(`${id}\\s*=\\s*\\n\\s*\\.label\\s*=\\s*\\S+`);
      assert.ok(re.test(ftl), `Missing .label attribute for ${id} in ${loc}`);
    }
  }
}

(async function main() {
  testExtractArxivBaseId();
  testMarkdownToZoteroHtml();
  testNoteDetectionAndRendering();
  testLoadSubScriptScopeExport();
  testFluentLabelAttributes();
  await testLiveAlphaXivApi();
  console.log("ALL TESTS PASSED (unit + live alphaXiv v3 API)");
})().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
