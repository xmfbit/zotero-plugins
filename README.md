# Zotero Plugins Collection

专门存放自研 Zotero 7 / 8 / 10 原生插件的目录，已接入 GitHub Actions CI 与 Release 自动发布流水线（支持 Zotero 内置检查更新 / 自动更新）。

## 插件清单

| 插件目录 | 插件名称 | 功能说明 | 自动更新清单 (`update_url`) |
|---|---|---|---|
| `zotero-arxiv-updater/` | **arXiv Version Updater** | 自动检查 arXiv 论文最新版本（v2/v3…），下载新版 PDF 并保留旧版 PDF（保护批注），同时更新条目发表日期为最新版日期 | `zotero-arxiv-updater/updates.json` |
| `zotero-alphaxiv-summary/` | **alphaXiv AI Summary** | 优先从 alphaXiv 获取结构化 AI 总结（含配图与 KaTeX 公式）；若未收录或为本地非 arXiv PDF，支持配置 Gemini / OpenAI / Claude API Key 静默生成带高清配图与公式的深度导读 | `zotero-alphaxiv-summary/updates.json` |

## 安装与自动更新

- 推荐从 [GitHub Releases](https://github.com/xmfbit/zotero-plugins/releases) 下载对应插件的 `.xpi` 文件（或使用各目录下的 `dist/*.xpi`）。
- 在 Zotero 中打开 **工具（Tools）→ 插件（Plugins）→ 右上角齿轮图标 → Install Plugin From File...** 安装 `.xpi`。
- 两个插件均配置了指向本仓库 `updates.json` 的 `update_url`（由 GitHub Actions 在发布 Release 时自动写入 `update_link` 和 `sha256` `update_hash`），可在 Zotero 插件面板中开启自动更新或手动检查更新。

## 发布新版本流程（GitHub Actions）

1. 修改对应插件目录下的 `manifest.json` 中的 `version`（例如改为 `"1.1.1"`），提交并推送到 `main`。
2. 推送对应格式的 tag（或到 GitHub **Actions → Release Zotero Plugin** 手动触发）：
   - `zotero-alphaxiv-summary`: `git tag alphaxiv-v1.1.1 && git push origin alphaxiv-v1.1.1`
   - `zotero-arxiv-updater`: `git tag arxiv-updater-v1.0.3 && git push origin arxiv-updater-v1.0.3`
3. GitHub Actions 会自动运行单测与打包、创建 GitHub Release 并上传 `.xpi`，随后计算 `sha256` 校验和并自动更新对应插件的 `updates.json` 提交回 `main`。
