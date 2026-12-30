#!/usr/bin/env python3
"""Adaptive wrapper around BabelDOC CLI.

1. Fixes compatibility with modern OpenAI (GPT-6+, GPT-5, o-series) and
   Gemini-4 OpenAI-compatible endpoints (temperature / max_tokens ->
   max_completion_tokens).
2. Performs a fast pre-flight API check before running full PDF layout/translation.
3. Protects Algorithm/pseudocode blocks, in-figure diagram labels, and
   References/Bibliography sections from translation so their original layout,
   math formatting, and citations stay untouched.
4. Verifies Chinese output PDFs actually contain translated Chinese text.
"""

from __future__ import annotations

import os
import re
import statistics
import sys
import threading
from pathlib import Path
from typing import Any

_CJK_RE = re.compile(r"[\u4e00-\u9fff]")
_MODERN_OPENAI_RE = re.compile(r"^(?:gpt-[56]|o[134])", re.IGNORECASE)
_GEMINI_REASONING_RE = re.compile(
    r"^(?:gemini-(?:[34]|2\.5)|gemini-(?:helium|hydrogen|carbon|neon|argon))",
    re.IGNORECASE,
)

_ALG_HEADER_RE = re.compile(
    r"^\s*(?:Algorithm|Procedure|Listing)\s+\d+(?:\.\d+)*\b",
    re.IGNORECASE,
)
_ALG_PROSE_NOISE_RE = re.compile(
    r"\b(?:we|our|this|shows?|illustrates?|depicts?|see|presented|summarized)\b",
    re.IGNORECASE,
)
_ALG_PSEUDOCODE_CUE_RE = re.compile(
    r"(?:^\s*\d+:\s*|\b(?:Require|Ensure|Input|Output|Initialize|return)\b|"
    r"\bfor\b.+\bdo\b|\bwhile\b.+\bdo\b|\bif\b.+\bthen\b|\bend\s+(?:for|while|if)\b|"
    r"←|\+=)",
    re.IGNORECASE,
)
_REF_HEADING_RE = re.compile(
    r"^(?:(?:\d+(?:\.\d+)*\.?\s+)?)?(?:References|Bibliography|Works\s+Cited|Literature\s+Cited)\s*$",
    re.IGNORECASE,
)
_APPENDIX_HEADING_RE = re.compile(
    r"^(?:(?:Appendix|Appendices|Supplementary\s+Material|Supplemental\s+Material|Supporting\s+Information)\b|"
    r"[A-Z](?:\.\d+)?\.?\s+[A-Z][A-Za-z0-9\s\-:,/()]{2,70}$)",
    re.IGNORECASE,
)
_CITATION_YEAR_RE = re.compile(r"(?:\((?:19|20)\d{2}[a-z]?\)|,\s*(?:19|20)\d{2}[a-z]?\.?\s*$)")
_CITATION_AUTHOR_RE = re.compile(r"^[A-Z][A-Za-z'\-]+,\s+[A-Z]\.")


class _AdapterState:
    def __init__(self, model: str) -> None:
        self.lock = threading.Lock()
        self.model = model or ""
        self.use_max_completion_tokens = bool(_MODERN_OPENAI_RE.search(self.model))
        self.drop_temperature = bool(_MODERN_OPENAI_RE.search(self.model))
        self.min_tokens = 8192 if (
            self.use_max_completion_tokens or _GEMINI_REASONING_RE.search(self.model)
        ) else 0
        self.success_count = 0
        self.error_count = 0
        self.last_errors: list[str] = []

    def record_success(self) -> None:
        with self.lock:
            self.success_count += 1

    def record_error(self, msg: str) -> None:
        with self.lock:
            self.error_count += 1
            if len(self.last_errors) < 10:
                self.last_errors.append(msg[:300])


_GLOBAL_STATES: list[_AdapterState] = []
_PROTECTED_CACHE: dict[tuple[int, int, bool, bool], dict[int, list[tuple[float, float, float, float, str]]]] = {}
_PROTECTED_CACHE_LOCK = threading.Lock()


