# alphaXiv AI Summary for Zotero

适用于 Zotero 7 / 8 / 10 的原生插件：向 Zotero 导入新的 arXiv 论文时，自动前往 [alphaXiv](https://www.alphaxiv.org) 查询是否已有 AI 总结；如果存在，直接抓取论文摘要、AI 核心结论（问题 / 方法 / 结果 / 关键启发）、深度导读（Overview）及核心引用，并保存为该论文条目下的富文本子笔记。

## 功能特性

- **入库自动触发**：通过 `Zotero.Notifier` 监听新增条目（带 3.5 秒防抖，等待 Zotero Connector 或 PDF 元数据识别写入 DOI/URL），识别到 arXiv 论文后静默在后台获取 alphaXiv AI 总结；若该论文在 alphaXiv 上尚无 AI 总结则安静跳过，仅在成功导入时弹窗通知。
- **中英文智能选择**：默认优先获取 alphaXiv 中文总结（`overview/zh`），若暂无中文版则自动回退到英文版（`overview/en` 或 `overview/<id>.md`）。
- **幂等不重复**：自动通过 `data-alphaxiv-id` 标记识别已生成的 alphaXiv 笔记；手动点击 **重新获取 / 更新** 时会原地覆盖更新原笔记，不会产生重复笔记。
- **可选填充空白摘要**：若条目本身的 `Abstract` 字段为空，自动填入 alphaXiv 提供的摘要。
- **多种手动触发方式**：
  - 选中单篇/多篇论文右键：**获取 alphaXiv AI 总结** / **重新获取 / 更新 alphaXiv AI 总结**
  - 左侧分类或文库右键：**批量获取此分类下的 alphaXiv AI 总结**（递归遍历子分类）
  - 顶部菜单 **工具 → 批量获取全库缺失的 alphaXiv AI 总结**
- **独立设置面板**：在 `Zotero 设置 → alphaXiv Summary` 中可配置自动获取开关、语言偏好、是否包含完整导读/引用、是否自动填充摘要、是否添加 `alphaXiv` 标签等。

## 安装方法

1. 在 Zotero 中打开 **工具（Tools）→ 插件（Plugins）**。
2. 点击右上角 **齿轮图标 → Install Plugin From File...**。
3. 选择 `dist/zotero-alphaxiv-summary.xpi`。

## 本地开发与测试

```bash
node --check bootstrap.js src/core.js src/plugin.js src/preferences.js
node test/core.test.js
bash build.sh
```
