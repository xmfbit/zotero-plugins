(function (root) {
  "use strict";

  const MODERN_ID_RE = /\b(\d{4}\.\d{4,5})(?:v(\d+))?\b/i;
  const LEGACY_ARCHIVE_RE = /\b([a-z-]+(?:\.[a-z]{2})?\/\d{7})(?:v(\d+))?\b/i;
  const ARXIV_DOI_RE = /10\.48550\/arXiv\.([^\s,;]+)/i;
  const ARXIV_URL_RE = /https?:\/\/(?:export\.)?arxiv\.org\/(?:abs|pdf|html|e-print)\/([^?\s#]+?)(?:\.pdf)?(?:[?#]|$)/i;
  const ARXIV_PREFIX_RE = /\barXiv\s*:\s*([^\s,\];]+)/i;
  const EXTRA_VERSION_RE = /^arXiv-Version:\s*v(\d+)(?:\s*\((\d{4}-\d{2}-\d{2})\))?/im;
  const ATT_VERSION_RE = /(?:\bv|[_(\s-]v)(\d+)\b/i;

  function normalizeBaseId(rawId) {
    if (!rawId) return null;
    let s = String(rawId).trim().replace(/^arXiv:/i, "").replace(/\.pdf$/i, "");
    let ver = null;
    let m = s.match(MODERN_ID_RE);
    if (m) {
      ver = m[2] ? parseInt(m[2], 10) : null;
      return { baseId: m[1], version: ver };
    }
    m = s.match(LEGACY_ARCHIVE_RE);
    if (m) {
      ver = m[2] ? parseInt(m[2], 10) : null;
      return { baseId: m[1].toLowerCase(), version: ver };
    }
    return null;
  }

  function normalizeDateYMD(raw) {
    if (!raw) return null;
    const m = String(raw).trim().match(/(\d{4}-\d{2}-\d{2})/);
    return m ? m[1] : null;
  }

  function extractArxivInfo(fields) {
    if (!fields || typeof fields !== "object") return null;

    let baseId = null;
    let maxVersion = null;
    let recordedDate = null;

    const recordCandidate = (parsed) => {
      if (!parsed) return;
      if (!baseId) baseId = parsed.baseId;
      if (parsed.version !== null && parsed.baseId === baseId) {
        if (maxVersion === null || parsed.version > maxVersion) {
          maxVersion = parsed.version;
        }
      }
    };

    const extra = fields.extra ? String(fields.extra) : "";
    const extraVerMatch = extra.match(EXTRA_VERSION_RE);
    if (extraVerMatch) {
      maxVersion = parseInt(extraVerMatch[1], 10);
      if (extraVerMatch[2]) recordedDate = extraVerMatch[2];
    }

    if (fields.archiveID) {
      recordCandidate(normalizeBaseId(fields.archiveID));
    }
    if (fields.DOI) {
      const m = String(fields.DOI).match(ARXIV_DOI_RE);
      if (m) recordCandidate(normalizeBaseId(m[1]));
    }
    if (fields.url) {
      const m = String(fields.url).match(ARXIV_URL_RE);
      if (m) recordCandidate(normalizeBaseId(m[1]));
    }
    if (extra) {
      const m = extra.match(ARXIV_PREFIX_RE);
      if (m) recordCandidate(normalizeBaseId(m[1]));
      const um = extra.match(ARXIV_URL_RE);
      if (um) recordCandidate(normalizeBaseId(um[1]));
      const dm = extra.match(ARXIV_DOI_RE);
      if (dm) recordCandidate(normalizeBaseId(dm[1]));
    }

    if (!baseId) return null;
    return {
      baseId,
      recordedVersion: maxVersion,
      recordedDate,
    };
  }

  function decodeXmlEntities(str) {
    if (!str) return "";
    return str
      .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
      .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, "&");
  }

  function collapseWhitespace(str) {
    return String(str || "").replace(/\s+/g, " ").trim();
  }

  function extractTagText(block, tagName) {
    const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, "i");
    const m = block.match(re);
    return m ? decodeXmlEntities(m[1]) : "";
  }

  function parseArxivAtomXml(xmlText) {
    const entries = new Map();
    if (!xmlText || typeof xmlText !== "string") return entries;

    const entryRe = /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi;
    let match;
    while ((match = entryRe.exec(xmlText)) !== null) {
      const block = match[1];
      const idRaw = collapseWhitespace(extractTagText(block, "id"));
      const urlMatch = idRaw.match(ARXIV_URL_RE);
      const parsed = urlMatch ? normalizeBaseId(urlMatch[1]) : normalizeBaseId(idRaw);
      if (!parsed) continue;

      const baseId = parsed.baseId;
      const version = parsed.version || 1;
      const title = collapseWhitespace(extractTagText(block, "title"));
      if (!title || title.toLowerCase() === "error") continue;

      const publishedDate = normalizeDateYMD(extractTagText(block, "published"));
      const updatedDate = normalizeDateYMD(extractTagText(block, "updated")) || publishedDate;
      const abstract = collapseWhitespace(extractTagText(block, "summary"));

      const authors = [];
      const authorRe = /<author\b[^>]*>([\s\S]*?)<\/author>/gi;
      let am;
      while ((am = authorRe.exec(block)) !== null) {
        const name = collapseWhitespace(extractTagText(am[1], "name"));
        if (name) authors.push(name);
      }

      let primaryCategory = "";
      const catMatch = block.match(/<arxiv:primary_category\b[^>]*\bterm=["']([^"']+)["']/i);
      if (catMatch) {
        primaryCategory = decodeXmlEntities(catMatch[1]).trim();
      }

      entries.set(baseId, {
        baseId,
        version,
        publishedDate,
        updatedDate,
        title,
        abstract,
        authors,
        primaryCategory,
        pdfUrl: `https://arxiv.org/pdf/${baseId}v${version}.pdf`,
        absUrl: `https://arxiv.org/abs/${baseId}`,
      });
    }
    return entries;
  }

  function extractAttachmentVersion(att) {
    if (!att) return null;
    const candidates = [att.title || "", att.filename || ""];
    let maxV = null;
    for (const text of candidates) {
      const m = String(text).match(ATT_VERSION_RE);
      if (m) {
        const v = parseInt(m[1], 10);
        if (maxV === null || v > maxV) maxV = v;
      }
    }
    return maxV;
  }

  function detectLocalVersionState(itemInfo, attachments) {
    const arxivInfo = extractArxivInfo(itemInfo);
    const pdfAttachments = (attachments || []).filter(
      (a) => !a.deleted && (!a.contentType || a.contentType === "application/pdf")
    );

    let maxAttachmentVersion = null;
    let newestPdfDateAdded = null;
    const attachedVersions = new Set();

    for (const att of pdfAttachments) {
      const av = extractAttachmentVersion(att);
      if (av !== null) {
        attachedVersions.add(av);
        if (maxAttachmentVersion === null || av > maxAttachmentVersion) {
          maxAttachmentVersion = av;
        }
      }
      const d = normalizeDateYMD(att.dateAdded);
      if (d && (!newestPdfDateAdded || d > newestPdfDateAdded)) {
        newestPdfDateAdded = d;
      }
    }

    let knownVersion = arxivInfo ? arxivInfo.recordedVersion : null;
    if (maxAttachmentVersion !== null) {
      knownVersion = knownVersion === null ? maxAttachmentVersion : Math.max(knownVersion, maxAttachmentVersion);
    }

    return {
      arxivInfo,
      hasPdf: pdfAttachments.length > 0,
      pdfCount: pdfAttachments.length,
      maxAttachmentVersion,
      attachedVersions: Array.from(attachedVersions).sort((a, b) => a - b),
      knownVersion,
      newestPdfDateAdded,
      itemDate: normalizeDateYMD(itemInfo && itemInfo.date),
    };
  }

  function decideUpdateAction(localState, remoteEntry, options) {
    const opts = Object.assign({ forceDownload: false, syncDateForSynced: true }, options || {});
    if (!remoteEntry) {
      return { action: "skip", reason: "no_remote_entry" };
    }

    const remoteVer = remoteEntry.version;
    const remoteDate = remoteEntry.updatedDate;
    const dateOutOfSync = Boolean(opts.syncDateForSynced && remoteDate && localState.itemDate !== remoteDate);

    if (opts.forceDownload) {
      if (localState.attachedVersions && localState.attachedVersions.includes(remoteVer)) {
        if (dateOutOfSync || localState.knownVersion !== remoteVer) {
          return { action: "sync_metadata_only", reason: "version_already_attached_sync_meta" };
        }
        return { action: "up_to_date", reason: "version_already_attached" };
      }
      return { action: "download_new", reason: "forced" };
    }

    if (!localState.hasPdf) {
      return { action: "download_new", reason: "missing_pdf" };
    }

    if (localState.knownVersion !== null) {
      if (remoteVer > localState.knownVersion) {
        return { action: "download_new", reason: "newer_version" };
      }
      if (remoteVer === localState.knownVersion) {
        if (dateOutOfSync) {
          return { action: "sync_metadata_only", reason: "date_out_of_sync" };
        }
        return { action: "up_to_date", reason: "same_version" };
      }
      return { action: "up_to_date", reason: "local_newer_or_equal" };
    }

    // Legacy item without explicit version tags
    if (remoteVer === 1) {
      return { action: "sync_metadata_only", reason: "baseline_v1" };
    }

    if (localState.newestPdfDateAdded && remoteDate && localState.newestPdfDateAdded < remoteDate) {
      return { action: "download_new", reason: "legacy_pdf_older_than_latest" };
    }

    return { action: "sync_metadata_only", reason: "baseline_latest_sync_date" };
  }

  function mergeExtraField(existingExtra, baseId, version, updatedDate, primaryCategory) {
    const lines = existingExtra ? String(existingExtra).split(/\r?\n/) : [];
    const filtered = [];
    let hasArxivIdLine = false;

    for (const line of lines) {
      if (/^arXiv-Version:/i.test(line.trim())) {
        continue;
      }
      if (new RegExp(`^arXiv\\s*:\\s*${baseId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i").test(line.trim())) {
        hasArxivIdLine = true;
      }
      filtered.push(line);
    }

    if (!hasArxivIdLine && baseId) {
      const catPart = primaryCategory ? ` [${primaryCategory}]` : "";
      filtered.push(`arXiv:${baseId}${catPart}`);
    }

    const datePart = updatedDate ? ` (${updatedDate})` : "";
    filtered.push(`arXiv-Version: v${version}${datePart}`);

    return filtered
      .map((l) => l.trimEnd())
      .filter((l, idx, arr) => !(l === "" && (idx === 0 || idx === arr.length - 1)))
      .join("\n");
  }

  function buildAttachmentMeta(itemTitle, baseId, version, updatedDate) {
    const dateSuffix = updatedDate ? ` - ${updatedDate}` : "";
    const title = `PDF (v${version}${dateSuffix})`;
    const safeId = String(baseId || "arxiv").replace(/[^a-zA-Z0-9._-]+/g, "_");
    const safeTitle = String(itemTitle || "")
      .replace(/[\\/:*?"<>|]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 56)
      .trim();
    const fileBaseName = safeTitle ? `${safeId}v${version}_${safeTitle}` : `${safeId}v${version}`;
    return { title, fileBaseName };
  }

  const exported = {
    extractArxivInfo,
    parseArxivAtomXml,
    detectLocalVersionState,
    decideUpdateAction,
    mergeExtraField,
    buildAttachmentMeta,
    normalizeBaseId,
    normalizeDateYMD,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = exported;
  }
  root.ArxivUpdaterCore = exported;
})(typeof globalThis !== "undefined" ? globalThis : this);