def _sanitize_error(msg: str, api_key: str | None) -> str:
    text = str(msg or "")
    if api_key and len(api_key) >= 6:
        text = text.replace(api_key, "***")
    return text


def _wrap_completions_create(orig_create: Any, state: _AdapterState, api_key: str | None) -> Any:
    import openai

    def adaptive_create(*args: Any, **kwargs: Any) -> Any:
        for attempt in range(4):
            call_kwargs = dict(kwargs)
            with state.lock:
                use_mct = state.use_max_completion_tokens
                drop_temp = state.drop_temperature
                min_tok = state.min_tokens

            if drop_temp and "temperature" in call_kwargs:
                call_kwargs.pop("temperature", None)

            if use_mct:
                raw_max = call_kwargs.pop("max_tokens", None)
                existing_mct = call_kwargs.get("max_completion_tokens")
                target = max(
                    int(raw_max) if raw_max is not None else 0,
                    int(existing_mct) if existing_mct is not None else 0,
                    min_tok or 8192,
                )
                if raw_max is not None or existing_mct is not None or min_tok > 0:
                    call_kwargs["max_completion_tokens"] = target
            elif min_tok > 0:
                if "max_completion_tokens" in call_kwargs and call_kwargs["max_completion_tokens"] is not None:
                    call_kwargs["max_completion_tokens"] = max(
                        int(call_kwargs["max_completion_tokens"]), min_tok
                    )
                elif "max_tokens" in call_kwargs and call_kwargs["max_tokens"] is not None:
                    call_kwargs["max_tokens"] = max(int(call_kwargs["max_tokens"]), min_tok)

            try:
                response = orig_create(*args, **call_kwargs)
                choices = getattr(response, "choices", None) or []
                content = getattr(getattr(choices[0], "message", None), "content", None) if choices else None
                if content is None:
                    if attempt < 3:
                        with state.lock:
                            state.use_max_completion_tokens = True
                            state.min_tokens = max(state.min_tokens, 16384)
                        kwargs = dict(kwargs)
                        kwargs.pop("max_tokens", None)
                        kwargs["max_completion_tokens"] = 16384
                        continue
                    raise RuntimeError("Model returned empty content (content is None)")
                state.record_success()
                return response
            except openai.BadRequestError as exc:
                err_msg = _sanitize_error(str(exc), api_key)
                lower = err_msg.lower()
                updated = False
                if "max_tokens" in lower or "max_completion_tokens" in lower:
                    with state.lock:
                        if not state.use_max_completion_tokens:
                            state.use_max_completion_tokens = True
                            state.min_tokens = max(state.min_tokens, 8192)
                            updated = True
                if "temperature" in lower:
                    with state.lock:
                        if not state.drop_temperature:
                            state.drop_temperature = True
                            updated = True
                if updated and attempt < 3:
                    continue
                state.record_error(f"BadRequestError: {err_msg}")
                raise
            except Exception as exc:
                state.record_error(f"{type(exc).__name__}: {_sanitize_error(str(exc), api_key)}")
                raise

        raise RuntimeError("Exceeded adaptive retry attempts")

    return adaptive_create


def patch_babeldoc_openai() -> None:
    from babeldoc.translator import translator as tr_mod

    orig_init = tr_mod.OpenAITranslator.__init__
    if getattr(orig_init, "_zotero_patched", False):
        return

    def patched_init(self: Any, *args: Any, **kwargs: Any) -> None:
        orig_init(self, *args, **kwargs)
        model_name = getattr(self, "model", "") or ""
        api_key = getattr(getattr(self, "client", None), "api_key", None)
        state = _AdapterState(model_name)
        _GLOBAL_STATES.append(state)
        self.client.chat.completions.create = _wrap_completions_create(
            self.client.chat.completions.create,
            state,
            api_key,
        )

    patched_init._zotero_patched = True  # type: ignore[attr-defined]
    tr_mod.OpenAITranslator.__init__ = patched_init


