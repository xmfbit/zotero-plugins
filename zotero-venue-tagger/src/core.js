(function (root) {
  "use strict";

  const NEW_STYLE_RE = /(?:arXiv:\s*|arxiv\.org\/(?:abs|pdf|html|src)\/|10\.48550\/arXiv\.)(\d{4}\.\d{4,5})(?:v\d+)?/i;
  const OLD_STYLE_RE = /(?:arXiv:\s*|arxiv\.org\/(?:abs|pdf|html|src)\/|10\.48550\/arXiv\.)([a-z-]+(?:\.[a-z-]+)?\/\d{7})(?:v\d+)?/i;
  const BARE_ID_RE = /^(\d{4}\.\d{4,5})(?:v\d+)?$/i;

  const PREPRINT_MAP = [
    [/\barxiv\b|\bcorr\b|computing research repository/i, "arXiv"],
    [/\bbiorxiv\b/i, "bioRxiv"],
    [/\bmedrxiv\b/i, "medRxiv"],
    [/\bchemrxiv\b/i, "ChemRxiv"],
    [/\btechrxiv\b/i, "TechRxiv"],
    [/\bssrn\b/i, "SSRN"],
    [/\bresearch\s+square\b/i, "Research Square"],
    [/\bosf\s+preprints\b/i, "OSF Preprints"],
    [/\beartharxiv\b/i, "EarthArXiv"],
    [/\bengrxiv\b/i, "engrXiv"],
    [/\bpsyarxiv\b/i, "PsyArXiv"],
    [/\bsocarxiv\b/i, "SocArXiv"],
  ];

  // Ordered from most specific to general so compound names win cleanly.
  const VENUE_RULES = [
    // Journals & Nature/Science family
    [/\bnature\s+machine\s+intelligence\b|\bnat\.?\s*mach\.?\s*intell\.?/i, "Nature Machine Intelligence"],
    [/\bnature\s+computational\s+science\b/i, "Nature Computational Science"],
    [/\bnature\s+communications\b|\bnat\.?\s*commun\.?/i, "Nature Communications"],
    [/\bnature\s+methods\b/i, "Nature Methods"],
    [/\bnature\s+biotechnology\b/i, "Nature Biotechnology"],
    [/^nature$/i, "Nature"],
    [/\btransactions\s+on\s+pattern\s+analysis\s+and\s+machine\s+intelligence\b|\btpami\b/i, "IEEE TPAMI"],
    [/\btransactions\s+on\s+image\s+processing\b/i, "IEEE TIP"],
    [/\btransactions\s+on\s+visualization\s+and\s+computer\s+graphics\b|\btvcg\b/i, "IEEE TVCG"],
    [/\btransactions\s+on\s+graphics\b|\btog\b/i, "ACM TOG"],
    [/\binternational\s+journal\s+of\s+computer\s+vision\b|\bijcv\b/i, "IJCV"],
    [/\bjournal\s+of\s+machine\s+learning\s+research\b|\bjmlr\b/i, "JMLR"],
    [/\btransactions\s+on\s+machine\s+learning\s+research\b|\btmlr\b/i, "TMLR"],
    [/\btransactions\s+of\s+the\s+association\s+for\s+computational\s+linguistics\b|\btacl\b/i, "TACL"],
    [/\btransactions\s+on\s+neural\s+networks\s+and\s+learning\s+systems\b|\btnnls\b/i, "IEEE TNNLS"],
    [/\btransactions\s+on\s+knowledge\s+and\s+data\s+engineering\b|\btkde\b/i, "IEEE TKDE"],
    [/\btransactions\s+on\s+parallel\s+and\s+distributed\s+systems\b|\btpds\b/i, "IEEE TPDS"],
    [/\bproceedings\s+of\s+the\s+national\s+academy\s+of\s+sciences\b|\bpnas\b/i, "PNAS"],
    [/^science$/i, "Science"],
    [/^cell$/i, "Cell"],

    // Vision & Graphics
    [/\bcomputer\s+vision\s+and\s+pattern\s+recognition\b|\bcvpr\b/i, "CVPR"],
    [/\binternational\s+conference\s+on\s+computer\s+vision\b|\biccv\b/i, "ICCV"],
    [/\beuropean\s+conference\s+on\s+computer\s+vision\b|\beccv\b/i, "ECCV"],
    [/\bwinter\s+conference\s+on\s+applications\s+of\s+computer\s+vision\b|\bwacv\b/i, "WACV"],
    [/\bbritish\s+machine\s+vision\s+conference\b|\bbmvc\b/i, "BMVC"],
    [/\binternational\s+conference\s+on\s+3d\s+vision\b|\b3dv\b/i, "3DV"],
    [/\bsiggraph\s+asia\b/i, "SIGGRAPH Asia"],
    [/\bsiggraph\b/i, "SIGGRAPH"],

    // ML & AI
    [/\bneural\s+information\s+processing\s+systems\b|\bneurips\b|\bnips\b/i, "NeurIPS"],
    [/\binternational\s+conference\s+on\s+machine\s+learning\b|\bicml\b/i, "ICML"],
    [/\binternational\s+conference\s+on\s+learning\s+representations\b|\biclr\b/i, "ICLR"],
    [/\baaai\s+conference\s+on\s+artificial\s+intelligence\b|\baaai\b/i, "AAAI"],
    [/\binternational\s+joint\s+conference\s+on\s+artificial\s+intelligence\b|\bijcai\b/i, "IJCAI"],
    [/\baistats\b|\bartificial\s+intelligence\s+and\s+statistics\b/i, "AISTATS"],
    [/\buncertainty\s+in\s+artificial\s+intelligence\b|\buai\b/i, "UAI"],
    [/\bconference\s+on\s+learning\s+theory\b|\bcolt\b/i, "COLT"],
    [/\bknowledge\s+discovery\s+and\s+data\s+mining\b|\bsigkdd\b|\bkdd\b/i, "KDD"],
    [/\bthe\s+web\s+conference\b|\bworld\s+wide\s+web\b|\bwww\b/i, "WWW"],
    [/\bsigir\b/i, "SIGIR"],
    [/\brecsys\b/i, "RecSys"],

    // NLP & Speech
    [/\bfindings\s+of\b.*\bacl\b/i, "Findings of ACL"],
    [/\bfindings\s+of\b.*\bemnlp\b/i, "Findings of EMNLP"],
    [/\bannual\s+meeting\s+of\s+the\s+association\s+for\s+computational\s+linguistics\b|\bacl\b/i, "ACL"],
    [/\bempirical\s+methods\s+in\s+natural\s+language\s+processing\b|\bemnlp\b/i, "EMNLP"],
    [/\bnaacl\b|\bnorth\s+american\s+chapter\s+of\s+the\s+association\s+for\s+computational\s+linguistics\b/i, "NAACL"],
    [/\beacl\b/i, "EACL"],
    [/\bcoling\b/i, "COLING"],
    [/\bconference\s+on\s+language\s+modeling\b|\bcolm\b/i, "COLM"],
    [/\bicassp\b/i, "ICASSP"],
    [/\binterspeech\b/i, "INTERSPEECH"],

    // Systems, Arch, HPC, DB, PL, Security
    [/\bosdi\b|\boperating\s+systems\s+design\s+and\s+implementation\b/i, "OSDI"],
    [/\bsosp\b|\bsymposium\s+on\s+operating\s+systems\s+principles\b/i, "SOSP"],
    [/\bnsdi\b|\bnetworked\s+systems\s+design\s+and\s+implementation\b/i, "NSDI"],
    [/\busenix\s+annual\s+technical\s+conference\b|\busenix\s+atc\b/i, "USENIX ATC"],
    [/\beurosys\b/i, "EuroSys"],
    [/\basplos\b/i, "ASPLOS"],
    [/\bisca\b|\binternational\s+symposium\s+on\s+computer\s+architecture\b/i, "ISCA"],
    [/\bieee\/acm\s+international\s+symposium\s+on\s+microarchitecture\b|\bmicro-\d+\b|\bmicro\b/i, "MICRO"],
    [/\bhpca\b|\bhigh[- ]performance\s+computer\s+architecture\b/i, "HPCA"],
    [/\bhigh\s+performance\s+computing,\s*networking,\s*storage\s+and\s+analysis\b|\bsc\d{2}\b|\(sc\)/i, "SC"],
    [/\bppopp\b/i, "PPoPP"],
    [/\bmlsys\b|\bmachine\s+learning\s+and\s+systems\b/i, "MLSys"],
    [/\bsigcomm\b/i, "SIGCOMM"],
    [/\busenix\s+conference\s+on\s+file\s+and\s+storage\s+technologies\b|\bfast\b/i, "FAST"],
    [/\bvldb\b|\bvery\s+large\s+data\s+bases\b/i, "VLDB"],
    [/\bsigmod\b/i, "SIGMOD"],
    [/\bicde\b|\binternational\s+conference\s+on\s+data\s+engineering\b/i, "ICDE"],
    [/\bpldi\b/i, "PLDI"],
    [/\bpopl\b/i, "POPL"],
    [/\bicse\b|\binternational\s+conference\s+on\s+software\s+engineering\b/i, "ICSE"],
    [/\bfse\b|\bfoundations\s+of\s+software\s+engineering\b/i, "FSE"],
    [/\bsymposium\s+on\s+security\s+and\s+privacy\b|\bieee\s+s&p\b/i, "IEEE S&P"],
    [/\bcomputer\s+and\s+communications\s+security\b|\bacm\s+ccs\b/i, "CCS"],
    [/\busenix\s+security\b/i, "USENIX Security"],
    [/\bndss\b/i, "NDSS"],

    // Robotics
    [/\bicra\b|\binternational\s+conference\s+on\s+robotics\s+and\s+automation\b/i, "ICRA"],
    [/\biros\b|\bintelligent\s+robots\s+and\s+systems\b/i, "IROS"],
    [/\brobotics:\s*science\s+and\s+systems\b|\brss\b/i, "RSS"],
    [/\bconference\s+on\s+robot\s+learning\b|\bcorl\b/i, "CoRL"],
  ];

  const NEGATIVE_ARXIV_CLAUSE_RE = /\b(?:submitted\s+to|under\s+review|under\s+submission|in\s+submission|currently\s+under|rejected\s+(?:from|by|at)|withdrawn|to\s+be\s+submitted|in\s+preparation|for\s+review|anonymous\s+submission)\b/i;

  function normalizeBaseId(id) {
    return id ? String(id).trim().replace(/v\d+$/i, "") : "";
  }

  function extractArxivBaseId(fields) {
    if (!fields) return null;
    const candidates = [
      fields.archiveID,
      fields.DOI,
      fields.url,
      fields.extra,
    ];
    for (const raw of candidates) {
      if (!raw) continue;
      const text = String(raw).trim();
      let m = text.match(NEW_STYLE_RE);
      if (m) return normalizeBaseId(m[1]);
      m = text.match(OLD_STYLE_RE);
      if (m) return normalizeBaseId(m[1]);
      m = text.match(BARE_ID_RE);
      if (m) return normalizeBaseId(m[1]);
    }
    return null;
  }

  function extractDoi(fields) {
    if (!fields) return { doi: "", publisherDoi: "", arxivDoi: "" };
    const sources = [fields.DOI, fields.extra, fields.url];
    const doiRe = /\b(10\.\d{4,9}\/[^\s"'<>\]\)};,]+)/i;
    let found = "";
    for (const s of sources) {
      if (!s) continue;
      const m = String(s).match(doiRe);
      if (m) {
        found = m[1].replace(/[.,;]+$/, "");
        break;
      }
    }
    if (!found) return { doi: "", publisherDoi: "", arxivDoi: "" };
    if (/^10\.48550\/arxiv\./i.test(found)) {
      return { doi: found, publisherDoi: "", arxivDoi: found };
    }
    return { doi: found, publisherDoi: found, arxivDoi: "" };
  }

  function detectPreprintName(name) {
    if (!name || typeof name !== "string") return "";
    const trimmed = name.trim();
    if (!trimmed) return "";
    for (const [re, canonical] of PREPRINT_MAP) {
      if (re.test(trimmed)) return canonical;
    }
    if (/^(?:openreview(?:\.net)?|preprint|working\s+paper)$/i.test(trimmed)) {
      return "Preprint";
    }
    return "";
  }

  function isPreprintVenue(name) {
    return Boolean(detectPreprintName(name));
  }

  function normalizeTitleText(title) {
    return String(title || "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\$[^$]*\$/g, " ")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim()
      .replace(/\s+/g, " ");
  }

  function diceTokens(a, b) {
    const ta = a.split(" ").filter(Boolean);
    const tb = b.split(" ").filter(Boolean);
    if (!ta.length || !tb.length) return 0;
    const setA = new Set(ta);
    const setB = new Set(tb);
    let overlap = 0;
    for (const tok of setA) {
      if (setB.has(tok)) overlap++;
    }
    if (ta.length > 1 && tb.length > 1 && overlap < 2) return 0;
    return (2 * overlap) / (setA.size + setB.size);
  }

  function titlesMatch(titleA, titleB) {
    const a0 = normalizeTitleText(titleA);
    const b0 = normalizeTitleText(titleB);
    if (!a0 || !b0) return false;
    if (a0 === b0) return true;

    const stripPrefix = (s) => {
      const idx = String(s || "").indexOf(":");
      if (idx > 0 && idx < 24) {
        return normalizeTitleText(String(s).slice(idx + 1));
      }
      return "";
    };

    const variantsA = [a0, stripPrefix(titleA)].filter(Boolean);
    const variantsB = [b0, stripPrefix(titleB)].filter(Boolean);
    for (const va of variantsA) {
      for (const vb of variantsB) {
        if (va === vb) return true;
        if (diceTokens(va, vb) >= 0.85) return true;
      }
    }
    return false;
  }

  function extractYear(rawText, fallbackYear) {
    const text = String(rawText || "");
    const m4 = text.match(/\b((?:199\d|20[0-3]\d))\b/);
    if (m4) return Number(m4[1]);
    const mShort = text.match(/\b(?:SC|CVPR|ICCV|ECCV|NeurIPS|NIPS|ICML|ICLR|AAAI|IJCAI|ACL|EMNLP|OSDI|SOSP|NSDI|ASPLOS|ISCA|MICRO|HPCA)['’]?(2\d)\b/i);
    if (mShort) return 2000 + Number(mShort[1]);
    if (fallbackYear && Number(fallbackYear) >= 1990 && Number(fallbackYear) <= 2035) {
      return Number(fallbackYear);
    }
    return null;
  }

  function normalizeVenueName(rawName, yearHint) {
    if (!rawName || typeof rawName !== "string") return null;
    let cleaned = rawName
      .replace(/<[^>]+>/g, " ")
      .replace(/&amp;/gi, "&")
      .replace(/\s+/g, " ")
      .trim();
    if (!cleaned) return null;

    // Handle OpenAlex slash-joined proceedings suffix like "... (CVPR)/Proceedings - ..." without breaking "IEEE/CVF"
    if (/\/proceedings\b/i.test(cleaned)) {
      cleaned = cleaned.split(/\/proceedings\b/i)[0].trim();
    }

    const preprint = detectPreprintName(cleaned);
    if (preprint) {
      return { venue: preprint, year: null, status: "preprint" };
    }

    const year = extractYear(cleaned, yearHint);
    const isWorkshop = /\bworkshop(?:s)?\b/i.test(cleaned);

    for (const [re, abbr] of VENUE_RULES) {
      if (re.test(cleaned)) {
        const name = isWorkshop && !/workshop/i.test(abbr) ? `${abbr} Workshop` : abbr;
        return { venue: name, year, status: "formal" };
      }
    }

    // Generic cleanup for unmapped venues
    let concise = cleaned
      .replace(/^(?:proceedings\s+of\s+(?:the\s+)?|in\s+proceedings\s+of\s+(?:the\s+)?)/i, "")
      .replace(/^(?:(?:199\d|20[0-3]\d)\s+)?(?:ieee\/cvf|ieee\/acm|acm\/ieee|ieee|acm)\s+/i, (m) => {
        // Keep short "IEEE Transactions..." prefix
        return /transactions/i.test(cleaned) ? m.replace(/^(?:199\d|20[0-3]\d)\s+/i, "") : "";
      })
      .replace(/^\d{1,2}(?:st|nd|rd|th)\s+/i, "")
      .replace(/\b(?:199\d|20[0-3]\d)\b/g, "")
      .replace(/\s*\([^)]*\)\s*$/g, "")
      .replace(/[,:;.\-\s]+$/g, "")
      .replace(/\s+/g, " ")
      .trim();

    if (!concise) concise = cleaned;
    if (concise.length > 52) {
      // Check if an uppercase acronym sits in parens like "(KDD)"
      const parenAbbr = cleaned.match(/\(([A-Z][A-Za-z0-9&\-]{1,14})\)/);
      if (parenAbbr) concise = parenAbbr[1];
      else concise = concise.slice(0, 49).trim() + "…";
    }

    return { venue: concise, year, status: "formal" };
  }

  function extractVenueFromArxivText(text, fallbackYear, { isJournalRef = false } = {}) {
    if (!text || typeof text !== "string") return null;
    const clauses = text
      .split(/[;\n]+|\.(?=\s+[A-Z])/)
      .map((s) => s.trim())
      .filter(Boolean);

    for (const clause of clauses) {
      if (!isJournalRef && NEGATIVE_ARXIV_CLAUSE_RE.test(clause)) {
        continue;
      }
      if (!isJournalRef && /\b(?:preprint|arxiv)\b/i.test(clause) && !/\baccepted\b|\bto appear\b|\bpublished\b/i.test(clause)) {
        continue;
      }

      const clauseYear = extractYear(clause, fallbackYear);
      // Direct rule match inside clause
      for (const [re, abbr] of VENUE_RULES) {
        if (re.test(clause)) {
          const isWorkshop = /\bworkshop(?:s)?\b/i.test(clause);
          return {
            venue: isWorkshop && !/workshop/i.test(abbr) ? `${abbr} Workshop` : abbr,
            year: clauseYear,
            status: "formal",
          };
        }
      }

      // If journal_ref or explicit acceptance phrase, normalize stripped venue
      const acceptMatch = clause.match(/(?:accepted\s+(?:at|to|by|in|for)|to\s+appear\s+(?:at|in)|published\s+(?:at|in))\s+(?:the\s+)?([^,;]+?)(?:\s*\(|$|,)/i);
      if (acceptMatch) {
        const norm = normalizeVenueName(acceptMatch[1], clauseYear);
        if (norm && norm.status === "formal") return norm;
      }
      if (isJournalRef) {
        // Strip trailing vol/pages e.g. "Nature Machine Intelligence, 4(2), 120-131 (2022)"
        const head = clause.replace(/\s*\d+\s*(?:\(\d+\))?\s*[:,]\s*\d+[\-–\d]*.*$/, "").trim();
        const norm = normalizeVenueName(head || clause, clauseYear);
        if (norm && norm.status === "formal") return norm;
      }
    }
    return null;
  }

  function decodeXmlEntities(text) {
    return String(text || "")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&amp;/g, "&")
      .trim();
  }

  function parseArxivAtomEntry(xmlText) {
    if (!xmlText || typeof xmlText !== "string") return null;
    const entryMatch = xmlText.match(/<entry\b[^>]*>([\s\S]*?)<\/entry>/i);
    if (!entryMatch) return null;
    const body = entryMatch[1];

    const pickTag = (tag) => {
      const m = body.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i"));
      return m ? decodeXmlEntities(m[1]).replace(/\s+/g, " ").trim() : "";
    };

    const published = pickTag("published");
    const yearMatch = published.match(/^(\d{4})-/);
    return {
      title: pickTag("title"),
      comment: pickTag("arxiv:comment"),
      journalRef: pickTag("arxiv:journal_ref"),
      doi: pickTag("arxiv:doi"),
      publishedYear: yearMatch ? Number(yearMatch[1]) : null,
    };
  }

  function pickVenueFromOpenAlexWork(work, itemTitle) {
    if (!work || typeof work !== "object") return null;
    if (itemTitle && work.title && !titlesMatch(itemTitle, work.title)) {
      return null;
    }

    const workYear = Number.isInteger(work.publication_year) ? work.publication_year : null;
    const locs = [];
    if (work.primary_location && typeof work.primary_location === "object") {
      locs.push(work.primary_location);
    }
    if (Array.isArray(work.locations)) {
      locs.push(...work.locations);
    }

    const candidates = [];
    let hasPreprint = null;
    for (const loc of locs) {
      if (!loc || typeof loc !== "object") continue;
      const src = loc.source && typeof loc.source === "object" ? loc.source : {};
      const srcType = String(src.type || "").toLowerCase();
      const rawCandidates = [loc.raw_source_name, src.display_name].filter(Boolean);
      for (const raw of rawCandidates) {
        const norm = normalizeVenueName(raw, workYear);
        if (!norm) continue;
        if (norm.status === "formal") {
          // Prefer journal/conference types over unlabelled repo entries
          const weight = srcType === "journal" || srcType === "conference" ? 2 : 1;
          candidates.push({ ...norm, weight });
        }
        else if (norm.status === "preprint" && !hasPreprint) {
          hasPreprint = norm;
        }
      }
    }

    if (candidates.length > 0) {
      candidates.sort((a, b) => b.weight - a.weight);
      const best = candidates[0];
      return { venue: best.venue, year: best.year || workYear, status: "formal" };
    }
    return hasPreprint;
  }

  function pickVenueFromCrossrefItem(item, itemTitle) {
    if (!item || typeof item !== "object") return null;
    const crTitle = Array.isArray(item.title) ? item.title[0] : item.title;
    if (itemTitle && crTitle && !titlesMatch(itemTitle, crTitle)) {
      return null;
    }

    const type = String(item.type || "").toLowerCase();
    const containers = Array.isArray(item["container-title"]) ? item["container-title"] : [];
    const shortContainers = Array.isArray(item["short-container-title"]) ? item["short-container-title"] : [];
    const eventName = item.event && item.event.name ? String(item.event.name) : "";
    const pubParts = item.published && Array.isArray(item.published["date-parts"]) && item.published["date-parts"][0];
    const year = pubParts && pubParts[0] ? Number(pubParts[0]) : null;

    if (type === "posted-content") {
      const pre = detectPreprintName(containers[0] || item.publisher || "") || "arXiv";
      return { venue: pre, year: null, status: "preprint" };
    }

    for (const raw of [...containers, ...shortContainers, eventName].filter(Boolean)) {
      const norm = normalizeVenueName(raw, year);
      if (norm && norm.status === "formal") {
        return norm;
      }
    }
    return null;
  }

  function pickVenueFromS2Paper(paper) {
    if (!paper || typeof paper !== "object") return null;
    const year = Number.isInteger(paper.year) ? paper.year : null;
    const pv = paper.publicationVenue && typeof paper.publicationVenue === "object" ? paper.publicationVenue : {};
    const candidates = [];
    if (pv.name) candidates.push(pv.name);
    if (Array.isArray(pv.alternate_names)) {
      // Short uppercase names like CVPR/NeurIPS are informative
      candidates.push(...pv.alternate_names);
    }
    if (paper.venue) candidates.push(paper.venue);

    for (const raw of candidates) {
      const norm = normalizeVenueName(raw, year);
      if (norm && norm.status === "formal") {
        return norm;
      }
    }
    for (const raw of candidates) {
      const norm = normalizeVenueName(raw, year);
      if (norm && norm.status === "preprint") {
        return norm;
      }
    }
    return null;
  }

  function formatVenueDisplay(info, { includeYear = true } = {}) {
    if (!info || info.status === "unknown") return "Unknown";
    if (info.status === "preprint") return info.venue || "arXiv";
    const base = String(info.venue || "").trim();
    if (!base) return "Unknown";
    if (includeYear && info.year && !new RegExp(`\\b${info.year}\\b`).test(base)) {
      return `${base} ${info.year}`;
    }
    return base;
  }

  function readVenueFromExtra(extra) {
    if (!extra || typeof extra !== "string") return "";
    const m = extra.match(/^Venue:\s*(.+)$/im);
    return m ? m[1].trim() : "";
  }

  function upsertVenueInExtra(extra, venueDisplay) {
    const cleanVenue = String(venueDisplay || "").trim();
    if (!cleanVenue) return String(extra || "");
    const line = `Venue: ${cleanVenue}`;
    const raw = String(extra || "").replace(/\r\n/g, "\n");
    if (!raw.trim()) return line;
    if (/^Venue:\s*.*$/im.test(raw)) {
      return raw.replace(/^Venue:\s*.*$/im, line);
    }
    return `${line}\n${raw}`;
  }

  function computeTagUpdates(existingTags, { prevVenue, newVenue } = {}) {
    const current = Array.isArray(existingTags) ? existingTags.map((t) => String(t || "").trim()).filter(Boolean) : [];
    const target = String(newVenue || "").trim();
    if (!target) return { tagsToAdd: [], tagsToRemove: [] };

    const staleSet = new Set(["arxiv", "unknown"]);
    if (prevVenue && String(prevVenue).trim()) {
      const p = String(prevVenue).trim();
      staleSet.add(p.toLowerCase());
      const withoutYear = p.replace(/\s+\b(?:199\d|20[0-3]\d)\b$/, "").trim();
      if (withoutYear) staleSet.add(withoutYear.toLowerCase());
    }

    const tagsToRemove = [];
    let alreadyHasTarget = false;
    for (const tag of current) {
      if (tag === target) {
        alreadyHasTarget = true;
        continue;
      }
      if (staleSet.has(tag.toLowerCase())) {
        tagsToRemove.push(tag);
      }
    }

    return {
      tagsToAdd: alreadyHasTarget ? [] : [target],
      tagsToRemove,
    };
  }

  function classifyStatusFromDisplay(displayText) {
    const s = String(displayText || "").trim();
    if (!s || /^unknown$/i.test(s)) return "unknown";
    if (isPreprintVenue(s)) return "preprint";
    return "formal";
  }

  const exported = {
    normalizeBaseId,
    extractArxivBaseId,
    extractDoi,
    detectPreprintName,
    isPreprintVenue,
    titlesMatch,
    normalizeVenueName,
    extractVenueFromArxivText,
    parseArxivAtomEntry,
    pickVenueFromOpenAlexWork,
    pickVenueFromCrossrefItem,
    pickVenueFromS2Paper,
    formatVenueDisplay,
    readVenueFromExtra,
    upsertVenueInExtra,
    computeTagUpdates,
    classifyStatusFromDisplay,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = exported;
  }
  root.VenueTaggerCore = exported;
})(this);
