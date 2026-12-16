# Venue Tagger for Zotero

适用于 Zotero 7 / 8 / 10 的原生插件：自动识别论文最终发表的会议或期刊，帮你快速区分顶会/顶刊论文与纯预印本，并持续追踪早期 arXiv 论文后续中稿动态。

## 核心能力

- **零配置多源联查**：无需 API Key，按优先级依次查询：
  1. 条目本地已有的正式会议/期刊元数据；
  2. **arXiv Atom API**（`journal_ref`、正式录用 `comment` 如 `CVPR 2022` / `Accepted by NeurIPS 2025`，严格过滤 `submitted to` / `under review` 等未录用声明，以及出版社 DOI）；
  3. **OpenAlex API**（出版社 DOI、arXiv DOI 与严格标题匹配）；
  4. **Crossref API**（出版社 DOI 与严格标题查询，排除预印本条目）；
  5. **Semantic Scholar API**（可选备用源）；
  6. 若均未检索到正式出版信息，则按情况标为 `arXiv`（或 `bioRxiv` 等预印本）或 `Unknown`。
- **三种呈现方式联动**：
  - **主列表独立列**：表头新增「会议/期刊」列，支持直接排序和一览；
  - **Zotero 标签**：如 `CVPR 2022`、`NeurIPS 2025`、`SC 2022`、`arXiv`、`Unknown`；
  - **`Extra` 字段**：写入精简的 `Venue: ...` 行，不破坏其他 Extra 内容。
- **中稿自动升级**：默认每 7 天在后台静默复查仍为 `arXiv` / `Unknown` 的论文（已中正式会议/期刊不再重复打扰），一旦检索到中稿正式会议或期刊，自动删除旧 `arXiv`/`Unknown` 标签并更新为新会议/期刊。

## 本地开发与测试

```bash
node --check bootstrap.js src/core.js src/providers.js src/plugin.js src/preferences.js
node test/core.test.js
bash build.sh
```
