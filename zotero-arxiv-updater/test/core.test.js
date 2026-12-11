"use strict";

const assert = require("assert");
const fs = require("fs");
const https = require("https");
const path = require("path");
const vm = require("vm");
const core = require("../src/core.js");

function fetchUrl(url) {
  return new Promise((resolve, reject) => {
    https
      .get(url, { headers: { "User-Agent": "zotero-arxiv-updater-test/1.0" } }, (res) => {
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => resolve({ status: res.statusCode, body: data }));
      })
      .on("error", reject);
  });
}

function testExtractArxivInfo() {
  assert.deepStrictEqual(
    core.extractArxivInfo({ archiveID: "arXiv:2610.28096" }),
    { baseId: "2610.28096", recordedVersion: null, recordedDate: null }
  );
  assert.deepStrictEqual(
    core.extractArxivInfo({ DOI: "10.48550/arXiv.2612.15211", extra: "arXiv:2612.15211 [cs.DC]\narXiv-Version: v2 (2026-12-10)" }),
    { baseId: "2612.15211", recordedVersion: 2, recordedDate: "2026-12-10" }
  );
  assert.deepStrictEqual(
    core.extractArxivInfo({ url: "https://arxiv.org/pdf/2504.14519v3.pdf" }),
    { baseId: "2504.14519", recordedVersion: 3, recordedDate: null }
  );
  assert.deepStrictEqual(
    core.extractArxivInfo({ url: "https://arxiv.org/abs/hep-th/9901001v2" }),
    { baseId: "hep-th/9901001", recordedVersion: 2, recordedDate: null }
  );
  assert.strictEqual(
    core.extractArxivInfo({ url: "https://mp.weixin.qq.com/s/LfKFDMMVoMuxdSX03QveXw", DOI: "10.1145/3718958" }),
    null
  );
}

function testParseArxivAtomXmlSample() {
  const sampleXml = `<?xml version="1.0" encoding="UTF-8"?>
  <feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom">
    <entry>
      <id>http://arxiv.org/abs/2612.15211v2</id>
      <updated>2026-12-10T18:01:02Z</updated>
      <published>2026-12-09T18:00:00Z</published>
      <title>Dynamic-USP: Breaking the EP-Aware\n  Compute-Memory-Communication Impossibility &amp; More</title>
      <summary>Line 1\n  line 2 &lt;test&gt;.</summary>
      <author><name>Zhuoru Ma</name></author>
      <author><name>Yiqiao Liao</name></author>
      <arxiv:primary_category term="cs.DC" scheme="http://arxiv.org/schemas/atom"/>
    </entry>
  </feed>`;

  const map = core.parseArxivAtomXml(sampleXml);
  assert.strictEqual(map.size, 1);
  const entry = map.get("2612.15211");
  assert.ok(entry);
  assert.strictEqual(entry.version, 2);
  assert.strictEqual(entry.publishedDate, "2026-12-09");
  assert.strictEqual(entry.updatedDate, "2026-12-10");
  assert.strictEqual(entry.title, "Dynamic-USP: Breaking the EP-Aware Compute-Memory-Communication Impossibility & More");
  assert.strictEqual(entry.abstract, "Line 1 line 2 <test>.");
  assert.deepStrictEqual(entry.authors, ["Zhuoru Ma", "Yiqiao Liao"]);
  assert.strictEqual(entry.primaryCategory, "cs.DC");
  assert.strictEqual(entry.pdfUrl, "https://arxiv.org/pdf/2612.15211v2.pdf");
}

function testDetectAndDecide() {
  const remoteV2 = {
    baseId: "2612.15211",
    version: 2,
    publishedDate: "2026-12-09",
    updatedDate: "2026-12-10",
    title: "Dynamic-USP",
    primaryCategory: "cs.DC",
  };

  // 1. Tracked v1 -> remote v2 -> download_new
  const s1 = core.detectLocalVersionState(
    { date: "2026-12-09", archiveID: "arXiv:2612.15211v1", extra: "arXiv-Version: v1 (2026-12-09)" },
    [{ id: 1, title: "PDF (v1 - 2026-12-09)", filename: "2612.15211v1.pdf", contentType: "application/pdf", dateAdded: "2026-12-09" }]
  );
  assert.strictEqual(s1.knownVersion, 1);
  assert.strictEqual(core.decideUpdateAction(s1, remoteV2).action, "download_new");

  // 2. Tracked v2 with same date -> up_to_date
  const s2 = core.detectLocalVersionState(
    { date: "2026-12-10", archiveID: "arXiv:2612.15211v2", extra: "arXiv-Version: v2 (2026-12-10)" },
    [{ id: 2, title: "PDF (v2 - 2026-12-10)", filename: "2612.15211v2.pdf", contentType: "application/pdf", dateAdded: "2026-12-11" }]
  );
  assert.strictEqual(core.decideUpdateAction(s2, remoteV2).action, "up_to_date");

  // 3. Tracked v2 with stale date -> sync_metadata_only
  const s2Stale = core.detectLocalVersionState(
    { date: "2026-12-09", archiveID: "arXiv:2612.15211v2", extra: "arXiv-Version: v2" },
    [{ id: 2, title: "PDF (v2)", filename: "2612.15211v2.pdf", contentType: "application/pdf", dateAdded: "2026-12-11" }]
  );
  assert.strictEqual(core.decideUpdateAction(s2Stale, remoteV2, { syncDateForSynced: true }).action, "sync_metadata_only");

  // 4. Legacy untagged PDF added BEFORE v2 -> download_new
  const sLegacyOld = core.detectLocalVersionState(
    { date: "2026-12-09", DOI: "10.48550/arXiv.2612.15211", extra: "arXiv:2612.15211 [cs.DC]" },
    [{ id: 3, title: "PDF", filename: "Dynamic-USP.pdf", contentType: "application/pdf", dateAdded: "2026-12-09T19:00:00Z" }]
  );
  assert.strictEqual(sLegacyOld.knownVersion, null);
  assert.strictEqual(core.decideUpdateAction(sLegacyOld, remoteV2).action, "download_new");

  // 5. Legacy untagged PDF added AFTER v2 -> sync_metadata_only (no duplicate download)
  const sLegacyNew = core.detectLocalVersionState(
    { date: "2026-12-10", DOI: "10.48550/arXiv.2612.15211", extra: "arXiv:2612.15211 [cs.DC]" },
    [{ id: 4, title: "PDF", filename: "2612.15211_Dynamic-USP.pdf", contentType: "application/pdf", dateAdded: "2026-12-11T05:09:40Z" }]
  );
  assert.strictEqual(core.decideUpdateAction(sLegacyNew, remoteV2).action, "sync_metadata_only");

  // 6. Missing PDF -> download_new
  const sNoPdf = core.detectLocalVersionState(
    { date: "2026-12-10", DOI: "10.48550/arXiv.2612.15211" },
    []
  );
  assert.strictEqual(core.decideUpdateAction(sNoPdf, remoteV2).action, "download_new");

  // 7. Force download: legacy without v2 attached -> download_new; already attached -> up_to_date
  assert.strictEqual(core.decideUpdateAction(sLegacyNew, remoteV2, { forceDownload: true }).action, "download_new");
  assert.strictEqual(core.decideUpdateAction(s2, remoteV2, { forceDownload: true }).action, "up_to_date");
}