# ---------------------------------------------------------------------------
# Layout Protection: Algorithms / Pseudocode / Flowcharts & References
# ---------------------------------------------------------------------------

def _extract_page_lines(page: Any) -> tuple[list[dict[str, Any]], float, bool]:
    page_w = float(page.rect.width)
    page_h = float(page.rect.height)
    mid_x = page_w / 2.0
    lines: list[dict[str, Any]] = []
    body_sizes: list[float] = []

    raw = page.get_text("dict")
    for blk in raw.get("blocks", []):
        if blk.get("type") != 0:
            continue
        for line in blk.get("lines", []):
            spans = line.get("spans") or []
            if not spans:
                continue
            txt = "".join(s.get("text", "") for s in spans).strip()
            if not txt:
                continue
            x0, y0, x1, y1 = [float(v) for v in line["bbox"]]
            max_size = max(float(s.get("size", 0.0)) for s in spans)
            is_bold = any(
                (int(s.get("flags", 0)) & 16)
                or any(k in str(s.get("font", "")).lower() for k in ("bold", "medi", "demi", "bx", "black"))
                for s in spans
            )
            lines.append({
                "x0": x0,
                "y0": y0,
                "x1": x1,
                "y1": y1,
                "text": txt,
                "max_size": max_size,
                "is_bold": is_bold,
            })
            if 62.0 <= y0 <= page_h - 55.0 and len(txt) >= 20:
                body_sizes.append(max_size)

    median_size = statistics.median(body_sizes) if body_sizes else 10.0
    left_cnt = sum(1 for ln in lines if 62.0 <= ln["y0"] <= page_h - 55.0 and ln["x1"] <= mid_x + 8.0)
    right_cnt = sum(1 for ln in lines if 62.0 <= ln["y0"] <= page_h - 55.0 and ln["x0"] >= mid_x - 8.0)
    is_two_col = left_cnt >= 3 and right_cnt >= 3
    return lines, median_size, is_two_col


def _sort_lines_reading_order(
    lines: list[dict[str, Any]],
    page_w: float,
    page_h: float,
    is_two_col: bool,
) -> list[dict[str, Any]]:
    body = [ln for ln in lines if 58.0 <= ln["y0"] <= page_h - 50.0]
    if not is_two_col:
        return sorted(body, key=lambda ln: (ln["y0"], ln["x0"]))

    mid_x = page_w / 2.0
    first_col_y = min(
        (ln["y0"] for ln in body if not (ln["x0"] < mid_x - 25.0 and ln["x1"] > mid_x + 25.0)),
        default=page_h,
    )

    def sort_key(ln: dict[str, Any]) -> tuple[int, float, float]:
        is_span = ln["x0"] < mid_x - 25.0 and ln["x1"] > mid_x + 25.0
        if is_span:
            bucket = 0 if ln["y1"] <= first_col_y + 12.0 else 3
            return (bucket, ln["y0"], ln["x0"])
        cx = 0.5 * (ln["x0"] + ln["x1"])
        bucket = 1 if cx < mid_x else 2
        return (bucket, ln["y0"], ln["x0"])

    return sorted(body, key=sort_key)


def _extract_horizontal_rules(page: Any) -> list[tuple[float, float, float, float]]:
    raw_rules: list[tuple[float, float, float, float]] = []
    for d in page.get_drawings():
        r = d.get("rect")
        if r is not None and r.width >= 100.0 and r.height <= 4.0:
            raw_rules.append((float(r.x0), float(r.y0), float(r.x1), float(r.y1)))
        for item in d.get("items", []):
            if item and item[0] == "l" and len(item) >= 3:
                p1, p2 = item[1], item[2]
                if abs(float(p1.y) - float(p2.y)) <= 1.5 and abs(float(p2.x) - float(p1.x)) >= 100.0:
                    x0, x1 = sorted((float(p1.x), float(p2.x)))
                    y0, y1 = sorted((float(p1.y), float(p2.y)))
                    raw_rules.append((x0, y0, x1, y1))

    raw_rules.sort(key=lambda r: (r[1], r[0]))
    deduped: list[tuple[float, float, float, float]] = []
    for r in raw_rules:
        if deduped and abs(deduped[-1][0] - r[0]) <= 2.0 and abs(deduped[-1][1] - r[1]) <= 2.0 and abs(deduped[-1][2] - r[2]) <= 2.0:
            continue
        deduped.append(r)
    return deduped


