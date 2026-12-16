/* global Zotero, VenueTaggerCore */

(function (root) {
  "use strict";

  function getCore() {
    if (typeof VenueTaggerCore !== "undefined") return VenueTaggerCore;
    if (root && root.VenueTaggerCore) return root.VenueTaggerCore;
    if (typeof require === "function") return require("./core.js");
    throw new Error("VenueTaggerCore is not loaded");
  }

  let s2CooldownUntil = 0;

  async function defaultHttpGet(url, { headers = {}, timeout = 12000 } = {}) {
    try {
      const req = await Zotero.HTTP.request("GET", url, {
        timeout,
        headers,
        errorDelayMax: 0,
        successCodes: false,
      });
      return { status: req.status, text: req.responseText || "" };
    }
    catch (e) {
      if (e && typeof e.status === "number") {
        return {
          status: e.status,
          text: (e.xmlhttp && e.xmlhttp.responseText) || "",
        };
      }
      return { status: 0, text: "" };
    }
  }

  async function safeJsonGet(url, httpGetFn, headers = {}) {
    const res = await httpGetFn(url, { headers, timeout: 15000 });
    if (!res || res.status < 200 || res.status >= 300 || !res.text) {
      return { status: res ? res.status : 0, json: null };
    }
    try {
      return { status: res.status, json: JSON.parse(res.text) };
    }
    catch {
      return { status: res.status, json: null };
    }
  }

  async function resolveVenue({ fields, s2ApiKey = "", version = "1.0.0", httpGetFn } = {}) {
    const core = getCore();
    const getFn = httpGetFn || defaultHttpGet;
    const f = fields || {};
    const ua = `zotero-venue-tagger/${version} (mailto:xmfbit@gmail.com)`;
    const baseHeaders = { "User-Agent": ua, "Accept": "application/json,application/xml,*/*" };

    const dateYearMatch = String(f.date || "").match(/\b(199\d|20[0-3]\d)\b/);
    const localYearHint = dateYearMatch ? Number(dateYearMatch[1]) : null;

    // Stage 0: Check existing formal venue in Zotero item metadata
    let localPreprint = null;
    for (const rawLocal of [f.conferenceName, f.proceedingsTitle, f.publicationTitle]) {
      const norm = core.normalizeVenueName(rawLocal, localYearHint);
      if (!norm) continue;
      if (norm.status === "formal") {
        return { ...norm, source: "local_metadata" };
      }
      if (norm.status === "preprint" && !localPreprint) {
        localPreprint = norm;
      }
    }

    const baseId = core.extractArxivBaseId(f);
    const { publisherDoi } = core.extractDoi(f);
    let discoveredDoi = publisherDoi;
    let searchTitle = String(f.title || "").trim();
    let bestPreprint = localPreprint;
    let fallbackYear = localYearHint;

    // Stage 1: arXiv Atom API (journal_ref / comment / publisher doi)
    if (baseId) {
      try {
        const axRes = await getFn(`https://export.arxiv.org/api/query?id_list=${encodeURIComponent(baseId)}`, {
          headers: baseHeaders,
          timeout: 15000,
        });
        if (axRes.status === 200 && axRes.text) {
          const entry = core.parseArxivAtomEntry(axRes.text);
          if (entry) {
            if (!searchTitle && entry.title) searchTitle = entry.title;
            if (!fallbackYear && entry.publishedYear) fallbackYear = entry.publishedYear;
            if (entry.doi && !/^10\.48550\/arxiv\./i.test(entry.doi) && !discoveredDoi) {
              discoveredDoi = entry.doi;
            }
            if (entry.journalRef) {
              const jv = core.extractVenueFromArxivText(entry.journalRef, fallbackYear, { isJournalRef: true });
              if (jv && jv.status === "formal") {
                return { ...jv, source: "arxiv_journal_ref" };
              }
            }
            if (entry.comment) {
              const cv = core.extractVenueFromArxivText(entry.comment, fallbackYear, { isJournalRef: false });
              if (cv && cv.status === "formal") {
                return { ...cv, source: "arxiv_comment" };
              }
            }
          }
        }
      }
      catch {}
    }

    // Stage 2: OpenAlex (publisher DOI -> arXiv DOI -> strict title search)
    const oaSelect = "title,publication_year,doi,primary_location,locations";
    try {
      if (discoveredDoi) {
        const oaDoi = await safeJsonGet(
          `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(discoveredDoi)}?select=${oaSelect}`,
          getFn,
          baseHeaders
        );
        if (oaDoi.json) {
          const res = core.pickVenueFromOpenAlexWork(oaDoi.json, null);
          if (res && res.status === "formal") return { ...res, source: "openalex_doi" };
          if (res && res.status === "preprint" && !bestPreprint) bestPreprint = res;
        }
      }

      if (baseId) {
        const oaAx = await safeJsonGet(
          `https://api.openalex.org/works/https://doi.org/10.48550/arXiv.${encodeURIComponent(baseId)}?select=${oaSelect}`,
          getFn,
          baseHeaders
        );
        if (oaAx.json) {
          const res = core.pickVenueFromOpenAlexWork(oaAx.json, searchTitle || null);
          if (res && res.status === "formal") return { ...res, source: "openalex_arxiv_doi" };
          if (res && res.status === "preprint" && !bestPreprint) bestPreprint = res;
        }
      }

      if (searchTitle) {
        const oaSearch = await safeJsonGet(
          `https://api.openalex.org/works?search=${encodeURIComponent(searchTitle)}&per-page=5&select=${oaSelect}`,
          getFn,
          baseHeaders
        );
        const results = oaSearch.json && Array.isArray(oaSearch.json.results) ? oaSearch.json.results : [];
        for (const work of results) {
          const res = core.pickVenueFromOpenAlexWork(work, searchTitle);
          if (res && res.status === "formal") return { ...res, source: "openalex_title" };
          if (res && res.status === "preprint" && !bestPreprint) bestPreprint = res;
        }
      }
    }
    catch {}

    // Stage 3: Crossref (publisher DOI -> strict title query)
    try {
      if (discoveredDoi) {
        const crDoi = await safeJsonGet(
          `https://api.crossref.org/works/${encodeURIComponent(discoveredDoi)}`,
          getFn,
          baseHeaders
        );
        const msg = crDoi.json && crDoi.json.message;
        if (msg) {
          const res = core.pickVenueFromCrossrefItem(msg, null);
          if (res && res.status === "formal") return { ...res, source: "crossref_doi" };
          if (res && res.status === "preprint" && !bestPreprint) bestPreprint = res;
        }
      }

      if (searchTitle) {
        const crSearch = await safeJsonGet(
          `https://api.crossref.org/works?query.title=${encodeURIComponent(searchTitle)}&rows=4&select=title,container-title,short-container-title,event,type,published,DOI`,
          getFn,
          baseHeaders
        );
        const items =
          crSearch.json && crSearch.json.message && Array.isArray(crSearch.json.message.items)
            ? crSearch.json.message.items
            : [];
        for (const item of items) {
          const res = core.pickVenueFromCrossrefItem(item, searchTitle);
          if (res && res.status === "formal") return { ...res, source: "crossref_title" };
          if (res && res.status === "preprint" && !bestPreprint) bestPreprint = res;
        }
      }
    }
    catch {}

    // Stage 4: Semantic Scholar fallback (gracefully skips 429 with session cooldown)
    try {
      const hasS2Key = Boolean(s2ApiKey && String(s2ApiKey).trim());
      const s2LookupId = discoveredDoi
        ? `DOI:${discoveredDoi}`
        : baseId
          ? `ARXIV:${baseId}`
          : "";
      if (s2LookupId && (hasS2Key || Date.now() >= s2CooldownUntil)) {
        const s2Headers = { ...baseHeaders };
        if (hasS2Key) {
          s2Headers["x-api-key"] = String(s2ApiKey).trim();
        }
        const s2Res = await safeJsonGet(
          `https://api.semanticscholar.org/graph/v1/paper/${encodeURIComponent(s2LookupId)}?fields=venue,publicationVenue,year`,
          getFn,
          s2Headers
        );
        if (s2Res.status === 429 && !hasS2Key) {
          s2CooldownUntil = Date.now() + 5 * 60 * 1000;
        }
        if (s2Res.json) {
          const res = core.pickVenueFromS2Paper(s2Res.json);
          if (res && res.status === "formal") return { ...res, source: "semantic_scholar" };
          if (res && res.status === "preprint" && !bestPreprint) bestPreprint = res;
        }
      }
    }
    catch {}

    // Stage 5: Preprint or Unknown fallback
    if (baseId) {
      return { venue: "arXiv", year: null, status: "preprint", source: "fallback_arxiv" };
    }
    if (bestPreprint) {
      return { ...bestPreprint, source: "fallback_preprint" };
    }
    return { venue: "Unknown", year: null, status: "unknown", source: "fallback_unknown" };
  }

  const exported = {
    resolveVenue,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = exported;
  }
  root.VenueTaggerProviders = exported;
})(this);
