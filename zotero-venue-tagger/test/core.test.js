"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const core = require("../src/core.js");
const providers = require("../src/providers.js");

function testVenueNormalization() {
  const cvpr = core.normalizeVenueName("2022 IEEE/CVF Conference on Computer Vision and Pattern Recognition (CVPR)");
  assert.deepStrictEqual(cvpr, { venue: "CVPR", year: 2022, status: "formal" });

  const neurips = core.normalizeVenueName("neural information processing systems", 2025);
  assert.deepStrictEqual(neurips, { venue: "NeurIPS", year: 2025, status: "formal" });

  const sc = core.normalizeVenueName("SC22: International Conference for High Performance Computing, Networking, Storage and Analysis");
  assert.deepStrictEqual(sc, { venue: "SC", year: 2022, status: "formal" });

  const natmi = core.normalizeVenueName("Nature Machine Intelligence", 2024);
  assert.deepStrictEqual(natmi, { venue: "Nature Machine Intelligence", year: 2024, status: "formal" });

  const arxiv = core.normalizeVenueName("arXiv (Cornell University)", 2025);
  assert.deepStrictEqual(arxiv, { venue: "arXiv", year: null, status: "preprint" });

  const workshop = core.normalizeVenueName("CVPR 2024 Workshop on Generative Models");
  assert.deepStrictEqual(workshop, { venue: "CVPR Workshop", year: 2024, status: "formal" });
}

function testArxivCommentAndJournalRef() {
  assert.deepStrictEqual(
    core.extractVenueFromArxivText("CVPR 2022", 2021),
    { venue: "CVPR", year: 2022, status: "formal" }
  );
  assert.deepStrictEqual(
    core.extractVenueFromArxivText("Accepted by Neurips 2025", 2025),
    { venue: "NeurIPS", year: 2025, status: "formal" }
  );
  // Clause-level rejection of non-accepted status
  assert.strictEqual(core.extractVenueFromArxivText("Submitted to ICLR 2026, under review", 2025), null);
  assert.strictEqual(core.extractVenueFromArxivText("Rejected from NeurIPS 2024; preprint updated", 2024), null);
  assert.deepStrictEqual(
    core.extractVenueFromArxivText("Preprint. Accepted at ICML 2025.", 2025),
    { venue: "ICML", year: 2025, status: "formal" }
  );
  assert.deepStrictEqual(
    core.extractVenueFromArxivText("Nature Communications 15, 1024 (2024)", 2024, { isJournalRef: true }),
    { venue: "Nature Communications", year: 2024, status: "formal" }
  );
}

function testTitleMatching() {
  assert.strictEqual(
    core.titlesMatch(
      "VSA: Faster Video Diffusion with Trainable Sparse Attention",
      "Faster Video Diffusion with Trainable Sparse Attention"
    ),
    true
  );
  assert.strictEqual(
    core.titlesMatch(
      "SlimPipe: Memory-Thrifty Context Parallelism for Long-Context Video Generation",
      "NestPipe: Large-Scale Recommendation Training"
    ),
    false
  );
}

function testExtraAndTags() {
  const e1 = core.upsertVenueInExtra("arXiv:2505.13389\ntex.bibkey: foo", "NeurIPS 2025");
  assert.strictEqual(core.readVenueFromExtra(e1), "NeurIPS 2025");
  assert.ok(e1.includes("arXiv:2505.13389"));
  const e2 = core.upsertVenueInExtra(e1, "CVPR 2025");
  assert.strictEqual(core.readVenueFromExtra(e2), "CVPR 2025");
  assert.strictEqual((e2.match(/^Venue:/gm) || []).length, 1);

  const upd = core.computeTagUpdates(["arXiv", "VideoGen", "Unread"], {
    prevVenue: "arXiv",
    newVenue: "NeurIPS 2025",
  });
  assert.deepStrictEqual(upd.tagsToAdd, ["NeurIPS 2025"]);
  assert.deepStrictEqual(upd.tagsToRemove, ["arXiv"]);
}

function testLoadSubScriptScopeExport() {
  const ctx = vm.createContext({
    Zotero: {},
    Services: {},
    ChromeUtils: {},
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  });
  const scope = {};
  ctx.__scope = scope;
  for (const [rel, exportName] of [
    ["../src/core.js", "VenueTaggerCore"],
    ["../src/providers.js", "VenueTaggerProviders"],
    ["../src/plugin.js", "VenueTaggerPlugin"],
  ]) {
    const src = fs.readFileSync(path.join(__dirname, rel), "utf8");
    vm.runInContext(`(function() {\n${src}\n}).call(__scope);`, ctx);
    assert.ok(scope[exportName], `${exportName} must attach to loadSubScript scope`);
    ctx[exportName] = scope[exportName];
  }
}

