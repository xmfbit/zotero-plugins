# Zotero Plugins Collection

专门存放自研 Zotero 7 / 8 / 10 原生插件的仓库，已接入 GitHub Actions 全自动构建、发布与 Zotero 自动更新（`.xpi` 仅通过 GitHub Releases 分发，不再提交进 Git 历史）。

## 插件清单

| 插件目录 | 插件名称 | 功能说明 | 自动更新清单 (`update_url`) |
|---|---|---|---|
| `zotero-arxiv-updater/` | **arXiv Version Updater** | 自动检查 arXiv 论文最新版本（v2/v3…），下载新版 PDF 并保留旧版 PDF（保护批注），同时更新条目发表日期为最新版日期 | `zotero-arxiv-updater/updates.json` |
| `zotero-alphaxiv-summary/` | **alphaXiv AI Summary** | 优先从 alphaXiv 获取结构化 AI 总结（含配图与 KaTeX 公式）；若未收录或为本地非 arXiv PDF，支持配置 Gemini / OpenAI / Claude API Key 静默生成带高清配图与公式的深度导读 | `zotero-alphaxiv-summary/updates.json` |
| `zotero-venue-tagger/` | **Venue Tagger** | 通过 arXiv / OpenAlex / Crossref / Semantic Scholar 自动识别论文发表的会议/期刊，在主列表新增「会议/期刊」列并同步写入标签与 Extra，每隔 7 天静默复查 `arXiv`/`Unknown` 论文并在中稿后自动升级 | `zotero-venue-tagger/updates.json` |
| `zotero-paper-translator/` | **Paper PDF Translator** | 调用本地 BabelDOC 引擎与 Gemini / OpenAI 大模型，在不破坏原 PDF 图表、公式、表格与脚注的前提下生成纯中文或双语对照 PDF 并作为独立子附件挂回 | `zotero-paper-translator/updates.json` |
| `zotero-paper-chat/` | **Paper AI Chat** | 可拖拽调宽且字体随宽度缩放的右侧边栏 AI 论文阅读助手：离线 KaTeX 全格式公式渲染、流式多模态（含当前页图像与划词提问）、页码/条目点击跳转与本机 QMD 全局检索 | `zotero-paper-chat/updates.json` |

## 安装与自动更新

- 前往 [GitHub Releases](https://github.com/xmfbit/zotero-plugins/releases) 下载对应插件的 `.xpi` 安装包。
- 在 Zotero 中打开 **工具（Tools）→ 插件（Plugins）→ 右上角齿轮图标 → Install Plugin From File...** 安装 `.xpi`。
- 各插件均配置了指向本仓库 `updates.json` 的 `update_url`（由 GitHub Actions 在发布 Release 时自动写入 `update_link` 与 `sha256` `update_hash`），可在 Zotero 插件面板开启自动更新或手动检查更新。

## 一键发布新版本流程

改完代码准备发版时，只需 **1 步**：

1. 把对应插件目录下 `manifest.json` 中的 `version` 往上递增一位（例如 `"1.1.0"` → `"1.1.1"`），然后直接 `git push origin main`。

GitHub Actions 检测到 `manifest.json` 变更且对应版本 tag 尚不存在时，会自动：
- 在云端运行校验与单测并打包 `.xpi`
- 自动创建 tag 与 GitHub Release 并上传 `.xpi`
- 计算 `sha256` 校验和并自动更新该插件的 `updates.json` 提交回 `main`（带 `[skip ci]`）

（若需对已发布的版本重新打包上传，可到 GitHub **Actions → Release Zotero Plugin → Run workflow** 手动触发。）
