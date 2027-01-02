const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const PaperChatCore = require("../src/core.js");

function createFixture() {
  const files = new Map();
  const reads = [];
  const calls = [];
  const failRead = new Set();
  let clock = 100;
  const put = (p, content) => files.set(p, { content, lastModified: ++clock });
  const cachePath = (attachment) => `/zotero/storage/${attachment.key}/.zotero-ft-cache`;
  const linked = { key: "LINKPDF1", isPDFAttachment: () => true, getFilePathAsync: async () => "/linked/paper.pdf" };
  const stored = { key: "STOREPDF", isPDFAttachment: () => true, getFilePathAsync: async () => "/zotero/storage/STOREPDF/paper.pdf" };
  const note = { key: "NOTE0001", dateModified: "2027-01-01 00:00:00", getNote: () => "<p>Original note</p>" };
  const item = (key, attachment, notes = []) => ({
    key, dateModified: "2027-01-01 00:00:00",
    isRegularItem: () => true,
    getAttachments: () => [attachment.key],
    getNotes: () => notes.map(n => n.key),
    getField: (field) => field === "title" ? key : "",
    getCreators: () => [],
  });
  const items = [item("LINKED01", linked), item("STORED01", stored, [note])];
  const children = new Map([linked, stored, note].map(child => [child.key, child]));
  put("/custom/qmd", "");
  put(cachePath(linked), "Linked PDF unique token");
  // A cache next to a linked PDF belongs to neither attachment.
  put("/linked/.zotero-ft-cache", "Wrong shared directory token");
  const scope = {
    PaperChatCore,
    Zotero: {
      Libraries: { userLibraryID: 1 },
      Items: {
        getAll: async () => items,
        getAsync: async keys => keys.map(key => children.get(key)),
      },
      Fulltext: { getItemCacheFile: att => ({ path: cachePath(att) }) },
    },
    Services: { env: { get: key => key === "HOME" ? "/home/test" : "" } },
    PathUtils: { join: path.posix.join, parent: path.posix.dirname, filename: path.posix.basename },
    IOUtils: {
      makeDirectory: async () => {},
      exists: async p => files.has(p),
      stat: async p => {
        const f = files.get(p);
        if (!f) throw new Error("not found");
        return { size: Buffer.byteLength(f.content), lastModified: f.lastModified };
      },
      readUTF8: async p => {
        reads.push(p);
        if (failRead.has(p) || !files.has(p)) throw new Error("read failed");
        return files.get(p).content;
      },
      writeUTF8: async (p, content) => put(p, content),
      remove: async p => files.delete(p),
    },
    ChromeUtils: { importESModule: () => ({ Subprocess: {
      call: async ({ arguments: args }) => {
        calls.push(Array.from(args));
        let stdout = args[0] === "collection" && args[1] === "list" ? "papers\n" : "";
        return {
          stdout: { readString: async () => { const result = stdout; stdout = ""; return result; } },
          stderr: { readString: async () => "" },
          wait: async () => ({ exitCode: 0 }),
        };
      },
    }}) },
    setTimeout, clearTimeout,
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../src/qmd.js"), "utf8"), scope);
  return {
    items, linked, stored, note, files, put, reads, calls, failRead, cachePath,
    sync: () => scope.PaperChatQmd.syncZoteroLibraryToQmd({ mirrorDir: "/mirror", qmdPath: "/custom/qmd" }),
    md: key => files.get(`/mirror/${key}.md`)?.content,
    state: () => JSON.parse(files.get("/mirror/sync-state.json").content),
  };
}

async function testQmdSync() {
  const f = createFixture();
  const linkedPath = f.cachePath(f.linked);
  const storedPath = f.cachePath(f.stored);
  let result = await f.sync();
  assert.strictEqual(result.written, 2);
  assert.ok(f.md("LINKED01").includes("Linked PDF unique token"), "linked PDF must use its Zotero storage cache");
  assert.ok(!f.md("LINKED01").includes("Wrong shared directory token"));
  assert.ok(!f.md("STORED01").includes("## Full Text"));

  // A cache generated after the initial export must invalidate the parent mirror
  // even though its metadata has not changed.
  f.put(storedPath, "Late cached PDF body");
  result = await f.sync();
  assert.strictEqual(result.written, 1);
  assert.strictEqual(result.skipped, 1);
  assert.ok(f.md("STORED01").includes("Late cached PDF body"));

  f.reads.length = 0;
  result = await f.sync();
  assert.strictEqual(result.written, 0);
  assert.strictEqual(result.skipped, 2);
  assert.ok(!f.reads.includes(linkedPath) && !f.reads.includes(storedPath), "unchanged cache body should not be read");
  assert.ok(f.calls.some(args => args.join(" ") === "update"));

  // Same-size replacement and cache removal also invalidate the mirror.
  f.put(storedPath, "New cached PDF body!");
  result = await f.sync();
  assert.strictEqual(result.written, 1);
  assert.ok(f.md("STORED01").includes("New cached PDF body!"));
  f.files.delete(storedPath);
  result = await f.sync();
  assert.strictEqual(result.written, 1);
  assert.ok(!f.md("STORED01").includes("## Full Text"));

  // Child-only note changes may not modify the parent.
  f.note.getNote = () => "<p>Edited note</p>";
  f.note.dateModified = "2027-01-01 00:01:00";
  result = await f.sync();
  assert.strictEqual(result.written, 1);
  assert.ok(f.md("STORED01").includes("Edited note"));

  // Old parent-only sync-state must be refreshed on upgrade.
  f.put("/mirror/sync-state.json", JSON.stringify(Object.fromEntries(f.items.map(item => [item.key, item.dateModified]))));
  result = await f.sync();
  assert.strictEqual(result.written, 2);
  assert.ok(f.md("LINKED01").includes("Linked PDF unique token"));

  // A failed read should not cause a permanently stale mirror.
  f.put(storedPath, "Retry cached PDF body");
  f.failRead.add(storedPath);
  result = await f.sync();
  assert.strictEqual(result.written, 1);
  f.failRead.delete(storedPath);
  result = await f.sync();
  assert.strictEqual(result.written, 1);
  assert.ok(f.md("STORED01").includes("Retry cached PDF body"));

  // Deleted items continue to be pruned.
  f.items.pop();
  result = await f.sync();
  assert.strictEqual(f.md("STORED01"), undefined);
  assert.ok(!Object.hasOwn(f.state(), "STORED01"));
}

module.exports = testQmdSync;
if (require.main === module) {
  testQmdSync().then(() => console.log("QMD sync regression tests passed!")).catch(err => {
    console.error(err);
    process.exitCode = 1;
  });
}
