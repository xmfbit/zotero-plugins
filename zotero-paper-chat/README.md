# Paper AI Chat (`zotero-paper-chat`)

面向学术阅读体验的 Zotero 7 / 8 / 10 原生右侧边栏论文对话插件：

- **完整离线 KaTeX 公式渲染**：原生支持 `$$...$$`、`\[...\]`、`$...$`、`\(...\)` 以及 `\begin{align}...\end{align}` 等环境；兼容大模型直接输出的 LaTeX 语法，杜绝 `\[` / `\(` 被转义成纯文本的问题；公式支持一键复制 TeX 源码，宽公式支持横向滚动。
- **可拖拽调宽 + 字体随宽度放缩**：右侧边栏支持任意拖拽调宽并记忆宽度，开启「随宽度缩放」后正文字号、标题、代码块与 KaTeX 公式随面板宽度平滑联动。
- **多模态读论文**：流式对话（Gemini / OpenAI 兼容接口 / Claude），支持附带当前 PDF 页面高清渲染图（直观识别双栏排版、图表与复杂公式）以及阅读器划词「Ask AI」。
- **页码跳转 & 存为 Zotero 笔记**：回答中的 `[p. N]` / `第 N 页` 可直接点击跳转到对应 PDF 页；支持一键保存整段或整轮对话为带公式的 Zotero 子笔记。
- **QMD 全局论文检索（可选）**：复用本机 `qmd`，支持将 Zotero 条目元数据、笔记与 `.zotero-ft-cache` 全文增量同步为 Markdown collection，勾选「搜全库」即可跨论文检索并点击 `[item:<KEY>]` 直达条目。

## 构建

```bash
cd zotero-paper-chat
bash build.sh
# 生成 dist/zotero-paper-chat.xpi
```