function testMergeExtraAndAttachmentMeta() {
  const extra1 = "arXiv:2612.15211 [cs.DC]\nNote: keep me";
  const merged1 = core.mergeExtraField(extra1, "2612.15211", 2, "2026-12-10", "cs.DC");
  assert.strictEqual(merged1, "arXiv:2612.15211 [cs.DC]\nNote: keep me\narXiv-Version: v2 (2026-12-10)");

  const merged2 = core.mergeExtraField(merged1, "2612.15211", 3, "2026-12-15", "cs.DC");
  assert.strictEqual(merged2, "arXiv:2612.15211 [cs.DC]\nNote: keep me\narXiv-Version: v3 (2026-12-15)");

  const att = core.buildAttachmentMeta("Dynamic-USP: A/B:Test?", "2612.15211", 2, "2026-12-10");
  assert.strictEqual(att.title, "PDF (v2 - 2026-12-10)");
  assert.ok(!/[\\/:*?"<>|]/.test(att.fileBaseName));
  assert.ok(att.fileBaseName.startsWith("2612.15211v2_"));
}

async function testLiveArxivQuery() {
  const res = await fetchUrl("https://export.arxiv.org/api/query?id_list=2612.15211,2610.28096,2504.14519&max_results=3");
  assert.strictEqual(res.status, 200);
  const map = core.parseArxivAtomXml(res.body);
  assert.strictEqual(map.size, 3);
  const dyn = map.get("2612.15211");
  assert.ok(dyn);
  assert.ok(dyn.version >= 2, `Expected Dynamic-USP version >= 2, got ${dyn.version}`);
  assert.strictEqual(dyn.publishedDate, "2026-12-09");
  assert.ok(dyn.updatedDate >= "2026-12-10");
  assert.strictEqual(map.get("2610.28096").version, 1);
  assert.strictEqual(map.get("2504.14519").version, 1);
}

function testLoadSubScriptScopeExport() {
  const ctx = vm.createContext({
    Zotero: {},
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  });
  const scope = {};
  ctx.__scope = scope;
  const coreSrc = fs.readFileSync(path.join(__dirname, "../src/core.js"), "utf8");
  const pluginSrc = fs.readFileSync(path.join(__dirname, "../src/plugin.js"), "utf8");
  vm.runInContext(`(function() {\n${coreSrc}\n}).call(__scope);`, ctx);
  assert.ok(scope.ArxivUpdaterCore, "ArxivUpdaterCore must attach to loadSubScript scope");
  ctx.ArxivUpdaterCore = scope.ArxivUpdaterCore;
  vm.runInContext(`(function() {\n${pluginSrc}\n}).call(__scope);`, ctx);
  assert.ok(scope.ArxivUpdaterPlugin, "ArxivUpdaterPlugin must attach to loadSubScript scope");
}

function testFluentLabelAttributes() {
  const pluginSrc = fs.readFileSync(path.join(__dirname, "../src/plugin.js"), "utf8");
  const ids = Array.from(pluginSrc.matchAll(/l10nID:\s*"([^"]+)"/g), (m) => m[1]);
  assert.ok(ids.length >= 4);
  for (const loc of ["zh-CN", "en-US"]) {
    const ftl = fs.readFileSync(path.join(__dirname, `../locale/${loc}/arxiv-updater.ftl`), "utf8");
    for (const id of ids) {
      const re = new RegExp(`${id}\\s*=\\s*\\n\\s*\\.label\\s*=\\s*\\S+`);
      assert.ok(re.test(ftl), `Missing .label attribute for ${id} in ${loc}`);
    }
  }
}

(async function main() {
  testExtractArxivInfo();
  testParseArxivAtomXmlSample();
  testDetectAndDecide();
  testMergeExtraAndAttachmentMeta();
  testLoadSubScriptScopeExport();
  testFluentLabelAttributes();
  await testLiveArxivQuery();
  console.log("ALL TESTS PASSED (unit + live arXiv Atom API)");
})().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