def _x_overlap(a0: float, a1: float, b0: float, b1: float) -> float:
    return max(0.0, min(a1, b1) - max(a0, b0))


def detect_algorithm_boxes(page: Any) -> list[tuple[float, float, float, float]]:
    page_w = float(page.rect.width)
    page_h = float(page.rect.height)
    mid_x = page_w / 2.0
    lines, _, is_two_col = _extract_page_lines(page)
    rules = _extract_horizontal_rules(page)
    boxes: list[tuple[float, float, float, float]] = []

    for h in lines:
        if not (55.0 <= h["y0"] <= page_h - 50.0):
            continue
        if not _ALG_HEADER_RE.match(h["text"]):
            continue

        hw = max(1.0, h["x1"] - h["x0"])
        adj_above = [
            r for r in rules
            if -2.0 <= h["y0"] - r[3] <= 14.0 and _x_overlap(r[0], r[2], h["x0"], h["x1"]) >= 0.4 * hw
        ]
        adj_below = [
            r for r in rules
            if -2.0 <= r[1] - h["y1"] <= 14.0 and _x_overlap(r[0], r[2], h["x0"], h["x1"]) >= 0.4 * hw
        ]

        if not (h["is_bold"] or adj_above or adj_below):
            if _ALG_PROSE_NOISE_RE.search(h["text"]) or len(h["text"]) > 100:
                continue

        anchor = adj_above[-1] if adj_above else (adj_below[0] if adj_below else None)
        if anchor is not None:
            ref_x0, _, ref_x1, _ = anchor
            top_y = min(adj_above[-1][1], h["y0"]) if adj_above else h["y0"]
            closing = None
            for r in rules:
                if r[1] > h["y1"] + 18.0 and abs(r[0] - ref_x0) <= 18.0 and abs(r[2] - ref_x1) <= 18.0:
                    closing = r
                    break
            if closing is not None:
                boxes.append((
                    max(0.0, ref_x0 - 4.0),
                    max(0.0, top_y - 4.0),
                    min(page_w, ref_x1 + 4.0),
                    min(page_h, closing[3] + 4.0),
                ))
                continue

        # Fallback for unruled pseudocode blocks
        if is_two_col and not (h["x0"] < mid_x - 25.0 and h["x1"] > mid_x + 25.0):
            col_x0, col_x1 = (0.0, mid_x) if 0.5 * (h["x0"] + h["x1"]) < mid_x else (mid_x, page_w)
        else:
            col_x0, col_x1 = (0.0, page_w)

        col_lines = sorted(
            [
                ln for ln in lines
                if ln["y0"] > h["y1"] - 1.0
                and ln["y0"] <= page_h - 50.0
                and ln["x0"] >= col_x0 - 6.0
                and ln["x1"] <= col_x1 + 6.0
            ],
            key=lambda ln: (ln["y0"], ln["x0"]),
        )
        bottom_y = h["y1"]
        cue_hits = 0
        for ln in col_lines:
            gap = ln["y0"] - bottom_y
            if gap > 26.0:
                break
            if _ALG_PSEUDOCODE_CUE_RE.search(ln["text"]):
                cue_hits += 1
                bottom_y = max(bottom_y, ln["y1"])
            elif cue_hits > 0 and (len(ln["text"]) <= 45 or gap <= 6.0):
                bottom_y = max(bottom_y, ln["y1"])
            else:
                break

        if cue_hits >= 2 and bottom_y > h["y1"] + 20.0:
            boxes.append((
                max(0.0, h["x0"] - 4.0),
                max(0.0, h["y0"] - 4.0),
                min(page_w, col_x1 - 4.0),
                min(page_h, bottom_y + 4.0),
            ))

    return boxes


