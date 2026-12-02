# HTML → 纯图片 PDF 工具

把任意 HTML 截图为图片，再由内置的 `img-to-pdf`（约 9.8 KB，零依赖）封装成 **纯图片格式 PDF**。JPEG 走 `/DCTDecode`，PNG 走 `/FlateDecode + /SMask`；每页只有一张图，没有文字对象，中文 / CSS / SVG / 图表所见即所得。

## 运行

无需 npm、无需服务端、无需联网（依赖已放在 `vendor/`）：

```bash
cd topdf/html-to-image-pdf
python3 -m http.server 8000
# 浏览器打开 http://localhost:8000/
```

## 界面

- **左侧**：粘贴 HTML 源码；「填入示例」载入演示 HTML；「清空」「渲染」；URL 输入 + 「拉取」；代理设置；导出参数；「下载 HTML」。
- **右侧**：iframe 实时渲染粘贴的 HTML。
- **顶栏**：「导出 PDF」「导出 PNG」「说明与限制」。

## 功能

- **HTML 输入**：手工粘贴、示例 HTML、从指定 URL 拉取（自动注入 `<base>` 保持相对路径）。
- **代理**：拉取 HTML 与页面内图片/字体/CSS 共用同一个代理地址。拼接规则：
  - `代理地址 + 原始 URL`，默认 `https://x.199311.xyz/`，支持 `https://x.199311.xyz/原始url`；
  - 代理地址以 `?url=` 等参数结尾时，使用 `代理 + encodeURIComponent(原始 URL)`，例如 `http://127.0.0.1?url=`；
  - 留空则直连；`data:` / `blob:` / 锚点不代理。
- **参数**：图片格式（JPEG / PNG / 自动混排）、页面尺寸（A4 / Letter / A5）、JPEG 质量、清晰度（像素比）、内容宽度、边距、内边距、背景色。
- **分页**：
  - 填选择器（如 `.page`）：每个匹配节点导出一页，内容与预览一致，匹配不到时自动改用分页；长表格请清空选择器走自动分页按行拆；也可直接传元素 `nodes: [el1, el2]`（或把 `selector` 传成元素 / 元素列表、把 `root` 传成单个元素 / 选择器字符串，取第一个匹配，可用 `document` 指定查找范围），优先于选择器字符串，元素须属于 `root` 文档；
  - 留空或选择器未匹配：不改动 DOM 结构，按内容宽度整页捕获为一张长图，再按元素 / 表格行边界切片成多页；`body >`、`:nth-child`、兄弟选择器、百分比高度、grid/flex、CSS 计数器等样式与预览完全一致，切点不切断表格行。填了选择器且匹配到节点：每节点一页，临时应用宽度/内边距后还原。
- **导出**：
  - PDF：每页一张图，等比缩放居中；
  - PNG：单页直接下载，多页纵向拼接成长图。
- **说明弹窗**：列出工具限制（仅图片 PDF、仅 JPEG/PNG、固定页面尺寸、无文字层等）。

## 原理

```
DOM 节点 --html-to-image.toJpeg/toPng()--> dataURL --atob--> Uint8Array --img-to-pdf.ctx.image()--> PDF
```

- **JPEG**：`/DCTDecode` 原样嵌入，体积小；代码沿袭 tinypdf 0.4.1 的仅-JPEG 裁剪版（MIT）。
- **PNG**：`createImageBitmap` 解 RGBA → deflate → `/FlateDecode`，透明像素补 `/SMask`；无损但照片类体积偏大。
- **自动模式**：奇偶页交替 JPEG/PNG，用于演示混排。

## 限制

- 只生成图片 PDF：不能搜索 / 复制文字，无书签、表单、链接、加密、矢量文字层。需要文字层请用 purepdf / pdf-lib。
- 图片格式只支持 JPEG / PNG；页面尺寸固定 A4 / Letter / A5。
- 超大 DOM 可能很慢或失败：调低清晰度或 JPEG 质量，或显式分页。
- 预览 iframe 不执行脚本；依赖 JS 动态生成的内容需先渲染好再粘贴。
- 代理仅做 URL 拼接，不绕过 HTTPS 证书校验、站点鉴权等非 CORS 限制。
- PNG 解码依赖 `createImageBitmap`（现代浏览器支持，Safari 15+）。

## 验证

headless Chromium 端到端：示例 HTML（2 页）经选择器导出 PDF，生成 2 页 `/DCTDecode`、无文字对象；PNG 导出正常；自动分页（3 页）经估算切页后导出 3 页 PDF；代理 URL 拼接（`https://x.199311.xyz/原始url` 与 `?url=` 编码形式）验证通过。
