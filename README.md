# Zotero Plugins Collection

专门存放自研 Zotero 7 / 8 / 10 原生插件的目录。

## 插件清单

| 插件目录 | 插件名称 | 功能说明 | 可直接安装的 `.xpi` |
|---|---|---|---|
| `zotero-arxiv-updater/` | **arXiv Version Updater** | 自动检查 arXiv 论文最新版本（v2/v3…），下载新版 PDF 并保留旧版 PDF（保护批注），同时更新条目发表日期为最新版日期 | `zotero-arxiv-updater/dist/zotero-arxiv-updater.xpi` |
| `zotero-alphaxiv-summary/` | **alphaXiv AI Summary** | 新增 arXiv 论文时自动查询 alphaXiv，如果已有 AI 总结（问题/方法/结果/启发、深度导读与摘要），直接抓回并保存为 Zotero 子笔记 | `zotero-alphaxiv-summary/dist/zotero-alphaxiv-summary.xpi` |

## 安装方式

在 Zotero 中打开 **工具（Tools）→ 插件（Plugins）→ 右上角齿轮图标 → Install Plugin From File...**，选择对应插件目录下的 `dist/*.xpi` 即可启用。
