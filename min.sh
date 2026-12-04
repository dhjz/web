#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

SRC="${1:-html/imgToPdf.js}"
OUT="${2:-${SRC%.js}.min.js}"

if [[ ! -f "$SRC" ]]; then
  echo "错误：找不到输入文件 $SRC" >&2
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  echo "错误：需要 Node.js，但未找到 node 命令" >&2
  exit 1
fi

echo "压缩中：$SRC -> $OUT"
# Vue 3 只要求 ES2015+ 浏览器（不含 IE11），target 设为 es2015 即可覆盖全部目标浏览器  -target=es2018 --legal-comments=inline
npx --yes esbuild "$SRC" --minify --outfile="$OUT" --target=es2015 --legal-comments=none

echo "完成："
ls -lh "$SRC" "$OUT"
