# Paper PDF Translator

Zotero 7 / 8 / 10 原生论文 PDF 全文翻译插件：基于本地 **BabelDOC** 引擎与 **Gemini / OpenAI** 大模型接口，在不破坏原 PDF 图表、数学公式、表格、脚注与目录书签的前提下生成纯中文（或中英双语对照）PDF，并作为独立子附件挂回原条目（原英文 PDF 与 Zotero 批注完全保留）。

## 核心特性

- **原位版式保留**：基于本地布局检测模型（DocLayout-YOLO）+ PDF 绘制流原位替换，保留矢量图、公式、表格结构、脚注与书签。
- **默认纯中文输出**：右键菜单一键生成纯中文 PDF（`[ZH].pdf`），也支持中英双语对照 PDF（`[ZH-EN].pdf`）。
- **无破坏挂回**：翻译产物作为新子附件导入条目，不覆盖原英文 PDF。
- **复用已有 Key**：支持在设置中配置 Gemini / OpenAI API Key；若留空，自动复用 `alphaXiv AI Summary` 插件中已保存的同厂商 Key。

## 前置依赖安装

```bash
uv tool install --python 3.12 BabelDOC
babeldoc --warmup
```

## 构建

```bash
node test/core.test.js
bash build.sh
```