def detect_references_regions(pdf_doc: Any) -> dict[int, list[tuple[float, float, float, float]]]:
    regions: dict[int, list[tuple[float, float, float, float]]] = {}
    in_references = False
    num_pages = len(pdf_doc)

    for page_idx in range(num_pages):
        page = pdf_doc[page_idx]
        page_w = float(page.rect.width)
        page_h = float(page.rect.height)
        mid_x = page_w / 2.0
        lines, median_size, is_two_col = _extract_page_lines(page)
        ordered = _sort_lines_reading_order(lines, page_w, page_h, is_two_col)

        def col_of(ln: dict[str, Any]) -> str:
            if not is_two_col:
                return "single"
            if ln["x0"] < mid_x - 25.0 and ln["x1"] > mid_x + 25.0:
                return "span"
            return "left" if 0.5 * (ln["x0"] + ln["x1"]) < mid_x else "right"

        start_col = None
        start_y = None
        end_col = None
        end_y = None
        was_active_at_top = in_references

        for ln in ordered:
            txt = ln["text"]
            is_heading = ln["is_bold"] or ln["max_size"] >= median_size + 0.5
            if not in_references:
                if (page_idx >= 1 or num_pages == 1) and "..." not in txt and _REF_HEADING_RE.match(txt):
                    if is_heading or len(txt) <= 24:
                        in_references = True
                        start_col = col_of(ln)
                        start_y = max(56.0, ln["y0"] - 4.0)
            else:
                is_strong_heading = ln["is_bold"] or ln["max_size"] >= median_size + 0.8
                looks_like_citation = bool(_CITATION_YEAR_RE.search(txt) or _CITATION_AUTHOR_RE.match(txt))
                if is_strong_heading and not looks_like_citation and _APPENDIX_HEADING_RE.match(txt):
                    end_col = col_of(ln)
                    end_y = max(56.0, ln["y0"] - 4.0)
                    in_references = False
                    break

        page_rects: list[tuple[float, float, float, float]] = []
        top_margin = 56.0
        bot_margin = page_h - 48.0

        if was_active_at_top and end_col is None:
            page_rects.append((0.0, top_margin, page_w, bot_margin))
        elif was_active_at_top and end_col is not None and end_y is not None:
            if not is_two_col or end_col in ("left", "span", "single"):
                if end_y > top_margin + 25.0:
                    page_rects.append((0.0, top_margin, mid_x if is_two_col else page_w, end_y))
            else:
                page_rects.append((0.0, top_margin, mid_x, bot_margin))
                if end_y > top_margin + 25.0:
                    page_rects.append((mid_x, top_margin, page_w, end_y))
        elif start_col is not None and start_y is not None:
            if not is_two_col or start_col == "span":
                y_end = end_y if (end_y is not None and end_y > start_y) else bot_margin
                page_rects.append((0.0, start_y, page_w, y_end))
            elif start_col == "left":
                if end_col == "left" and end_y is not None and end_y > start_y:
                    page_rects.append((0.0, start_y, mid_x, end_y))
                else:
                    page_rects.append((0.0, start_y, mid_x, bot_margin))
                    if end_col == "right" and end_y is not None:
                        if end_y > top_margin + 25.0:
                            page_rects.append((mid_x, top_margin, page_w, end_y))
                    elif end_col is None:
                        page_rects.append((mid_x, top_margin, page_w, bot_margin))
            else:
                y_end = end_y if (end_col == "right" and end_y is not None and end_y > start_y) else bot_margin
                page_rects.append((mid_x, start_y, page_w, y_end))

        if page_rects:
            regions[page_idx] = page_rects

    return regions


