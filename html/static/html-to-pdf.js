/*
 * html-to-pdf.js — 原 img-to-pdf 零依赖「纯图片 PDF」嵌入器 + 高层 htmlToPdf 封装。
 *
 * PDF 对象模型与 xref 输出沿袭自 tinypdf 0.4.1（MIT, Copyright 2025 Lulzx）
 * 的仅-JPEG 裁剪版；PNG 编码链路为本示例自写：
 *   JPEG -> /DCTDecode（原样嵌入）
 *   PNG  -> createImageBitmap 解 RGBA -> deflate -> /FlateDecode (+ /SMask)
 *
 * 同一文档可混用 JPEG / PNG，每页一张图。暴露 window.imgToPdf.createDoc()；
 * 高层一行 API：window.htmlToPdf.exportPdf(options) / exportPng(options)。
 * 许可说明见文件末尾与 NOTICE.md。
 */
(function (global) {
  'use strict';

  const encoder = new TextEncoder();
  const latin1 = (s) => { const out = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff; return out; };

  function finite(name, ...values) { if (values.some((v) => !Number.isFinite(v))) throw new TypeError(name + ' values must be finite numbers'); }
  function positive(name, ...values) { finite(name, ...values); if (values.some((v) => v <= 0)) throw new RangeError(name + ' values must be greater than zero'); }
  function num(v) { return Number.isInteger(v) ? String(v) : Number(v).toFixed(2).replace(/\.?0+$/, ''); }

  // ---- JPEG: 读 SOI，跳到 SOF，取像素尺寸与色彩空间。 ----
  function readJpeg(bytes) {
    if (bytes.length < 2 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
      throw new Error('Invalid JPEG: missing SOI marker');
    }
    for (let i = 2; i < bytes.length - 1; ) {
      if (bytes[i] !== 0xff) { i++; continue; }
      const marker = bytes[i + 1];
      if (marker === 0xda) break; // SOS 之后是压缩数据，不会再有 SOF
      const isSof = marker >= 0xc0 && marker <= 0xcf &&
        marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isSof) {
        if (i + 9 >= bytes.length) break;
        const height = (bytes[i + 5] << 8) | bytes[i + 6];
        const width = (bytes[i + 7] << 8) | bytes[i + 8];
        const components = bytes[i + 9];
        if (width && height) {
          const colorSpace = components === 1 ? '/DeviceGray'
            : components === 4 ? '/DeviceCMYK' : '/DeviceRGB';
          return { width, height, colorSpace };
        }
      }
      if (i + 3 >= bytes.length) break;
      i += 2 + ((bytes[i + 2] << 8) | bytes[i + 3]);
    }
    throw new Error('Invalid JPEG: no valid SOF marker found');
  }

  function isPng(bytes) { return bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a; }

  async function decodePng(bytes) { const blob = new Blob([bytes], { type: 'image/png' }); const bitmap = await createImageBitmap(blob); const w = bitmap.width, h = bitmap.height; const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h; const ctx = canvas.getContext('2d', { willReadFrequently: true }); ctx.drawImage(bitmap, 0, 0); const data = ctx.getImageData(0, 0, w, h).data; if (bitmap.close) bitmap.close(); return { width: w, height: h, data: data }; }

  function splitChannels(rgba) { const n = rgba.length / 4, rgb = new Uint8Array(n * 3), alpha = new Uint8Array(n); let hasAlpha = false; for (let i = 0, j = 0, k = 0; i < n; i++, j += 4, k += 3) { rgb[k] = rgba[j]; rgb[k + 1] = rgba[j + 1]; rgb[k + 2] = rgba[j + 2]; const a = rgba[j + 3]; alpha[i] = a; if (a !== 255) hasAlpha = true; } return { rgb, alpha, hasAlpha }; }

  function adler32(bytes) { let a = 1, b = 0; for (let i = 0; i < bytes.length; i++) { a = (a + bytes[i]) % 65521; b = (b + a) % 65521; } return ((b << 16) | a) >>> 0; }

  // 无 CompressionStream 时的兜底：zlib 头 + deflate stored block + adler32。
  function storedDeflate(bytes) { const out = [0x78, 0x01]; let pos = 0; do { const n = Math.min(65535, bytes.length - pos), last = pos + n >= bytes.length ? 1 : 0; out.push(last, n & 0xff, (n >> 8) & 0xff, (~n) & 0xff, ((~n) >> 8) & 0xff); for (let i = 0; i < n; i++) out.push(bytes[pos + i]); pos += n; } while (pos < bytes.length); const sum = adler32(bytes); out.push((sum >>> 24) & 0xff, (sum >>> 16) & 0xff, (sum >>> 8) & 0xff, sum & 0xff); return new Uint8Array(out); }

  async function deflate(bytes) { if (typeof CompressionStream === 'function') { const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate')); return new Uint8Array(await new Response(stream).arrayBuffer()); } return storedDeflate(bytes); }

  class Ref {
    constructor(id) { this.id = id; }
  }

  function serialize(value) {
    if (value == null) return 'null';
    if (typeof value === 'number') return num(value);
    if (typeof value === 'string') return value;
    if (value instanceof Ref) return value.id + ' 0 R';
    if (Array.isArray(value)) return '[' + value.map(serialize).join(' ') + ']';
    if (typeof value === 'object') {
      return '<<\n' + Object.keys(value)
        .filter((k) => value[k] !== undefined)
        .map((k) => '/' + k + ' ' + serialize(value[k]))
        .join('\n') + '\n>>';
    }
    return String(value);
  }

  function createDoc() {
    const objects = [];
    let nextId = 1;
    function add(dict, stream) { const obj = { id: nextId++, dict, stream: stream || null }; objects.push(obj); return obj; }
    const R = (obj) => new Ref(obj.id);
    const pages = [];

    function page(width, height) {
      positive('Page dimensions', width, height);
      const entries = [];
      const ctx = {
        // 自动识别 JPEG / PNG；其它格式抛错。总是返回 Promise。
        async image(bytes, x, y, w, h) {
          finite('Image coordinates', x, y);
          positive('Image dimensions', w, h);
          let pxW, pxH, colorSpace, filter, stream, smaskRef;
          if (isPng(bytes)) {
            const img = await decodePng(bytes);
            const channels = splitChannels(img.data);
            stream = await deflate(channels.rgb);
            pxW = img.width; pxH = img.height;
            colorSpace = '/DeviceRGB'; filter = '/FlateDecode';
            if (channels.hasAlpha) {
              const mask = await deflate(channels.alpha);
              const smask = add({
                Type: '/XObject', Subtype: '/Image', Width: pxW, Height: pxH,
                ColorSpace: '/DeviceGray', BitsPerComponent: 8,
                Filter: '/FlateDecode', Length: mask.length
              }, mask);
              smaskRef = R(smask);
            }
          } else {
            const j = readJpeg(bytes);
            pxW = j.width; pxH = j.height; colorSpace = j.colorSpace;
            filter = '/DCTDecode'; stream = bytes;
          }
          const dict = {
            Type: '/XObject', Subtype: '/Image', Width: pxW, Height: pxH,
            ColorSpace: colorSpace, BitsPerComponent: 8, Filter: filter,
            Length: stream.length
          };
          if (smaskRef) dict.SMask = smaskRef;
          const imgObj = add(dict, stream);
          entries.push({ name: 'Im' + entries.length, ref: R(imgObj), x, y, w, h });
          return imgObj;
        }
      };
      const handle = {
        ctx,
        finish() {
          if (handle._finished) throw new Error('page.finish() called twice');
          handle._finished = true;
          const ops = [];
          for (const im of entries) {
            ops.push('q',
              num(im.w) + ' 0 0 ' + num(im.h) + ' ' + num(im.x) + ' ' + num(im.y) + ' cm',
              '/' + im.name + ' Do', 'Q');
          }
          const content = encoder.encode(ops.join('\n'));
          const contents = add({ Length: content.length }, content);
          const xobjects = {};
          for (const im of entries) xobjects[im.name] = im.ref;
          const pg = add({
            Type: '/Page', Parent: null, MediaBox: [0, 0, width, height],
            Contents: R(contents), Resources: { XObject: xobjects }
          });
          pages.push(pg);
          return pg;
        }
      };
      return handle;
    }

    let built = false;
    function build() {
      if (!pages.length) throw new Error('PDF must have at least one page');
      if (built) throw new Error('build() can only be called once');
      built = true;

      const pagesObj = add({ Type: '/Pages', Kids: pages.map(R), Count: pages.length });
      for (const pg of pages) pg.dict.Parent = R(pagesObj);
      const catalog = add({ Type: '/Catalog', Pages: R(pagesObj) });

      let total = 0;
      const parts = [];
      const emit = (u8) => { parts.push(u8); total += u8.length; };
      emit(encoder.encode('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n'));
      const offsets = [];
      for (const obj of objects) {
        offsets[obj.id] = total;
        emit(encoder.encode(obj.id + ' 0 obj\n' + serialize(obj.dict) + '\n'));
        if (obj.stream) {
          emit(latin1('stream\n'));
          emit(obj.stream);
          emit(latin1('\nendstream\nendobj\n'));
        } else {
          emit(latin1('endobj\n'));
        }
      }
      const startXref = total;
      let xref = 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n';
      for (let id = 1; id <= objects.length; id++) {
        xref += String(offsets[id]).padStart(10, '0') + ' 00000 n \n';
      }
      xref += 'trailer\n' + serialize({ Size: objects.length + 1, Root: R(catalog) }) +
        '\nstartxref\n' + startXref + '\n%%EOF\n';
      emit(latin1(xref));
      const result = new Uint8Array(total);
      let offset = 0;
      for (const part of parts) { result.set(part, offset); offset += part.length; }
      return result;
    }

    return { page, build };
  }

  global.imgToPdf = { createDoc, decodePng, isPng };
})(typeof window !== 'undefined' ? window : globalThis);

/* ============================================================================
 * 以上：原 img-to-pdf.js 的全部内容（PDF 编码器 / window.imgToPdf）
 * ----------------------------------------------------------------------------
 * 以下：后加的模块（PNG 压缩 + htmlToPdf 高层封装）
 * ============================================================================ */

/* ============================================================================
 * 模块一：PNG 压缩（UPNG 同款 PCA 量化 + 原生 deflate，无 pako）
 * ----------------------------------------------------------------------------
 * 浏览器解码 RGBA → PCA 递归量化 → PNG 滤波 → CompressionStream('deflate')
 * ============================================================================ */
(function (global) {
  'use strict';

  var crcTable = null;
  function crc32(bytes) {
    if (!crcTable) {
      crcTable = new Uint32Array(256);
      for (var n = 0; n < 256; n++) {
        var c = n;
        for (var k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        crcTable[n] = c >>> 0;
      }
    }
    var crc = 0xffffffff;
    for (var i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  }

  function pngChunk(type, data) {
    var chunk = new Uint8Array(12 + data.length);
    var view = new DataView(chunk.buffer);
    var t0 = type.charCodeAt(0), t1 = type.charCodeAt(1), t2 = type.charCodeAt(2), t3 = type.charCodeAt(3);
    chunk[4] = t0; chunk[5] = t1; chunk[6] = t2; chunk[7] = t3;
    chunk.set(data, 8);
    var crcInput = new Uint8Array(4 + data.length);
    crcInput[0] = t0; crcInput[1] = t1; crcInput[2] = t2; crcInput[3] = t3;
    crcInput.set(data, 4);
    view.setUint32(0, data.length);
    view.setUint32(8 + data.length, crc32(crcInput));
    return chunk;
  }

  async function deflate(bytes) {
    if (typeof CompressionStream !== 'function') return null;
    try {
      var stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'));
      var task = new Response(stream).arrayBuffer().then(function (buf) { return new Uint8Array(buf); });
      return await Promise.race([
        task,
        new Promise(function (resolve) { setTimeout(function () { resolve(null); }, 8000); })
      ]);
    } catch (error) {
      return null;
    }
  }

  function m4MultVec(m, v) { return [m[0] * v[0] + m[1] * v[1] + m[2] * v[2] + m[3] * v[3], m[4] * v[0] + m[5] * v[1] + m[6] * v[2] + m[7] * v[3], m[8] * v[0] + m[9] * v[1] + m[10] * v[2] + m[11] * v[3], m[12] * v[0] + m[13] * v[1] + m[14] * v[2] + m[15] * v[3]]; }
  function m4Dot(x, y) { return x[0] * y[0] + x[1] * y[1] + x[2] * y[2] + x[3] * y[3]; }
  function m4Sml(a, y) { return [a * y[0], a * y[1], a * y[2], a * y[3]]; }
  function clamp255(v) { return Math.max(0, Math.min(255, Math.round(v))); }

  function alphaMul(rgba) { var out = new Uint8Array(rgba.length); for (var i = 0; i < rgba.length; i += 4) { var a = rgba[i + 3] / 255; out[i] = rgba[i] * a; out[i + 1] = rgba[i + 1] * a; out[i + 2] = rgba[i + 2] * a; out[i + 3] = rgba[i + 3]; } return out; }

  function qStats(nimg, i0, i1) {
    var R = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    var m = [0, 0, 0, 0];
    var N = (i1 - i0) >> 2;
    for (var i = i0; i < i1; i += 4) {
      var r = nimg[i] / 255, g = nimg[i + 1] / 255;
      var b = nimg[i + 2] / 255, a = nimg[i + 3] / 255;
      m[0] += r; m[1] += g; m[2] += b; m[3] += a;
      R[0] += r * r; R[1] += r * g; R[2] += r * b; R[3] += r * a;
      R[5] += g * g; R[6] += g * b; R[7] += g * a;
      R[10] += b * b; R[11] += b * a;
      R[15] += a * a;
    }
    R[4] = R[1]; R[8] = R[2]; R[12] = R[3];
    R[9] = R[6]; R[13] = R[7]; R[14] = R[11];
    return { R: R, m: m, N: N };
  }

  function qEstats(st) {
    var R = st.R, m = st.m, N = st.N;
    var m0 = m[0], m1 = m[1], m2 = m[2], m3 = m[3];
    var iN = N === 0 ? 0 : 1 / N;
    var Rj = [
      R[0] - m0 * m0 * iN, R[1] - m0 * m1 * iN, R[2] - m0 * m2 * iN, R[3] - m0 * m3 * iN,
      R[4] - m1 * m0 * iN, R[5] - m1 * m1 * iN, R[6] - m1 * m2 * iN, R[7] - m1 * m3 * iN,
      R[8] - m2 * m0 * iN, R[9] - m2 * m1 * iN, R[10] - m2 * m2 * iN, R[11] - m2 * m3 * iN,
      R[12] - m3 * m0 * iN, R[13] - m3 * m1 * iN, R[14] - m3 * m2 * iN, R[15] - m3 * m3 * iN
    ];
    var b = [0.5, 0.5, 0.5, 0.5], mi = 0, tmi = 0;
    if (N !== 0) {
      for (var i = 0; i < 10; i++) {
        b = m4MultVec(Rj, b);
        tmi = Math.sqrt(m4Dot(b, b));
        b = m4Sml(1 / tmi, b);
        if (Math.abs(tmi - mi) < 1e-9) break;
        mi = tmi;
      }
    }
    var q = [m0 * iN, m1 * iN, m2 * iN, m3 * iN];
    var eMq255 = m4Dot(m4Sml(255, q), b);
    var ia = q[3] < 0.001 ? 0 : 1 / q[3];
    var packed = (((clamp255(255 * q[3]) << 24) |
      (clamp255(255 * q[2] * ia) << 16) |
      (clamp255(255 * q[1] * ia) << 8) |
      clamp255(255 * q[0] * ia)) >>> 0);
    return { Cov: Rj, q: q, e: b, L: mi, eMq255: eMq255, eMq: m4Dot(b, q), rgba: packed };
  }

  function vecDot(nimg, i, e) { return nimg[i] * e[0] + nimg[i + 1] * e[1] + nimg[i + 2] * e[2] + nimg[i + 3] * e[3]; }
  function planeDst(est, r, g, b, a) { return est.e[0] * r + est.e[1] * g + est.e[2] * b + est.e[3] * a - est.eMq; }

  function splitPixels(nimg, nimg32, i0, i1, e, eMq) {
    i1 -= 4;
    while (i0 < i1) {
      while (i0 < i1 && vecDot(nimg, i0, e) <= eMq) i0 += 4;
      while (i0 < i1 && vecDot(nimg, i1, e) > eMq) i1 -= 4;
      if (i0 >= i1) break;
      var t = nimg32[i0 >> 2];
      nimg32[i0 >> 2] = nimg32[i1 >> 2];
      nimg32[i1 >> 2] = t;
      i0 += 4; i1 -= 4;
    }
    while (i0 > 0 && vecDot(nimg, i0, e) > eMq) i0 -= 4;
    return i0 + 4;
  }

  // UPNG 同款 PCA 递归分割量化（cnum=256，和 UPNG 一样允许有损）。
  function quantize(rgba, width, height, maxColors) {
    var n = width * height;
    if (!n) return { indexed: new Uint8Array(0), palette: new Uint8Array(0), alpha: new Uint8Array(0), hasAlpha: false, colors: 0 };
    var src = alphaMul(rgba);
    var nimg = new Uint8Array(src); // 分割会原地打乱像素，保留 src 供最终逐像素映射
    var nimg32 = new Uint32Array(nimg.buffer);
    var root = { i0: 0, i1: nimg.length, bst: qStats(nimg, 0, nimg.length), est: null, left: null, right: null };
    root.est = qEstats(root.bst);
    var leafs = [root];
    var ps = Math.max(1, maxColors - 1); // 保留 0 号透明索引，和 UPNG 一样
    while (leafs.length < ps) {
      var maxL = 0, mi = 0;
      for (var i = 0; i < leafs.length; i++) {
        if (leafs[i].est.L > maxL) { maxL = leafs[i].est.L; mi = i; }
      }
      if (maxL < 1e-3) break;
      var node = leafs[mi];
      var s0 = splitPixels(nimg, nimg32, node.i0, node.i1, node.est.e, node.est.eMq255);
      var ln = { i0: node.i0, i1: s0, bst: qStats(nimg, node.i0, s0), est: null, left: null, right: null };
      ln.est = qEstats(ln.bst);
      var rn = { i0: s0, i1: node.i1, bst: { R: [], m: [], N: node.bst.N - ln.bst.N }, est: null, left: null, right: null };
      for (var k = 0; k < 16; k++) rn.bst.R[k] = node.bst.R[k] - ln.bst.R[k];
      for (var k = 0; k < 4; k++) rn.bst.m[k] = node.bst.m[k] - ln.bst.m[k];
      rn.est = qEstats(rn.bst);
      node.left = ln; node.right = rn;
      leafs[mi] = ln; leafs.push(rn);
    }
    leafs.sort(function (a, b) { return b.bst.N - a.bst.N; });

    var out32 = new Uint32Array(n);
    for (var i = 0, j = 0; i < n; i++, j += 4) {
      var r = src[j] / 255, g = src[j + 1] / 255;
      var b = src[j + 2] / 255, a = src[j + 3] / 255;
      var nd = root;
      while (nd.left) nd = planeDst(nd.est, r, g, b, a) <= 0 ? nd.left : nd.right;
      out32[i] = nd.est.rgba;
    }

    var paletteList = [0];
    var cmap = { 0: 0 };
    for (var p = 0; p < leafs.length; p++) {
      var c = leafs[p].est.rgba >>> 0;
      if (cmap[c] == null) { cmap[c] = paletteList.length; paletteList.push(c); }
    }
    var indexed = new Uint8Array(n);
    for (var i = 0; i < n; i++) indexed[i] = cmap[out32[i]] || 0;

    var hasAlpha = false;
    for (var j = 3; j < rgba.length; j += 4) {
      if (rgba[j] !== 255) { hasAlpha = true; break; }
    }
    var palette = new Uint8Array(paletteList.length * 3);
    var alpha = new Uint8Array(paletteList.length);
    for (var p = 0; p < paletteList.length; p++) {
      var c = paletteList[p] >>> 0;
      palette[p * 3] = c & 255;
      palette[p * 3 + 1] = (c >>> 8) & 255;
      palette[p * 3 + 2] = (c >>> 16) & 255;
      alpha[p] = (c >>> 24) & 255;
    }
    return { indexed: indexed, palette: palette, alpha: alpha, hasAlpha: hasAlpha, colors: paletteList.length };
  }

  function paeth(a, b, c) { var p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); return pa <= pb && pa <= pc ? a : (pb <= pc ? b : c); }

  function filterRaw(indexed, width, height) {
    var out = new Uint8Array((width + 1) * height);
    var prev = new Uint8Array(width);
    var cur = new Uint8Array(width);
    var cand = [new Uint8Array(width), new Uint8Array(width), new Uint8Array(width),
      new Uint8Array(width), new Uint8Array(width)];
    var pos = 0;
    for (var y = 0; y < height; y++) {
      cur.set(indexed.subarray(y * width, (y + 1) * width));
      var bestType = 0, bestScore = 1e12;
      for (var t = 0; t < 5; t++) {
        var arr = cand[t];
        for (var x = 0; x < width; x++) {
          var left = x ? cur[x - 1] : 0;
          var up = prev[x];
          var upLeft = x ? prev[x - 1] : 0;
          var v;
          if (t === 0) v = cur[x];
          else if (t === 1) v = cur[x] - left;
          else if (t === 2) v = cur[x] - up;
          else if (t === 3) v = cur[x] - ((left + up) >> 1);
          else v = cur[x] - paeth(left, up, upLeft);
          arr[x] = v & 0xff;
        }
        var score = 0;
        for (var x = 0; x < width; x++) {
          var signed = arr[x] > 127 ? 256 - arr[x] : arr[x];
          score += signed;
        }
        if (score < bestScore) { bestScore = score; bestType = t; }
      }
      out[pos++] = bestType;
      out.set(cand[bestType], pos);
      pos += width;
      prev.set(cur);
    }
    return out;
  }

  async function encode(bytes, opts) {
    if (typeof CompressionStream !== 'function') return bytes;
    try {
      if (typeof createImageBitmap !== 'function') return bytes;
      var bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      var width = bitmap.width, height = bitmap.height;
      var canvas = global.document.createElement('canvas');
      canvas.width = width; canvas.height = height;
      var ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(bitmap, 0, 0);
      if (bitmap.close) bitmap.close();
      var rgba = ctx.getImageData(0, 0, width, height).data;
      var q = quantize(rgba, width, height, 256);
      var raw = filterRaw(q.indexed, width, height);
      var packed = await deflate(raw);
      if (!packed) return bytes;

      var ihdr = new Uint8Array(13);
      var dv = new DataView(ihdr.buffer);
      dv.setUint32(0, width); dv.setUint32(4, height);
      ihdr[8] = 8; ihdr[9] = 3; // 8-bit indexed
      var parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])];
      parts.push(pngChunk('IHDR', ihdr));
      parts.push(pngChunk('PLTE', q.palette));
      if (q.hasAlpha) parts.push(pngChunk('tRNS', q.alpha));
      parts.push(pngChunk('IDAT', packed));
      parts.push(pngChunk('IEND', new Uint8Array(0)));
      var total = parts.reduce(function (s, p) { return s + p.length; }, 0);
      var result = new Uint8Array(total);
      var offset = 0;
      parts.forEach(function (p) { result.set(p, offset); offset += p.length; });
      if (result.length >= bytes.length) return bytes;
      if (opts && opts.debug) {
        console.info('[htmlToPdf] UPNG 量化压缩：' + bytes.length + ' -> ' + result.length +
          ' bytes，颜色 ' + q.colors);
      }
      return result;
    } catch (error) {
      if (opts && opts.debug) console.warn('[htmlToPdf] UPNG 量化压缩失败，已使用原 PNG：', error);
      return bytes;
    }
  }

  global.pngCompress = { version: '1.0.0', encode: encode };
})(typeof window !== 'undefined' ? window : globalThis);