function testFluentCompleteness() {
  const pluginSrc = fs.readFileSync(path.join(__dirname, "../src/plugin.js"), "utf8");
  const prefXml = fs.readFileSync(path.join(__dirname, "../src/preferences.xhtml"), "utf8");
  const menuIds = Array.from(pluginSrc.matchAll(/l10nID:\s*"([^"]+)"/g), (m) => m[1]);
  const widgetIds = Array.from(prefXml.matchAll(/<(?:checkbox|button)\b[^>]*data-l10n-id="([^"]+)"/g), (m) => m[1]);
  const attrIds = Array.from(new Set([...menuIds, ...widgetIds]));
  const allPrefIds = Array.from(prefXml.matchAll(/data-l10n-id="([^"]+)"/g), (m) => m[1]);

  assert.ok(menuIds.length >= 4);
  assert.ok(widgetIds.length >= 7);
  for (const loc of ["zh-CN", "en-US"]) {
    const ftl = fs.readFileSync(path.join(__dirname, `../locale/${loc}/venue-tagger.ftl`), "utf8");
    for (const id of attrIds) {
      const re = new RegExp(`${id}\\s*=\\s*\\n\\s*\\.label\\s*=\\s*\\S+`);
      assert.ok(re.test(ftl), `Missing .label attribute for ${id} in ${loc}`);
    }
    for (const id of allPrefIds) {
      assert.ok(new RegExp(`^${id}\\s*=`, "m").test(ftl), `Missing FTL key ${id} in ${loc}`);
    }
  }
}

async function nodeHttpGet(url, { headers = {} } = {}) {
  const res = await fetch(url, { headers });
  const text = await res.text();
  return { status: res.status, text };
}

async function testLiveVenueResolution() {
  // 1. 2112.10752 (Latent Diffusion) -> CVPR 2022
  const r1 = await providers.resolveVenue({
    fields: {
      title: "High-Resolution Image Synthesis with Latent Diffusion Models",
      archiveID: "arXiv:2112.10752",
      url: "https://arxiv.org/abs/2112.10752",
    },
    httpGetFn: nodeHttpGet,
  });
  assert.strictEqual(r1.status, "formal");
  assert.strictEqual(core.formatVenueDisplay(r1), "CVPR 2022");

  // 2. 2505.13389 (VSA) -> NeurIPS 2025
  const r2 = await providers.resolveVenue({
    fields: {
      title: "VSA: Faster Video Diffusion with Trainable Sparse Attention",
      url: "https://arxiv.org/abs/2505.13389",
    },
    httpGetFn: nodeHttpGet,
  });
  assert.strictEqual(r2.status, "formal");
  assert.strictEqual(core.formatVenueDisplay(r2), "NeurIPS 2025");

  // 3. 2207.00032 (DeepSpeed Inference) -> SC 2022
  const r3 = await providers.resolveVenue({
    fields: {
      title: "DeepSpeed Inference: Enabling Efficient Inference of Transformer Models at Unprecedented Scale",
      url: "https://arxiv.org/abs/2207.00032",
    },
    httpGetFn: nodeHttpGet,
  });
  assert.strictEqual(r3.status, "formal");
  assert.strictEqual(core.formatVenueDisplay(r3), "SC 2022");

  // 4. 2504.14519 (SlimPipe true title) -> SC
  const r4 = await providers.resolveVenue({
    fields: {
      title: "SlimPipe: Memory-Thrifty and Efficient Pipeline Parallelism for Long-Context LLM Training",
      url: "https://arxiv.org/abs/2504.14519",
    },
    httpGetFn: nodeHttpGet,
  });
  assert.strictEqual(r4.status, "formal");
  assert.ok(core.formatVenueDisplay(r4).startsWith("SC"));

  // 5. 2610.28096 (KPage) -> arXiv
  const r5 = await providers.resolveVenue({
    fields: {
      title: "KPage: Cross-Block Page Compaction for Hardware-Efficient Sparse Attention",
      url: "https://arxiv.org/abs/2610.28096",
    },
    httpGetFn: nodeHttpGet,
  });
  assert.strictEqual(r5.status, "preprint");
  assert.strictEqual(core.formatVenueDisplay(r5), "arXiv");

  // 6. Synthetic non-academic title -> Unknown
  const r6 = await providers.resolveVenue({
    fields: {
      title: "Xmfbit Internal Private Benchmark Note Unindexed 999999",
    },
    httpGetFn: nodeHttpGet,
  });
  assert.strictEqual(r6.status, "unknown");
  assert.strictEqual(core.formatVenueDisplay(r6), "Unknown");
}

(async function main() {
  testVenueNormalization();
  testArxivCommentAndJournalRef();
  testTitleMatching();
  testExtraAndTags();
  testLoadSubScriptScopeExport();
  testFluentCompleteness();
  await testLiveVenueResolution();
  console.log("ALL TESTS PASSED (unit + live arXiv/OpenAlex/Crossref)");
})().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