def get_protected_regions(
    pdf_doc: Any,
    skip_algorithms: bool = True,
    skip_references: bool = True,
) -> dict[int, list[tuple[float, float, float, float, str]]]:
    key = (id(pdf_doc), len(pdf_doc), bool(skip_algorithms), bool(skip_references))
    with _PROTECTED_CACHE_LOCK:
        cached = _PROTECTED_CACHE.get(key)
    if cached is not None:
        return cached

    result: dict[int, list[tuple[float, float, float, float, str]]] = {}
    if skip_algorithms:
        for page_idx in range(len(pdf_doc)):
            for rect in detect_algorithm_boxes(pdf_doc[page_idx]):
                result.setdefault(page_idx, []).append((*rect, "algorithm"))
    if skip_references:
        ref_map = detect_references_regions(pdf_doc)
        for page_idx, rects in ref_map.items():
            for rect in rects:
                result.setdefault(page_idx, []).append((*rect, "references"))

    with _PROTECTED_CACHE_LOCK:
        _PROTECTED_CACHE[key] = result
    return result


def _box_rect(entry: tuple[Any, Any, str]) -> tuple[float, float, float, float]:
    coords = entry[0]
    return tuple(float(c[1]) for c in coords)  # type: ignore[return-value]


def _intersection_area(a: tuple[float, float, float, float], b: tuple[float, float, float, float]) -> float:
    ix0 = max(a[0], b[0])
    iy0 = max(a[1], b[1])
    ix1 = min(a[2], b[2])
    iy1 = min(a[3], b[3])
    if ix1 <= ix0 or iy1 <= iy0:
        return 0.0
    return (ix1 - ix0) * (iy1 - iy0)


def _should_drop_box(
    box: tuple[float, float, float, float],
    prot: tuple[float, float, float, float],
    threshold: float = 0.30,
) -> bool:
    cx = 0.5 * (box[0] + box[2])
    cy = 0.5 * (box[1] + box[3])
    if prot[0] <= cx <= prot[2] and prot[1] <= cy <= prot[3]:
        return True
    area = max(1e-6, (box[2] - box[0]) * (box[3] - box[1]))
    return (_intersection_area(box, prot) / area) >= threshold


def patch_babeldoc_layout(skip_algorithms: bool = True, skip_references: bool = True) -> None:
    if not skip_algorithms and not skip_references:
        return

    from babeldoc import rust_layout_service as rls

    orig_project_result = rls.project_result
    if getattr(orig_project_result, "_zotero_layout_patched", False):
        return

    def patched_project_result(page: Any, layouts: Any, pdf: Any, index: Any) -> Any:
        idx, mediabox, boxes = orig_project_result(page, layouts, pdf, index)
        prot_map = get_protected_regions(
            pdf,
            skip_algorithms=skip_algorithms,
            skip_references=skip_references,
        )
        prot_entries = prot_map.get(page.page_number, [])
        prot_rects = [p[:4] for p in prot_entries]
        figure_rects = [_box_rect(entry) for entry in boxes if entry[2] == "figure"]

        if prot_rects or (skip_algorithms and figure_rects):
            filtered: list[Any] = []
            for entry in boxes:
                cls_name = entry[2]
                if cls_name not in ("abandon", "figure", "isolate_formula", "table"):
                    rect = _box_rect(entry)
                    if any(_should_drop_box(rect, prot, 0.30) for prot in prot_rects):
                        continue
                    if skip_algorithms and cls_name in ("plain text", "title"):
                        if any(_should_drop_box(rect, fig, 0.50) for fig in figure_rects):
                            continue
                filtered.append(entry)

            for x0, y0, x1, y1, _kind in prot_entries:
                filtered.append((
                    ((64, float(x0)), (64, float(y0)), (64, float(x1)), (64, float(y1))),
                    0.99,
                    "isolate_formula",
                ))
            boxes = filtered

            if mediabox is None and prot_entries:
                size = pdf[page.page_number].mediabox_size
                mediabox = (size.x, size.y)

            alg_cnt = sum(1 for p in prot_entries if p[4] == "algorithm")
            ref_cnt = sum(1 for p in prot_entries if p[4] == "references")
            if alg_cnt or ref_cnt:
                print(
                    f"[wrapper] Protected page {page.page_number + 1}: "
                    f"{alg_cnt} algorithm box(es), {ref_cnt} reference region(s)",
                    flush=True,
                )

        return idx, mediabox, boxes

    patched_project_result._zotero_layout_patched = True  # type: ignore[attr-defined]
    rls.project_result = patched_project_result


