#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith("--")) {
      throw new Error(`Unexpected argument: ${token}`);
    }
    const key = token.slice(2);
    const val = argv[++i];
    if (val === undefined || val.startsWith("--")) {
      throw new Error(`Missing value for --${key}`);
    }
    args[key] = val;
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const pluginDir = args["plugin-dir"];
  const version = args["version"];
  const tag = args["tag"];
  const xpiPath = args["xpi-path"];
  const repo = args["repo"] || "xmfbit/zotero-plugins";

  if (!pluginDir || !version || !tag || !xpiPath) {
    throw new Error("Usage: update-updates-json.mjs --plugin-dir <dir> --version <ver> --tag <tag> --xpi-path <xpi> [--repo <owner/repo>] [--updates-path <file>]");
  }

  const manifestPath = path.join(pluginDir, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const zoteroApp = manifest.applications && manifest.applications.zotero;
  const addonId = zoteroApp && zoteroApp.id;
  if (!addonId) {
    throw new Error(`Missing applications.zotero.id in ${manifestPath}`);
  }

  const strictMin = zoteroApp.strict_min_version || "7.0";
  const strictMax = zoteroApp.strict_max_version || "11.*";

  const xpiBytes = fs.readFileSync(xpiPath);
  const sha256 = crypto.createHash("sha256").update(xpiBytes).digest("hex");
  const xpiBasename = path.basename(xpiPath);

  const updatesPath = args["updates-path"] || path.join(pluginDir, "updates.json");
  let updatesData = { addons: {} };
  if (fs.existsSync(updatesPath)) {
    updatesData = JSON.parse(fs.readFileSync(updatesPath, "utf8"));
  }
  if (!updatesData || typeof updatesData !== "object") {
    updatesData = { addons: {} };
  }
  if (!updatesData.addons || typeof updatesData.addons !== "object") {
    updatesData.addons = {};
  }
  const addonObj = updatesData.addons[addonId] && typeof updatesData.addons[addonId] === "object"
    ? updatesData.addons[addonId]
    : { updates: [] };
  const existingUpdates = Array.isArray(addonObj.updates) ? addonObj.updates : [];

  const nextEntry = {
    version,
    update_link: `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(xpiBasename)}`,
    update_hash: `sha256:${sha256}`,
    update_info_url: `https://github.com/${repo}/releases/tag/${encodeURIComponent(tag)}`,
    applications: {
      zotero: {
        strict_min_version: strictMin,
        strict_max_version: strictMax,
      },
    },
  };

  const filtered = existingUpdates.filter((entry) => entry && entry.version !== version);
  filtered.push(nextEntry);
  updatesData.addons[addonId] = { updates: filtered };

  fs.writeFileSync(updatesPath, JSON.stringify(updatesData, null, 2) + "\n", "utf8");
  console.log(`Updated ${updatesPath}: ${addonId} -> ${version} (sha256:${sha256.slice(0, 12)}...)`);
}

main();
