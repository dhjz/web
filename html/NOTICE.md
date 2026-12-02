# 第三方依赖说明

`vendor/` 下的文件是固定版本的第三方库或由其裁剪而来的模块，仅为方便本地工具离线运行而内置，版权归各自作者所有，遵循各自许可证。

| 文件 | 来源 | 版本 | 许可证 |
|---|---|---|---|
| `vendor/html-to-image.js` | https://unpkg.com/html-to-image@1.11.13/dist/html-to-image.js | 1.11.13 | MIT |
| `vendor/img-to-pdf.js` | 裁剪自 https://github.com/lulzx/tinypdf，并合入本示例的 PNG 编码链路 | tinypdf 0.4.1 | MIT（保留原版权声明） |

`vendor/img-to-pdf.js` 的 PDF 对象模型、`/DCTDecode` JPEG 嵌入与 xref 输出沿袭自 tinypdf 0.4.1 的仅-JPEG 裁剪版；PNG 解码、`/FlateDecode` + `/SMask` 编码为本示例自写。原 MIT 许可与 Copyright (c) 2025 Lulzx 保留在文件头与仓库历史中。