# ---------------------------------------------------------------------------
# CLI Parsing, Preflight Check, and Post-Translation Verification
# ---------------------------------------------------------------------------

def _parse_cli_flags(argv: list[str]) -> dict[str, Any]:
    opts: dict[str, Any] = {
        "has_openai": False,
        "has_meta_cmd": False,
        "preflight_only": False,
        "skip_algorithms": os.environ.get("ZOTERO_WRAPPER_SKIP_ALGORITHMS", "1") != "0",
        "skip_references": os.environ.get("ZOTERO_WRAPPER_SKIP_REFERENCES", "1") != "0",
        "model": "",
        "base_url": "",
        "api_key": "",
        "lang_out": "zh",
        "output": "",
        "filtered_argv": [],
    }

    i = 0
    while i < len(argv):
        tok = argv[i]
        if tok == "--wrapper-preflight-only":
            opts["preflight_only"] = True
            i += 1
            continue
        if tok == "--wrapper-no-skip-algorithms":
            opts["skip_algorithms"] = False
            i += 1
            continue
        if tok == "--wrapper-no-skip-references":
            opts["skip_references"] = False
            i += 1
            continue

        opts["filtered_argv"].append(tok)
        if tok in ("-h", "--help", "--version", "--warmup"):
            opts["has_meta_cmd"] = True
        elif tok == "--openai":
            opts["has_openai"] = True
        elif tok == "--openai-model" and i + 1 < len(argv):
            opts["model"] = argv[i + 1]
            opts["filtered_argv"].append(argv[i + 1])
            i += 2
            continue
        elif tok.startswith("--openai-model="):
            opts["model"] = tok.split("=", 1)[1]
        elif tok == "--openai-base-url" and i + 1 < len(argv):
            opts["base_url"] = argv[i + 1]
            opts["filtered_argv"].append(argv[i + 1])
            i += 2
            continue
        elif tok.startswith("--openai-base-url="):
            opts["base_url"] = tok.split("=", 1)[1]
        elif tok in ("--openai-api-key", "-k") and i + 1 < len(argv):
            opts["api_key"] = argv[i + 1]
            opts["filtered_argv"].append(argv[i + 1])
            i += 2
            continue
        elif tok.startswith("--openai-api-key="):
            opts["api_key"] = tok.split("=", 1)[1]
        elif tok in ("--lang-out", "-lo") and i + 1 < len(argv):
            opts["lang_out"] = argv[i + 1]
            opts["filtered_argv"].append(argv[i + 1])
            i += 2
            continue
        elif tok.startswith("--lang-out="):
            opts["lang_out"] = tok.split("=", 1)[1]
        elif tok in ("--output", "-o") and i + 1 < len(argv):
            opts["output"] = argv[i + 1]
            opts["filtered_argv"].append(argv[i + 1])
            i += 2
            continue
        elif tok.startswith("--output="):
            opts["output"] = tok.split("=", 1)[1]
        i += 1

    return opts


