# arXiv Version Updater for Zotero

适用于 Zotero 7 / 8 / 10 的原生插件：自动检测文献库中 arXiv 论文是否有新版本（`v2`、`v3`…），下载最新版本的 PDF 挂载到同一父条目下（默认保留旧版本 PDF 以免丢失旧版批注），并把条目的发表日期同步为最新版本日期。

## 功能特性

- **多版本共存与批注保护**：默认保留旧版 PDF（如 `PDF (v1)`）并在同一条目下新增带版本号和日期的新版 PDF（如 `PDF (v2 - 2026-12-10)`），旧版 PDF 上的高亮与笔记不会丢失。
- **自动同步最新日期**：更新或同步后自动将条目 `Date` 改为 arXiv 最新版的 `updated` 日期，配合按日期倒序排序即可让新修订论文浮到最前；同时在 `Extra` 中记录 `arXiv-Version: vN (YYYY-MM-DD)`。
- **多种触发方式**：
  - 选中单篇/多篇论文右键：**检查 arXiv 最新版本** / **强制下载 arXiv 最新版 PDF**
  - 左侧分类/文库右键：**检查此分类下的 arXiv 更新**（递归检查所有子分类）
  - 顶部菜单 **工具 → 检查全部 arXiv 论文更新**
  - **后台定时自动检查**（默认开启，每 24 小时检查一次，仅在发现新版本时弹窗提醒，无更新时不打扰）
- **独立设置面板**：在 Zotero `设置 → arXiv Updater` 中可自定义自动检查间隔、是否保留旧版 PDF、是否同步标题摘要、是否自动打 `arXiv-updated` 标签等。

## 安装方法

1. 在 Zotero 中打开 **工具（Tools）→ 插件（Plugins）**。
2. 点击右上角 **齿轮图标 → Install Plugin From File...**。
3. 选择本仓库打包好的 `dist/zotero-arxiv-updater.xpi`。

## 本地开发与测试

```bash
node --check bootstrap.js src/core.js src/plugin.js src/preferences.js
node test/core.test.js
bash build.sh
```
