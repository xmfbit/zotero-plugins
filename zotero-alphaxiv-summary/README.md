# alphaXiv AI Summary for Zotero

适用于 Zotero 7 / 8 / 10 的原生插件：向 Zotero 导入新的论文时，优先前往 [alphaXiv](https://www.alphaxiv.org) 查询是否已有 AI 总结；如果尚未收录或属于非 arXiv 本地 PDF，在用户配置好大模型 API Key 后，自动或手动调用大模型生成同规格结构化论文导读（含问题/方法/结果/要点、深度 Overview、KaTeX 数学公式、Markdown 表格与关键配图），并保存为论文条目的富文本子笔记。

## 功能特性

- **双通路导读管线**：
  1. **alphaXiv 优先**：优先获取 `overview/zh` 或 `overview/en`（含配图自动下载内嵌与 KaTeX 公式转换）。
  2. **大模型静默回退（LLM Fallback）**：当新入库论文暂无 alphaXiv 总结（如 404）或条目仅附带本地 PDF（非 arXiv）时，若用户已在设置中填写对应 API Key，自动直传 PDF 给大模型生成结构化导读。
- **多模型支持（均由用户在 Zotero 设置中填写 API Key）**：
  - **Gemini**（默认推荐，`gemini-4-neon`）
  - **OpenAI**（`gpt-6.2-astra`）
  - **Claude**（Anthropic Messages API）
- **双层级配图提取（LLM 导读专用）**：
  - **Tier 1（arXiv HTML5 高清原图）**：自动解析 `https://arxiv.org/html/<id>` 中的 `<figure>` 原图与图注，让模型按引用标识选用后直接下载内嵌进 Zotero 笔记。
  - **Tier 2（PDF 页面高清裁剪）**：对于无 HTML5 原图（如 TiKZ 矢量图或非 arXiv PDF）的图表，模型输出 1-based 页码与归一化边界框，插件调用 Zotero 内置 `pdf.mjs` 在 2× 缩放的离屏 `<canvas>` 上渲染裁剪并内嵌为 PNG 附件。
- **安全与费用控制**：
  - API Key 仅存储在本地 Zotero 首选项中，不读取 shell 环境变量或外部配置文件。
  - 分类右键 / 工具菜单批量补全仅查询 alphaXiv，不自动触发大模型请求；单篇右键提供 **直接调用大模型生成 AI 导读（PDF）** 入口。

## 安装方法

1. 在 Zotero 中打开 **工具（Tools）→ 插件（Plugins）**。
2. 点击右上角 **齿轮图标 → Install Plugin From File...**。
3. 选择 `dist/zotero-alphaxiv-summary.xpi`。
4. 打开 **Zotero 设置 → alphaXiv Summary** 配置默认模型与对应 API Key（如 Gemini / OpenAI / Claude）。

## 本地开发与测试

```bash
node --check bootstrap.js src/core.js src/llm.js src/pdfFigures.js src/plugin.js src/preferences.js
node test/core.test.js
bash build.sh
```