def run_preflight_check(opts: dict[str, Any]) -> None:
    if not opts["has_openai"] or opts["has_meta_cmd"]:
        return

    import httpx
    import openai

    model = opts["model"] or "gpt-6-luna"
    base_url = opts["base_url"] or "https://api.openai.com/v1"
    api_key = opts["api_key"]
    lang_out = opts["lang_out"] or "zh"

    state = _AdapterState(model)
    client = openai.OpenAI(
        base_url=base_url,
        api_key=api_key,
        http_client=httpx.Client(timeout=30),
    )
    wrapped_create = _wrap_completions_create(client.chat.completions.create, state, api_key)

    prompt_text = (
        "Translate to Chinese, output translation only: Hello world."
        if lang_out.lower().startswith("zh")
        else f"Translate to {lang_out}, output translation only: Hello world."
    )

    try:
        resp = wrapped_create(
            model=model,
            temperature=0,
            max_tokens=256,
            messages=[
                {"role": "system", "content": "You are a professional translation engine."},
                {"role": "user", "content": prompt_text},
            ],
        )
        text = (resp.choices[0].message.content or "").strip()
        if not text:
            raise RuntimeError("Empty preflight response from model")
        print(f"[wrapper] Preflight OK ({model}): {text[:40]}", flush=True)
    except Exception as exc:
        err_msg = _sanitize_error(str(exc), api_key).replace("\n", " ")
        print(f"PREFLIGHT_ERROR: {type(exc).__name__}: {err_msg}", file=sys.stderr, flush=True)
        sys.exit(2)


def verify_output_pdfs(output_dir: str, lang_out: str) -> None:
    if not output_dir or not lang_out.lower().startswith("zh"):
        return

    out_path = Path(output_dir)
    if not out_path.is_dir():
        return

    pdfs = sorted(out_path.glob("*.pdf"))
    if not pdfs:
        return

    import pymupdf

    has_llm_activity = any((s.success_count > 0 or s.error_count > 0) for s in _GLOBAL_STATES)
    total_ok = sum(s.success_count for s in _GLOBAL_STATES)
    total_err = sum(s.error_count for s in _GLOBAL_STATES)

    bad_pdfs: list[Path] = []
    for pdf_file in pdfs:
        doc = pymupdf.open(str(pdf_file))
        try:
            total_chars = 0
            cjk_chars = 0
            for page in doc:
                txt = page.get_text() or ""
                total_chars += len(txt.strip())
                cjk_chars += len(_CJK_RE.findall(txt))
        finally:
            doc.close()

        print(
            f"[wrapper] Verified {pdf_file.name}: total_chars={total_chars}, cjk_chars={cjk_chars}",
            flush=True,
        )
        # Only fail if paragraphs were actually attempted (or if errors occurred)
        # and zero Chinese characters came out.
        if total_chars >= 100 and cjk_chars == 0 and (not has_llm_activity or total_err > 0 or total_ok > 0):
            if total_ok == 0 and total_err == 0 and _PROTECTED_CACHE:
                # All selected pages were protected (e.g., pure References pages)
                continue
            bad_pdfs.append(pdf_file)

    if bad_pdfs:
        last_err = ""
        for s in reversed(_GLOBAL_STATES):
            if s.last_errors:
                last_err = s.last_errors[-1]
                break
        for bad in bad_pdfs:
            try:
                os.remove(bad)
            except OSError:
                pass
        print(
            f"TRANSLATION_VERIFICATION_FAILED: Output PDF contains 0 Chinese characters "
            f"(success_calls={total_ok}, error_calls={total_err}"
            f"{f', last_error={last_err}' if last_err else ''})",
            file=sys.stderr,
            flush=True,
        )
        sys.exit(3)


def main() -> None:
    opts = _parse_cli_flags(sys.argv[1:])
    run_preflight_check(opts)
    if opts["preflight_only"]:
        return

    patch_babeldoc_openai()
    patch_babeldoc_layout(
        skip_algorithms=opts["skip_algorithms"],
        skip_references=opts["skip_references"],
    )
    sys.argv = [sys.argv[0], *opts["filtered_argv"]]

    from babeldoc.main import cli

    cli()
    verify_output_pdfs(opts["output"], opts["lang_out"])


if __name__ == "__main__":
    main()