/* ============================================================================
 * 模块二：htmlToPdf 高层封装（分页 / 捕获 / 导出 / 下载）
 * ============================================================================ */

(function (global) {
  'use strict';

  var PAGE_SIZES = {
    a4:     { width: 595.28, height: 841.89 },
    letter: { width: 612,    height: 792 },
    a5:     { width: 419.53, height: 595.28 }
  };
  var snapshots = new WeakMap();

  function proxyUrl(original, prefix) {
    if (!prefix) return original;
    if (/[?&]\w*=\s*$/.test(prefix) || /\?url=$/i.test(prefix)) {
      return prefix + encodeURIComponent(original);
    }
    return prefix + original;
  }

  function resourceKey(entry) {
    return entry.type + '|' + (entry.url || entry.proxied || entry.original || '');
  }
  function logResource(opts, entry) {
    var log = (opts && opts._resourceLog) || (opts ? (opts._resourceLog = []) : []);
    if (!log.some(function (e) { return resourceKey(e) === resourceKey(entry); })) log.push(entry);
    if (opts && opts.onResource) opts.onResource(entry);
    if (!opts || !opts.debug) return;
    if (entry.type === 'failed') {
      console.warn('[htmlToPdf] 资源请求失败：' + (entry.url || '') +
        (entry.status ? ' (HTTP ' + entry.status + ')' : '') +
        (entry.error ? ' ' + entry.error : ''));
    } else {
      console.info('[htmlToPdf] 资源经代理：' + entry.original + ' -> ' + entry.proxied);
    }
  }

  function rewriteResourceUrls(html, base, prefix, opts) {
    var skip = function (u) { return /^(?:data:|blob:|#|javascript:|mailto:)/i.test(u); };
    var convert = function (u) {
      if (skip(u)) return u;
      var resolved;
      try { resolved = new URL(u, base).href; } catch (e) { return u; }
      var proxied = proxyUrl(resolved, prefix);
      if (prefix && proxied !== resolved) {
        var entry = { type: 'proxy', original: resolved, proxied: proxied, via: 'rewrite' };
        logResource(opts, entry);
      }
      return proxied;
    };
    return html
      .replace(/(\b(?:src|href|poster)\s*=\s*)(["'])([^"']+)\2/gi,
        function (m, a, q, u) { return a + q + convert(u) + q; })
      .replace(/(url\(\s*["']?)([^)'"\s]+)(["']?\s*\))/gi,
        function (m, a, u, b) { return a + convert(u) + b; });
  }

  function normalizeDoc(root) {
    if (!root) throw new Error('未提供 root 文档或节点');
    if (root.nodeType === 9) return root;
    if (root.ownerDocument) return root.ownerDocument;
    throw new Error('root 必须是 Document 或 DOM 节点');
  }

  function snapshot(root) {
    var d = normalizeDoc(root);
    if (d.body) snapshots.set(d, d.body.innerHTML);
    return d;
  }

  function sizeOf(pageSize) { return typeof pageSize === 'string' ? (PAGE_SIZES[pageSize] || PAGE_SIZES.a4) : (pageSize && pageSize.width && pageSize.height ? pageSize : PAGE_SIZES.a4); }

  function imageOptions(opts) {
    return {
      quality: Number(opts.quality == null ? 0.92 : opts.quality),
      pixelRatio: Number(opts.pixelRatio == null ? 2 : opts.pixelRatio),
      backgroundColor: opts.backgroundColor || '#ffffff',
      cacheBust: opts.cacheBust !== false,
      fetchRequestInit: opts.proxy
        ? { mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer' }
        : {}
    };
  }

  function fitRect(imageWidth, imageHeight, size, margin) {
    var availW = Math.max(1, size.width - margin * 2);
    var availH = Math.max(1, size.height - margin * 2);
    var ratio = Math.min(availW / imageWidth, availH / imageHeight);
    var w = imageWidth * ratio, h = imageHeight * ratio;
    return { x: (size.width - w) / 2, y: (size.height - h) / 2, width: w, height: h };
  }

  function restoreRoot(opts) {
    if (!opts || opts._restoreHtml === undefined) return;
    try {
      var d = normalizeDoc(opts.root);
      if (d.body) {
        d.body.innerHTML = opts._restoreHtml;
        if (opts.paintCanvas) opts.paintCanvas(d, d.body);
      }
    } catch (e) { /* 还原失败时忽略 */ }
    opts._restoreHtml = undefined;
  }

  function collectNodes(root, opts) {
    var d = normalizeDoc(root);
    if (opts._restoreHtml === undefined) opts._restoreHtml = d.body.innerHTML;
    var contentW = Number(opts.contentWidth) || 0;
    var width = contentW || 900;
    var padding = opts.padding == null ? 0 : Number(opts.padding);
    var size = sizeOf(opts.pageSize);
    var pageCssHeight = Math.max(200, width * (size.height / size.width) - padding * 2);
    var body = d.body;
    var picked = null;
    if (opts.nodes != null) {
      var given = opts.nodes.nodeType === 1 ? [opts.nodes]
        : (opts.nodes.length != null ? Array.prototype.slice.call(opts.nodes) : []);
      picked = given.filter(function (n) {
        return n && n.nodeType === 1 && n.ownerDocument === d && !n.closest('.auto-page');
      });
      if (!picked.length) throw new Error('nodes 为空，或元素不属于 root 文档');
    } else if (opts.selector && typeof opts.selector !== 'string') {
      var givenEls = opts.selector.nodeType === 1 ? [opts.selector]
        : (opts.selector.length != null ? Array.prototype.slice.call(opts.selector) : []);
      picked = givenEls.filter(function (n) {
        return n && n.nodeType === 1 && n.ownerDocument === d && !n.closest('.auto-page');
      });
      if (!picked.length) throw new Error('传入的元素为空，或元素不属于 root 文档');
    } else if (opts.selector) {
      var scope = root && root.nodeType === 1 ? root : d;
      picked = Array.prototype.slice.call(scope.querySelectorAll(opts.selector))
        .filter(function (n) { return !n.closest('.auto-page'); });
      if (!picked.length) {
        report(opts, '选择器「' + opts.selector + '」没有匹配到节点，已自动改用分页。');
        picked = null;
      }
    } else if (root && root.nodeType === 1 && !root.closest('.auto-page')) {
      picked = [root];
    }
    if (picked) {
      picked.forEach(function (n) {
        var priority = n.style.getPropertyPriority ? n.style.getPropertyPriority.bind(n.style) : null;
        if (contentW) {
          n.setAttribute('data-htpdf-width', n.style.width || '');
          n.setAttribute('data-htpdf-width-priority', priority ? priority('width') : '');
          n.style.setProperty('width', contentW + 'px', 'important');
        }
        n.setAttribute('data-htpdf-padding', n.style.padding || '');
        n.setAttribute('data-htpdf-padding-priority', priority ? priority('padding') : '');
        n.style.setProperty('padding', padding + 'px', 'important');
      });
      return picked;
    }

    body.innerHTML = snapshots.get(d) || body.innerHTML;
    body.style.margin = '';
    var measure = d.createElement('div');
    measure.style.width = width + 'px';
    while (body.firstChild) measure.appendChild(body.firstChild);
    body.style.margin = '0';
    body.appendChild(measure);
    // 原子元素不能拆：段落、标题、列表项、表格行/单元格、图片等；长表格按行拆。
    var ATOMIC = /^(p|h1|h2|h3|h4|h5|h6|li|dt|dd|pre|blockquote|figure|tr|td|th|img|svg|canvas|video|iframe|hr)$/i;
    var SKIP = /^(script|style|noscript|template|link|meta|head)$/i;
    function contentChildren(node) {
      return Array.prototype.slice.call(node.children).filter(function (n) {
        return !SKIP.test(n.tagName || '');
      });
    }
    // 长表格按 tr 拆页：只保证行不被切断；thead / tfoot / caption 仅在首页，colgroup 各页保留以维持列宽。
    function splitTable(table) {
      function shell(includeHead) {
        var t = table.cloneNode(false);
        t.style.cssText = (t.style.cssText || '') + ';height:auto;max-height:none;min-height:0';
        Array.prototype.slice.call(table.children).forEach(function (c) {
          var tag = (c.tagName || '').toLowerCase();
          if (tag === 'colgroup' || (includeHead && (tag === 'caption' || tag === 'thead' || tag === 'tfoot'))) {
            t.appendChild(c.cloneNode(true));
          }
        });
        return t;
      }
      var rows = Array.prototype.slice.call(table.querySelectorAll('tr')).filter(function (tr) {
        if (tr.closest('table') !== table) return false;
        var pt = tr.parentElement ? (tr.parentElement.tagName || '').toLowerCase() : '';
        return pt !== 'thead' && pt !== 'tfoot';
      });
      if (!rows.length) return [table.outerHTML];
      var pages = [];
      var current = shell(true);
      var tbody = d.createElement('tbody');
      current.appendChild(tbody);
      body.appendChild(current);
      rows.forEach(function (tr) {
        tbody.appendChild(tr.cloneNode(true));
        if (Math.max(current.scrollHeight, current.offsetHeight) > pageCssHeight && tbody.children.length > 1) {
          tbody.removeChild(tbody.lastChild);
          pages.push(current.outerHTML);
          current.remove();
          current = shell(false);
          tbody = d.createElement('tbody');
          current.appendChild(tbody);
          body.appendChild(current);
          tbody.appendChild(tr.cloneNode(true));
        }
      });
      if (tbody.children.length) pages.push(current.outerHTML);
      current.remove();
      return pages;
    }
    // 容器过高时递归拆到子元素，保留容器标签/class/样式，不拆原子元素。
    function splitBlock(node) {
      var h = Math.max(node.scrollHeight, node.offsetHeight);
      var tag = (node.tagName || '').toLowerCase();
      if (tag === 'table' && h > pageCssHeight) return splitTable(node);
      if (h <= pageCssHeight || !node.children.length || ATOMIC.test(node.tagName || '')) {
        return [node.outerHTML];
      }
      var wrapper = node.cloneNode(false);
      wrapper.style.cssText = (wrapper.style.cssText || '') + ';height:auto;max-height:none;min-height:0';
      body.appendChild(wrapper);
      var groups = [];
      contentChildren(node).forEach(function (child) {
        splitBlock(child).forEach(function (html) {
          var holder = d.createElement('div');
          holder.innerHTML = html;
          var part = holder.firstElementChild;
          if (!part) return;
          wrapper.appendChild(part);
          if (Math.max(wrapper.scrollHeight, wrapper.offsetHeight) > pageCssHeight && wrapper.children.length > 1) {
            wrapper.removeChild(part);
            groups.push(wrapper.innerHTML);
            wrapper.innerHTML = '';
            wrapper.appendChild(part);
          }
        });
      });
      if (wrapper.children.length) groups.push(wrapper.innerHTML);
      wrapper.remove();
      return groups;
    }

    var parts = [];
    contentChildren(measure).forEach(function (child) {
      parts = parts.concat(splitBlock(child));
    });

    // 把拆好的块依次装入页面探针：整块放不下才换页。
    var probe = d.createElement('div');
    probe.style.cssText = 'width:' + width + 'px;box-sizing:border-box';
    body.appendChild(probe);
    var pageHtmlList = [];
    parts.forEach(function (html) {
      var holder = d.createElement('div');
      holder.innerHTML = html;
      var part = holder.firstElementChild;
      if (!part) return;
      probe.appendChild(part);
      if (Math.max(probe.scrollHeight, probe.offsetHeight) > pageCssHeight && probe.children.length > 1) {
        probe.removeChild(part);
        pageHtmlList.push(probe.innerHTML);
        probe.innerHTML = '';
        probe.appendChild(part);
      }
    });
    if (probe.children.length) pageHtmlList.push(probe.innerHTML);
    probe.remove();

    var nodes = [];
    pageHtmlList.forEach(function (html) {
      var page = d.createElement('div');
      page.className = 'auto-page';
      page.style.cssText = 'width:' + width + 'px;min-height:' + pageCssHeight + 'px;overflow:hidden';
      page.innerHTML = html;
      body.appendChild(page);
      if (opts.paintCanvas) opts.paintCanvas(d, page);
      nodes.push(page);
    });
    measure.remove();
    return nodes;
  }

  // html-to-image 用父页面的 instanceof 判断 canvas，跨 iframe 会失效；捕获前换成等价 img。
  function prepareCanvases(root, opts) {
    var restore = [];
    var d = normalizeDoc(root);
    var win = d.defaultView || global;
    Array.prototype.slice.call(root.querySelectorAll('canvas')).forEach(function (canvas) {
      try {
        if (opts.paintCanvas) opts.paintCanvas(d, canvas.parentNode || root);
        var img = d.createElement('img');
        var cs = win.getComputedStyle(canvas);
        var bgMatch = /^url\(["']?(data:image\/png;base64,[^"')]+)["']?\)$/.exec(cs.backgroundImage || '');
        img.src = bgMatch ? bgMatch[1] : canvas.toDataURL('image/png');
        img.style.cssText = 'display:block;width:' + (canvas.clientWidth || 804) + 'px;'
          + 'height:' + (canvas.clientHeight || 160) + 'px;'
          + 'border-radius:' + (cs.borderRadius || '0') + ';'
          + 'background:' + (cs.backgroundColor || 'transparent') + ';';
        canvas.parentNode.replaceChild(img, canvas);
        restore.push(function () { if (img.parentNode) img.parentNode.replaceChild(canvas, img); });
      } catch (error) {
        console.warn('Canvas 转图片失败：', error);
      }
    });
    return function () { restore.reverse().forEach(function (fn) { fn(); }); };
  }

  function dataUrlToBytes(dataUrl) {
    var base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
    var binary = atob(base64);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  async function capture(nodes, opts) {
    if (!global.htmlToImage) throw new Error('未加载 html-to-image.js');
    var out = [];
    var originalFetchRef = global.fetch;
    var originalFetch = originalFetchRef ? originalFetchRef.bind(global) : null;
    if (originalFetch) {
      global.fetch = function (input, init) {
        var url = typeof input === 'string' ? input : (input && input.url);
        var strUrl = String(url || '');
        var promise;
        try {
          promise = originalFetch(input, init);
        } catch (error) {
          logResource(opts, { type: 'failed', url: strUrl, error: (error && error.message) || String(error), via: 'fetch' });
          throw error;
        }
        promise.then(function (res) {
          if (opts.proxy && strUrl.indexOf(opts.proxy) === 0) {
            logResource(opts, {
              type: 'proxy', original: strUrl.slice(opts.proxy.length), proxied: strUrl, via: 'fetch'
            });
          }
          if (!res.ok) {
            logResource(opts, { type: 'failed', url: strUrl, status: res.status, via: 'fetch' });
          }
        }).catch(function (error) {
          logResource(opts, { type: 'failed', url: strUrl, error: (error && error.message) || String(error), via: 'fetch' });
        });
        return promise;
      };
    }
    try {
      for (var i = 0; i < nodes.length; i++) {
        if (opts.onStatus) opts.onStatus('正在捕获 ' + (i + 1) + ' / ' + nodes.length + '…');
        await new Promise(function (resolve) { setTimeout(resolve, 0); });
        var restore = prepareCanvases(nodes[i], opts);
        try {
          var usePng = opts.format === 'png' || (opts.format === 'auto' && i % 2 === 1);
          var dataUrl = usePng
            ? await global.htmlToImage.toPng(nodes[i], opts.imageOptions)
            : await global.htmlToImage.toJpeg(nodes[i], opts.imageOptions);
          var bytes = dataUrlToBytes(dataUrl);
          if (usePng && opts.pngCompress && global.pngCompress) {
            bytes = await global.pngCompress.encode(bytes, opts);
          }
          var rect = nodes[i].getBoundingClientRect();
          out.push({
            bytes: bytes,
            node: nodes[i],
            cssW: nodes[i].offsetWidth || rect.width || 900,
            cssH: nodes[i].offsetHeight || rect.height || 1200
          });
        } finally {
          restore();
          var savedWidth = nodes[i].getAttribute && nodes[i].getAttribute('data-htpdf-width');
          if (savedWidth !== null && savedWidth !== undefined) {
            nodes[i].style.setProperty('width', savedWidth,
              nodes[i].getAttribute('data-htpdf-width-priority') || '');
            nodes[i].removeAttribute('data-htpdf-width');
            nodes[i].removeAttribute('data-htpdf-width-priority');
          }
          var savedPadding = nodes[i].getAttribute && nodes[i].getAttribute('data-htpdf-padding');
          if (savedPadding !== null && savedPadding !== undefined) {
            nodes[i].style.setProperty('padding', savedPadding,
              nodes[i].getAttribute('data-htpdf-padding-priority') || '');
            nodes[i].removeAttribute('data-htpdf-padding');
            nodes[i].removeAttribute('data-htpdf-padding-priority');
          }
        }
      }
      return out;
    } finally {
      if (originalFetchRef) global.fetch = originalFetchRef;
    }
  }

  var CUT_TAGS = /^(div|section|article|aside|main|header|footer|nav|p|h1|h2|h3|h4|h5|h6|ul|ol|li|table|tr|tbody|thead|figure|pre|blockquote|form|fieldset|details|dl|dt|dd|canvas|img|svg|video)$/i;

  function computeCuts(rootEl, opts) {
    var size = sizeOf(opts.pageSize);
    var contentW = Number(opts.contentWidth) || 900;
    var padding = Number(opts.padding) || 0;
    var maxH = Math.max(200, contentW * (size.height / size.width) - padding * 2);
    var total = Math.max(rootEl.scrollHeight, rootEl.offsetHeight);
    var rootTop = rootEl.getBoundingClientRect().top;
    var marks = [0, total];
    Array.prototype.slice.call(rootEl.querySelectorAll('*')).forEach(function (el) {
      if (!CUT_TAGS.test(el.tagName || '')) return;
      var r = el.getBoundingClientRect();
      var bottom = Math.round(r.bottom - rootTop);
      if (bottom > 0 && bottom < total) marks.push(bottom);
    });
    marks.sort(function (a, b) { return a - b; });
    var sorted = marks.filter(function (v, i) {
      return i === 0 || v - marks[i - 1] > 24;
    });
    var cuts = [];
    var start = 0;
    while (start < total - 1) {
      var limit = start + maxH;
      var cut = start;
      for (var i = 0; i < sorted.length; i++) {
        if (sorted[i] > limit) break;
        if (sorted[i] > start + 40) cut = sorted[i];
      }
      if (cut <= start) cut = Math.min(total, limit);
      cuts.push({ y: start, h: cut - start });
      start = cut;
    }
    return cuts;
  }

  function isBlankSlice(canvas) {
    var probe = global.document.createElement('canvas');
    probe.width = 64; probe.height = 64;
    var pctx = probe.getContext('2d', { willReadFrequently: true });
    pctx.drawImage(canvas, 0, 0, 64, 64);
    var data;
    try { data = pctx.getImageData(0, 0, 64, 64).data; }
    catch (e) { return false; }
    var r = data[0], g = data[1], b = data[2], painted = 0;
    for (var i = 4; i < data.length; i += 4) {
      if (Math.abs(data[i] - r) > 16 || Math.abs(data[i + 1] - g) > 16 || Math.abs(data[i + 2] - b) > 16) {
        painted++;
        if (painted > 3) return false;
      }
    }
    return true;
  }

  // 预览的 padding 来自 head 里的注入样式，不会被克隆进截图；导出时临时写成 inline !important。
  function withExportPadding(d, opts) {
    var selector = opts.selector && typeof opts.selector === 'string' ? opts.selector : 'body';
    var saved = [];
    try {
      Array.prototype.slice.call(d.querySelectorAll(selector)).forEach(function (n) {
        saved.push([n, n.style.padding || '',
          n.style.getPropertyPriority ? n.style.getPropertyPriority('padding') : '']);
        n.style.setProperty('padding', (Number(opts.padding) || 0) + 'px', 'important');
      });
    } catch (e) { /* 选择器无效时跳过 */ }
    return function () {
      saved.forEach(function (item) { item[0].style.setProperty('padding', item[1], item[2]); });
    };
  }

  // 不改动 DOM 结构：整页捕获一张长图，再按元素边界切片，保留 body > / nth-child / grid 等原始样式。
  async function captureSliced(root, opts) {
    var d = normalizeDoc(root);
    var dBody = d.body;
    if (!dBody) throw new Error('没有可导出的 body');
    if (!global.htmlToImage) throw new Error('未加载 html-to-image.js');
    var restoreCanvas = prepareCanvases(dBody, opts);
    var restorePadding = withExportPadding(d, opts);
    var savedWidth = dBody.style.width || '';
    var savedPriority = dBody.style.getPropertyPriority ? dBody.style.getPropertyPriority('width') : '';
    var savedMax = dBody.style.maxWidth || '';
    var savedMaxPriority = dBody.style.getPropertyPriority ? dBody.style.getPropertyPriority('max-width') : '';
    var savedMargin = dBody.style.margin || '';
    var savedMarginPriority = dBody.style.getPropertyPriority ? dBody.style.getPropertyPriority('margin') : '';
    var contentW = Number(opts.contentWidth) || 900;
    var ratio = Number(opts.imageOptions.pixelRatio) || 1;
    try {
      dBody.style.setProperty('width', contentW + 'px', 'important');
      dBody.style.setProperty('max-width', 'none', 'important');
      dBody.style.setProperty('margin', '0', 'important');
      var cuts = computeCuts(dBody, opts);
      var fullW = Math.max(dBody.scrollWidth, dBody.offsetWidth, contentW);
      var fullH = Math.max(dBody.scrollHeight, dBody.offsetHeight);
      var imgOpts = Object.assign({}, opts.imageOptions, { width: fullW, height: fullH });
      var dataUrl = await global.htmlToImage.toPng(dBody, imgOpts);
      var bytes = dataUrlToBytes(dataUrl);
      var bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      var full = global.document.createElement('canvas');
      full.width = bitmap.width; full.height = bitmap.height;
      var fctx = full.getContext('2d');
      fctx.fillStyle = opts.backgroundColor || '#ffffff';
      fctx.fillRect(0, 0, full.width, full.height);
      fctx.drawImage(bitmap, 0, 0);
      if (bitmap.close) bitmap.close();
      var out = [];
      for (var i = 0; i < cuts.length; i++) {
        var sy = Math.round(cuts[i].y * ratio);
        var sh = Math.min(full.height - sy, Math.round(cuts[i].h * ratio));
        if (sh <= 0) continue;
        var c = global.document.createElement('canvas');
        c.width = full.width; c.height = sh;
        var ctx = c.getContext('2d');
        ctx.fillStyle = opts.backgroundColor || '#ffffff';
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(full, 0, sy, c.width, sh, 0, 0, c.width, sh);
        if (isBlankSlice(c)) continue;
        var usePng = opts.format === 'png' || (opts.format === 'auto' && out.length % 2 === 1);
        var sliceUrl = usePng ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', opts.imageOptions.quality);
        var sliceBytes = dataUrlToBytes(sliceUrl);
        if (usePng && opts.pngCompress && global.pngCompress) {
          try { sliceBytes = await global.pngCompress.encode(sliceBytes, opts); } catch (e) { /* 压缩失败保留原图 */ }
        }
        out.push({ bytes: sliceBytes, cssW: contentW, cssH: cuts[i].h });
      }
      if (!out.length) throw new Error('切片结果为空');
      return out;
    } finally {
      restoreCanvas();
      restorePadding();
      dBody.style.setProperty('width', savedWidth, savedPriority);
      dBody.style.setProperty('max-width', savedMax, savedMaxPriority);
      dBody.style.setProperty('margin', savedMargin, savedMarginPriority);
    }
  }

  function download(blob, name) {
    var url = URL.createObjectURL(blob);
    var a = global.document.createElement('a');
    a.href = url; a.download = name;
    global.document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function normalizeOptions(options) {
    var opts = Object.assign({
      root: global.document,
      format: 'jpeg',
      pageSize: 'a4',
      contentWidth: 900,
      selector: '',
      nodes: null,
      margin: 12,
      padding: 20,
      quality: 0.92,
      pixelRatio: 2,
      backgroundColor: '#ffffff',
      proxy: '',
      filename: '',
      download: true,
      debug: false,
      pngCompress: false,
      paintCanvas: null,
      document: null,
      onStatus: null
    }, options || {});
    if (typeof opts.root === 'string') {
      var scope = opts.document || global.document;
      var found = null;
      try { found = scope.querySelector(opts.root); }
      catch (e) { throw new Error('root 选择器无效：「' + opts.root + '」'); }
      if (!found) throw new Error('root 选择器「' + opts.root + '」没有匹配到元素');
      opts.root = found;
    }
    opts.imageOptions = imageOptions(opts);
    return opts;
  }

  function report(opts, message) { if (opts.onStatus) opts.onStatus(message); }

  async function prepareImages(opts) {
    var d = normalizeDoc(opts.root);
    var useSlice = opts.nodes == null && opts.root && opts.root.nodeType === 9;
    if (useSlice && opts.selector) {
      if (typeof opts.selector !== 'string') useSlice = false;
      else {
        try { useSlice = !d.querySelector(opts.selector); }
        catch (e) { useSlice = false; }
      }
    }
    if (useSlice) {
      try {
        report(opts, '整页捕获并按元素边界切片…');
        return await captureSliced(opts.root, opts);
      } catch (error) {
        console.warn('[htmlToPdf] 切片导出失败，回退 DOM 分页：', error);
      }
    }
    var nodes = collectNodes(opts.root, opts);
    if (!nodes.length) throw new Error('没有可导出的节点');
    return capture(nodes, opts);
  }

  async function exportPdf(options) {
    var opts = normalizeOptions(options);
    if (!global.htmlToImage || !global.imgToPdf) throw new Error('依赖未加载：需要 html-to-image.js 与 html-to-pdf.js');
    try {
    var images = await prepareImages(opts);
    report(opts, '正在生成 PDF…');
    await new Promise(function (resolve) { setTimeout(resolve, 0); });

    var size = sizeOf(opts.pageSize);
    var margin = Number(opts.margin) || 0;
    var pdf = global.imgToPdf.createDoc();
    for (var i = 0; i < images.length; i++) {
      var item = images[i];
      var cssW = item.cssW || item.node.offsetWidth || 900;
      var cssH = item.cssH || item.node.offsetHeight || 1200;
      var place = fitRect(cssW * opts.imageOptions.pixelRatio, cssH * opts.imageOptions.pixelRatio, size, margin);
      var page = pdf.page(size.width, size.height);
      await page.ctx.image(item.bytes, place.x, place.y, place.width, place.height);
      page.finish();
    }
    var blob = new Blob([pdf.build()], { type: 'application/pdf' });
    var filename = opts.filename || ('html-to-pdf-' + Date.now() + '.pdf');
    if (opts.download) download(blob, filename);
    var resources = opts._resourceLog || [];
    global.htmlToPdf.lastResourceLog = resources;
    return { blob: blob, pages: images.length, filename: filename, resources: resources, debug: opts.debug };
    } finally { restoreRoot(opts); }
  }

  // PNG / JPG 不需要分页：整页捕获一张长图即可，DOM 结构不变。
  async function captureWhole(opts) {
    var d = normalizeDoc(opts.root);
    var dBody = d.body;
    if (!dBody) throw new Error('没有可导出的 body');
    var restoreCanvas = prepareCanvases(dBody, opts);
    var restorePadding = withExportPadding(d, opts);
    var savedWidth = dBody.style.width || '';
    var savedPriority = dBody.style.getPropertyPriority ? dBody.style.getPropertyPriority('width') : '';
    var savedMax = dBody.style.maxWidth || '';
    var savedMaxPriority = dBody.style.getPropertyPriority ? dBody.style.getPropertyPriority('max-width') : '';
    var savedMargin = dBody.style.margin || '';
    var savedMarginPriority = dBody.style.getPropertyPriority ? dBody.style.getPropertyPriority('margin') : '';
    var contentW = Number(opts.contentWidth) || 900;
    var usePng = opts.format === 'png';
    try {
      dBody.style.setProperty('width', contentW + 'px', 'important');
      dBody.style.setProperty('max-width', 'none', 'important');
      dBody.style.setProperty('margin', '0', 'important');
      var fullW = Math.max(dBody.scrollWidth, dBody.offsetWidth, contentW);
      var fullH = Math.max(dBody.scrollHeight, dBody.offsetHeight);
      report(opts, '正在生成 ' + (usePng ? 'PNG' : 'JPG') + '（' + fullW + ' × ' + fullH + '）…');
      var imgOpts = Object.assign({}, opts.imageOptions, { width: fullW, height: fullH });
      var dataUrl = usePng
        ? await global.htmlToImage.toPng(dBody, imgOpts)
        : await global.htmlToImage.toJpeg(dBody, imgOpts);
      var bytes = dataUrlToBytes(dataUrl);
      if (usePng && opts.pngCompress && global.pngCompress) {
        try { bytes = await global.pngCompress.encode(bytes, opts); } catch (e) { /* 压缩失败保留原图 */ }
      }
      return bytes;
    } finally {
      restoreCanvas();
      restorePadding();
      dBody.style.setProperty('width', savedWidth, savedPriority);
      dBody.style.setProperty('max-width', savedMax, savedMaxPriority);
      dBody.style.setProperty('margin', savedMargin, savedMarginPriority);
    }
  }

  async function mergeImages(images, opts, isJpeg) {
    var mime = isJpeg ? 'image/jpeg' : 'image/png';
    var canvases = await Promise.all(images.map(async function (it) {
      var bmp = await createImageBitmap(new Blob([it.bytes], { type: mime }));
      var c = global.document.createElement('canvas');
      c.width = bmp.width; c.height = bmp.height;
      var ctx = c.getContext('2d');
      if (isJpeg) {
        ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, c.width, c.height);
      }
      ctx.drawImage(bmp, 0, 0);
      if (bmp.close) bmp.close();
      return c;
    }));
    var totalH = canvases.reduce(function (s, c) { return s + c.height; }, 0);
    var merged = global.document.createElement('canvas');
    merged.width = Math.max.apply(null, canvases.map(function (c) { return c.width; }));
    merged.height = totalH;
    var ctx = merged.getContext('2d');
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, merged.width, merged.height);
    var y = 0;
    canvases.forEach(function (c) { ctx.drawImage(c, 0, y); y += c.height; });
    return new Promise(function (resolve) {
      merged.toBlob(resolve, mime, isJpeg ? opts.imageOptions.quality : undefined);
    });
  }

  async function exportImage(options, kind) {
    var isJpeg = kind === 'jpg';
    var mime = isJpeg ? 'image/jpeg' : 'image/png';
    var ext = isJpeg ? 'jpg' : 'png';
    var opts = normalizeOptions(options);
    opts.format = isJpeg ? 'jpeg' : 'png';
    if (!global.htmlToImage) throw new Error('依赖未加载：需要 html-to-image.js');
    try {
      var d = normalizeDoc(opts.root);
      var useWhole = opts.nodes == null && (!opts.root || opts.root.nodeType === 9);
      if (useWhole && opts.selector) {
        if (typeof opts.selector !== 'string') useWhole = false;
        else {
          try { useWhole = !d.querySelector(opts.selector); }
          catch (e) { useWhole = true; }
        }
      }
      var blob, pages;
      if (useWhole) {
        report(opts, '正在生成 ' + ext.toUpperCase() + '…');
        blob = new Blob([await captureWhole(opts)], { type: mime });
        pages = 1;
      } else {
        var images = await prepareImages(opts);
        report(opts, '正在合并 ' + ext.toUpperCase() + '…');
        blob = await mergeImages(images, opts, isJpeg);
        pages = images.length;
      }
      var filename = opts.filename || ('html-' + Date.now() + '.' + ext);
      if (opts.download) download(blob, filename);
      var resources = opts._resourceLog || [];
      global.htmlToPdf.lastResourceLog = resources;
      return { blob: blob, pages: pages, filename: filename, resources: resources, debug: opts.debug };
    } finally { restoreRoot(opts); }
  }

  function exportPng(options) { return exportImage(options, 'png'); }
  function exportJpg(options) { return exportImage(options, 'jpg'); }

  function estimatePages(options) {
    var opts = normalizeOptions(options);
    try {
      return collectNodes(opts.root, opts).length;
    } finally { restoreRoot(opts); }
  }

  global.htmlToPdf = {
    version: '1.0.0',
    PAGE_SIZES: PAGE_SIZES,
    proxyUrl: proxyUrl,
    rewriteResourceUrls: rewriteResourceUrls,
    snapshot: snapshot,
    estimatePages: estimatePages,
    exportPdf: exportPdf,
    exportPng: exportPng,
    exportJpg: exportJpg
  };
})(typeof window !== 'undefined' ? window : globalThis);
