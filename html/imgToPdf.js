(function (global) {
  'use strict';

  const encoder = new TextEncoder();
  const latin1 = (s) => { const out = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff; return out; };
  const finite = (n, ...v) => { if (v.some((x) => !Number.isFinite(x))) throw new TypeError(n + ' values must be finite numbers'); };
  const positive = (n, ...v) => { finite(n, ...v); if (v.some((x) => x <= 0)) throw new RangeError(n + ' values must be greater than zero'); };
  const num = (v) => Number.isInteger(v) ? String(v) : Number(v).toFixed(2).replace(/\.?0+$/, '');
  const isJpeg = (b) => b.length >= 2 && b[0] === 0xff && b[1] === 0xd8;
  const isPng = (b) => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a;
  const SIZES = { A3: [841.89, 1190.55], A4: [595.28, 841.89], A5: [419.53, 595.28], Letter: [612, 792] };
  const makeCanvas = (w, h) => typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });

  function parseColor(c) {
    if (Array.isArray(c) && c.length >= 3) { const s = c.some((v) => v > 1) ? 255 : 1; return [c[0] / s, c[1] / s, c[2] / s]; }
    if (typeof c === 'string') {
      const m = c.trim().replace(/^#/, '');
      if (m.length === 3) return [parseInt(m[0] + m[0], 16) / 255, parseInt(m[1] + m[1], 16) / 255, parseInt(m[2] + m[2], 16) / 255];
      if (m.length === 6) return [parseInt(m.slice(0, 2), 16) / 255, parseInt(m.slice(2, 4), 16) / 255, parseInt(m.slice(4, 6), 16) / 255];
    }
    throw new TypeError('Invalid color: ' + c);
  }

  function readExifOrient(b, s, e) {
    if (s + 14 > e || b[s] !== 0x45 || b[s + 1] !== 0x78 || b[s + 2] !== 0x69 || b[s + 3] !== 0x66 || b[s + 4] || b[s + 5]) return 1;
    const t = s + 6, le = b[t] === 0x49 && b[t + 1] === 0x49;
    if (!le && (b[t] !== 0x4d || b[t + 1] !== 0x4d)) return 1;
    const u16 = (o) => le ? (b[o] | (b[o + 1] << 8)) : ((b[o] << 8) | b[o + 1]);
    const u32 = (o) => le ? ((b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0) : (((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0);
    const ifd = t + u32(t + 4);
    if (ifd + 2 > e) return 1;
    for (let n = u16(ifd), p = ifd + 2; n-- > 0 && p + 12 <= e; p += 12) if (u16(p) === 0x0112) { const v = u16(p + 8); return v >= 1 && v <= 8 ? v : 1; }
    return 1;
  }

  function readJpeg(b) {
    if (!isJpeg(b)) throw new Error('Invalid JPEG: missing SOI marker');
    let orient = 1, adobe = false;
    for (let i = 2; i < b.length - 1; ) {
      if (b[i] !== 0xff) { i++; continue; }
      while (i < b.length && b[i] === 0xff) i++;
      if (i >= b.length) break;
      const m = b[i++];
      if (m === 0xda || m === 0xd9) break;
      if (m === 0x00 || m === 0x01 || (m >= 0xd0 && m <= 0xd8)) continue;
      if (i + 1 >= b.length) break;
      const len = (b[i] << 8) | b[i + 1];
      if (len < 2 || i + len > b.length) break;
      if (m === 0xe1 && orient === 1) orient = readExifOrient(b, i + 2, i + len);
      else if (m === 0xee && len >= 14 && b[i + 2] === 0x41 && b[i + 3] === 0x64 && b[i + 4] === 0x6f && b[i + 5] === 0x62 && b[i + 6] === 0x65) adobe = true;
      else if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc && len >= 8) {
        const h = (b[i + 3] << 8) | b[i + 4], w = (b[i + 5] << 8) | b[i + 6], c = b[i + 7];
        if (w && h) return { width: w, height: h, colorSpace: c === 1 ? '/DeviceGray' : c === 4 ? '/DeviceCMYK' : '/DeviceRGB', orient, invertCmyk: c === 4 && adobe };
      }
      i += len;
    }
    throw new Error('Invalid JPEG: no valid SOF marker found');
  }

  async function decodeImage(bytes) {
    const bmp = await createImageBitmap(new Blob([bytes])), w = bmp.width, h = bmp.height;
    const ctx = makeCanvas(w, h).getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bmp, 0, 0);
    const data = ctx.getImageData(0, 0, w, h).data;
    if (bmp.close) bmp.close();
    return { width: w, height: h, data };
  }

  async function canvasToBytes(canvas, type, quality) {
    const blob = canvas.convertToBlob ? await canvas.convertToBlob({ type, quality }) : await new Promise((res, rej) => canvas.toBlob((b) => b ? res(b) : rej(new Error('Canvas encode failed')), type, quality));
    return new Uint8Array(await blob.arrayBuffer());
  }

  function splitChannels(rgba) {
    const n = rgba.length >> 2, rgb = new Uint8Array(n * 3), alpha = new Uint8Array(n); let hasAlpha = false;
    for (let i = 0, j = 0, k = 0; i < n; i++, j += 4, k += 3) { rgb[k] = rgba[j]; rgb[k + 1] = rgba[j + 1]; rgb[k + 2] = rgba[j + 2]; const a = rgba[j + 3]; alpha[i] = a; if (a !== 255) hasAlpha = true; }
    return { rgb, alpha, hasAlpha };
  }

  function adler32(b) {
    let a = 1, s = 0;
    for (let i = 0; i < b.length; ) { const end = Math.min(i + 5552, b.length); for (; i < end; i++) { a += b[i]; s += a; } a %= 65521; s %= 65521; }
    return ((s << 16) | a) >>> 0;
  }

  function storedDeflate(b) {
    const out = new Uint8Array(2 + b.length + Math.max(1, Math.ceil(b.length / 65535)) * 5 + 4); let o = 0, pos = 0;
    out[o++] = 0x78; out[o++] = 0x01;
    do {
      const n = Math.min(65535, b.length - pos), last = pos + n >= b.length ? 1 : 0;
      out[o++] = last; out[o++] = n & 0xff; out[o++] = (n >> 8) & 0xff; out[o++] = (~n) & 0xff; out[o++] = ((~n) >> 8) & 0xff;
      out.set(b.subarray(pos, pos + n), o); o += n; pos += n;
    } while (pos < b.length);
    const sum = adler32(b);
    out[o++] = (sum >>> 24) & 0xff; out[o++] = (sum >>> 16) & 0xff; out[o++] = (sum >>> 8) & 0xff; out[o++] = sum & 0xff;
    return out;
  }

  const deflate = async (b) => typeof CompressionStream === 'function' ? new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer()) : storedDeflate(b);
  const orientMatrix = (o, x, y, w, h) => ([0, [w, 0, 0, h, x, y], [-w, 0, 0, h, x + w, y], [-w, 0, 0, -h, x + w, y + h], [w, 0, 0, -h, x, y + h], [0, -h, -w, 0, x + w, y + h], [0, -h, w, 0, x, y + h], [0, h, w, 0, x, y], [0, h, -w, 0, x + w, y]][o] || [w, 0, 0, h, x, y]);
  const normMargin = (m) => Array.isArray(m) ? (m.length === 2 ? [m[0], m[1], m[0], m[1]] : m) : [m, m, m, m];

  async function toBytes(src) {
    if (src instanceof Uint8Array) return src;
    if (src instanceof ArrayBuffer) return new Uint8Array(src);
    if (ArrayBuffer.isView(src)) return new Uint8Array(src.buffer, src.byteOffset, src.byteLength);
    if (typeof Blob === 'function' && src instanceof Blob) return new Uint8Array(await src.arrayBuffer());
    throw new TypeError('Image must be Uint8Array, ArrayBuffer, or Blob/File');
  }

  function detectBg(data, W, sh) {
    const map = new Map(), xs = [0, Math.min(2, W - 1), Math.max(0, W - 3), W - 1], rStep = Math.max(1, sh >> 6);
    let best = null;
    for (let r = 0; r < sh; r += rStep) {
      for (const x of xs) {
        const p = (r * W + x) * 4, k = ((data[p] >> 4) << 8) | ((data[p + 1] >> 4) << 4) | (data[p + 2] >> 4);
        let b = map.get(k); if (!b) { b = [0, 0, 0, 0]; map.set(k, b); }
        b[0]++; b[1] += data[p]; b[2] += data[p + 1]; b[3] += data[p + 2];
        if (!best || b[0] > best[0]) best = b;
      }
    }
    return best ? [best[1] / best[0], best[2] / best[0], best[3] / best[0]] : [255, 255, 255];
  }

  // 在搜索条带内寻找最优切点；smartCut=true 时启用三级策略（常规真空白 -> 扩大窗口避开插图 -> 降级梯度缝隙）。
  function findCutY(bmp, y, targetH, searchRatio, stripCanvas, stripCtx, smartCut) {
    const W = bmp.width, H = bmp.height;
    if (y + targetH >= H) return H;
    const ratio = Math.min(0.5, Math.max(0, searchRatio)), normPx = Math.max(1, Math.floor(targetH * ratio));
    const maxPx = smartCut ? Math.max(normPx, Math.floor(targetH * 0.48)) : normPx;
    const minY = Math.max(y + Math.max(1, targetH >> 2), y + targetH - maxPx), sh = y + targetH - minY;
    if (sh <= 1) return y + targetH;
    stripCanvas.width = W; stripCanvas.height = sh;
    stripCtx.drawImage(bmp, 0, minY, W, sh, 0, 0, W, sh);
    const data = stripCtx.getImageData(0, 0, W, sh).data, step = Math.max(1, W >> 8), normStart = Math.max(0, sh - normPx);

    if (smartCut) {
      const [br, bg, bb] = detectBg(data, W, sh), blank = new Uint8Array(sh);
      for (let r = 0; r < sh; r++) {
        let nonBg = 0;
        for (let x = 0, base = r * W * 4; x < W; x += step) {
          const p = base + x * 4;
          if (Math.abs(data[p] - br) + Math.abs(data[p + 1] - bg) + Math.abs(data[p + 2] - bb) > 36) { if (++nonBg > 1) break; }
        }
        if (nonBg <= 1) blank[r] = 1;
      }
      let bestRow = -1, bestScore = -Infinity;
      for (let r = normStart; r < sh; ) {
        if (!blank[r]) { r++; continue; }
        const s = r; while (r < sh && blank[r]) r++;
        const mid = (s + r - 1) >> 1, score = Math.min(r - s, 24) * 3 - ((sh - 1 - mid) / Math.max(1, sh - normStart)) * 20;
        if (score > bestScore) { bestScore = score; bestRow = mid; }
      }
      if (bestRow !== -1) return minY + bestRow;
      let fallbackThin = -1;
      for (let r = normStart - 1; r >= 0; ) {
        if (!blank[r]) { r--; continue; }
        const e = r; while (r >= 0 && blank[r]) r--;
        const s = r + 1, mid = (s + e) >> 1;
        if (e - s + 1 >= 4) return minY + mid;
        if (fallbackThin === -1) fallbackThin = mid;
      }
      if (fallbackThin !== -1) return minY + fallbackThin;
    }

    const len = sh - normStart, E = new Float32Array(len); let minE = Infinity;
    for (let i = 0; i < len; i++) {
      let sum = 0, cnt = 0;
      for (let x = step, base = (normStart + i) * W * 4; x < W; x += step) { const p = base + x * 4, q = p - step * 4; sum += Math.abs(data[p] - data[q]) + Math.abs(data[p + 1] - data[q + 1]) + Math.abs(data[p + 2] - data[q + 2]); cnt++; }
      const e = cnt ? sum / cnt : 0; E[i] = e; if (e < minE) minE = e;
    }
    const thresh = Math.max(4, minE * 2 + 2); let bestRow = len - 1, bestScore = -Infinity;
    for (let i = 0; i < len; ) {
      if (E[i] > thresh) { i++; continue; }
      const s = i; while (i < len && E[i] <= thresh) i++;
      const mid = (s + i - 1) >> 1, score = Math.min(i - s, 24) * 3 - ((len - 1 - mid) / len) * 20;
      if (score > bestScore) { bestScore = score; bestRow = mid; }
    }
    if (bestScore === -Infinity) {
      let minVal = Infinity;
      for (let i = 0; i < len; i++) { const v = E[i] + ((len - 1 - i) / len) * 8; if (v < minVal) { minVal = v; bestRow = i; } }
    }
    return minY + normStart + bestRow;
  }

  class Ref { constructor(id) { this.id = id; } }
  function serialize(v) {
    if (v == null) return 'null';
    if (typeof v === 'number') return num(v);
    if (typeof v === 'string') return v;
    if (v instanceof Ref) return v.id + ' 0 R';
    if (Array.isArray(v)) return '[' + v.map(serialize).join(' ') + ']';
    if (typeof v === 'object') return '<<\n' + Object.keys(v).filter((k) => v[k] !== undefined).map((k) => '/' + k + ' ' + serialize(v[k])).join('\n') + '\n>>';
    return String(v);
  }

  function createDoc() {
    const objects = [], pages = []; let nextId = 1, built = false;
    const add = (dict, stream) => { const obj = { id: nextId++, dict, stream: stream || null }; objects.push(obj); return obj; };
    const R = (obj) => new Ref(obj.id);

    async function embedRaw(rgba, pxW, pxH) {
      if (built) throw new Error('Document already built');
      const ch = splitChannels(rgba), stream = await deflate(ch.rgb); let smaskRef;
      if (ch.hasAlpha) { const mask = await deflate(ch.alpha); smaskRef = R(add({ Type: '/XObject', Subtype: '/Image', Width: pxW, Height: pxH, ColorSpace: '/DeviceGray', BitsPerComponent: 8, Filter: '/FlateDecode', Length: mask.length }, mask)); }
      const dict = { Type: '/XObject', Subtype: '/Image', Width: pxW, Height: pxH, ColorSpace: '/DeviceRGB', BitsPerComponent: 8, Filter: '/FlateDecode', Length: stream.length };
      if (smaskRef) dict.SMask = smaskRef;
      const obj = add(dict, stream);
      return { ref: R(obj), width: pxW, height: pxH, orient: 1, obj };
    }

    async function embedImage(bytes) {
      if (built) throw new Error('Document already built');
      if (!isJpeg(bytes)) { const img = await decodeImage(bytes); return embedRaw(img.data, img.width, img.height); }
      const j = readJpeg(bytes), dict = { Type: '/XObject', Subtype: '/Image', Width: j.width, Height: j.height, ColorSpace: j.colorSpace, BitsPerComponent: 8, Filter: '/DCTDecode', Length: bytes.length };
      if (j.invertCmyk) dict.Decode = [1, 0, 1, 0, 1, 0, 1, 0];
      const obj = add(dict, bytes), sw = j.orient >= 5;
      return { ref: R(obj), width: sw ? j.height : j.width, height: sw ? j.width : j.height, orient: j.orient, obj };
    }

    function page(width, height) {
      positive('Page dimensions', width, height);
      const entries = [], checkOpen = () => { if (handle._finished) throw new Error('Page already finished'); };
      const ctx = {
        fillRect(x, y, w, h, color) {
          checkOpen(); finite('Rect coordinates', x, y); positive('Rect dimensions', w, h);
          entries.push({ rect: [x, y, w, h], rgb: parseColor(color) });
        },
        drawImage(img, x, y, w, h) {
          checkOpen(); finite('Image coordinates', x, y); positive('Image dimensions', w, h);
          if (!img || !(img.ref instanceof Ref)) throw new TypeError('Invalid embedded image');
          entries.push({ img, x, y, w, h }); return img.obj;
        },
        async image(bytes, x, y, w, h) {
          checkOpen(); finite('Image coordinates', x, y); positive('Image dimensions', w, h);
          const slot = { img: null, x, y, w, h }; entries.push(slot);
          try { const img = await embedImage(bytes); checkOpen(); slot.img = img; return img.obj; }
          catch (err) { const idx = entries.indexOf(slot); if (idx !== -1) entries.splice(idx, 1); throw err; }
        }
      };
      const handle = {
        ctx,
        finish() {
          if (handle._finished) throw new Error('page.finish() called twice');
          if (entries.some((e) => !e.rect && !e.img)) throw new Error('Cannot finish page while image() is pending');
          handle._finished = true;
          const ops = [], xobjects = {}, nameById = new Map();
          for (const e of entries) {
            if (e.rect) { ops.push('q', e.rgb.map((v) => v.toFixed(4).replace(/\.?0+$/, '')).join(' ') + ' rg', e.rect.map(num).join(' ') + ' re f', 'Q'); continue; }
            let name = nameById.get(e.img.ref.id);
            if (!name) { name = 'Im' + nameById.size; nameById.set(e.img.ref.id, name); xobjects[name] = e.img.ref; }
            ops.push('q', orientMatrix(e.img.orient, e.x, e.y, e.w, e.h).map(num).join(' ') + ' cm', '/' + name + ' Do', 'Q');
          }
          const content = encoder.encode(ops.join('\n')), contents = add({ Length: content.length }, content);
          const pg = add({ Type: '/Page', Parent: null, MediaBox: [0, 0, width, height], Contents: R(contents), Resources: { XObject: xobjects } });
          pages.push(pg); return pg;
        }
      };
      return handle;
    }

    function build() {
      if (!pages.length) throw new Error('PDF must have at least one page');
      if (built) throw new Error('build() can only be called once');
      built = true;
      const pagesObj = add({ Type: '/Pages', Kids: pages.map(R), Count: pages.length });
      for (const pg of pages) pg.dict.Parent = R(pagesObj);
      const catalog = add({ Type: '/Catalog', Pages: R(pagesObj) });
      let total = 0; const parts = [], offsets = [], emit = (u8) => { parts.push(u8); total += u8.length; };
      emit(latin1('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n'));
      for (const obj of objects) {
        offsets[obj.id] = total;
        emit(encoder.encode(obj.id + ' 0 obj\n' + serialize(obj.dict) + '\n'));
        if (obj.stream) { emit(latin1('stream\n')); emit(obj.stream); emit(latin1('\nendstream\nendobj\n')); }
        else emit(latin1('endobj\n'));
      }
      const startXref = total;
      let xref = 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n';
      for (let id = 1; id <= objects.length; id++) xref += String(offsets[id]).padStart(10, '0') + ' 00000 n \n';
      emit(latin1(xref + 'trailer\n' + serialize({ Size: objects.length + 1, Root: R(catalog) }) + '\nstartxref\n' + startXref + '\n%%EOF\n'));
      const result = new Uint8Array(total);
      for (let i = 0, off = 0; i < parts.length; i++) { result.set(parts[i], off); off += parts[i].length; }
      return result;
    }

    return { embedImage, embedRaw, page, build };
  }

  async function toPdf(images, opts = {}) {
    const list = Array.isArray(images) ? images : [images];
    if (!list.length) throw new Error('At least one image is required');
    const { pageSize = 'fit', orientation = 'auto', margin = 0, fit = 'contain', scale = 1, processImage } = opts;
    const [mt, mr, mb, ml] = normMargin(margin), doc = createDoc();
    for (let i = 0; i < list.length; i++) {
      let bytes = await toBytes(list[i]);
      if (typeof processImage === 'function') { const res = await processImage({ bytes, index: i }); if (res != null) bytes = await toBytes(res); }
      const img = await doc.embedImage(bytes);
      let pw, ph;
      if (pageSize === 'fit') { pw = img.width * scale + ml + mr; ph = img.height * scale + mt + mb; }
      else {
        const base = Array.isArray(pageSize) ? pageSize : SIZES[pageSize];
        if (!base) throw new Error('Unknown pageSize: ' + pageSize);
        if (Array.isArray(pageSize) && !opts.orientation) { pw = base[0]; ph = base[1]; }
        else { const land = orientation === 'landscape' || (orientation === 'auto' && img.width > img.height); pw = land ? Math.max(base[0], base[1]) : Math.min(base[0], base[1]); ph = land ? Math.min(base[0], base[1]) : Math.max(base[0], base[1]); }
      }
      const aw = pw - ml - mr, ah = ph - mt - mb; let dw = aw, dh = ah;
      if (fit !== 'stretch') { const r = Math.min(aw / img.width, ah / img.height); dw = img.width * r; dh = img.height * r; }
      const p = doc.page(pw, ph); p.ctx.drawImage(img, ml + (aw - dw) / 2, mb + (ah - dh) / 2, dw, dh); p.finish();
    }
    return doc.build();
  }

  // 自动切长图转 PDF：支持 pageSize:'fit'（每页紧贴切片高度无留白），防切文字 + 可选 smartCut + 矢量底色 + 默认 JPEG 0.92 + 异步 processImage。
  async function longToPdf(images, opts = {}) {
    const list = Array.isArray(images) ? images : [images];
    if (!list.length) throw new Error('At least one image is required');
    const { pageSize = 'A4', orientation = 'portrait', margin = 0, bgColor = '#ffffff', searchRatio = 0.15, smartCut = false, quality = 0.92, scale = 1, processImage } = opts;
    const [mt, mr, mb, ml] = normMargin(margin), isFit = pageSize === 'fit';
    let pw, ph, aw, ah;
    if (!isFit) {
      const base = Array.isArray(pageSize) ? pageSize : SIZES[pageSize];
      if (!base) throw new Error('Unknown pageSize: ' + pageSize);
      const customSize = Array.isArray(pageSize) && !opts.orientation, land = customSize ? base[0] > base[1] : orientation === 'landscape';
      pw = customSize ? base[0] : (land ? Math.max(base[0], base[1]) : Math.min(base[0], base[1]));
      ph = customSize ? base[1] : (land ? Math.min(base[0], base[1]) : Math.max(base[0], base[1]));
      aw = pw - ml - mr; ah = ph - mt - mb; positive('Content area', aw, ah);
    } else positive('Scale', scale);
    const bgRgb = bgColor ? parseColor(bgColor) : null, bgCss = bgRgb ? 'rgb(' + bgRgb.map((v) => Math.round(v * 255)).join(',') + ')' : null;
    const doc = createDoc(), sliceCanvas = makeCanvas(1, 1), sliceCtx = sliceCanvas.getContext('2d', { willReadFrequently: true });
    const stripCanvas = makeCanvas(1, 1), stripCtx = stripCanvas.getContext('2d', { willReadFrequently: true });
    const fitRatio = orientation === 'landscape' ? SIZES.A4[0] / SIZES.A4[1] : SIZES.A4[1] / SIZES.A4[0];
    let pageIdx = 0;
    for (const item of list) {
      const bmp = await createImageBitmap(new Blob([await toBytes(item)])), W = bmp.width, H = bmp.height;
      const targetH = Math.max(1, isFit ? Math.min(Math.floor(W * fitRatio), Math.floor(14000 / scale)) : Math.floor(W * (ah / aw)));
      try {
        for (let y = 0; y < H; ) {
          const cutY = findCutY(bmp, y, targetH, searchRatio, stripCanvas, stripCtx, smartCut), sh = Math.max(1, cutY - y);
          sliceCanvas.width = W; sliceCanvas.height = sh;
          if (bgCss && (quality || typeof processImage === 'function')) { sliceCtx.fillStyle = bgCss; sliceCtx.fillRect(0, 0, W, sh); }
          sliceCtx.drawImage(bmp, 0, y, W, sh, 0, 0, W, sh);
          let img;
          if (typeof processImage === 'function') {
            const custom = await processImage({ canvas: sliceCanvas, get imageData() { return sliceCtx.getImageData(0, 0, W, sh); }, width: W, height: sh, index: pageIdx });
            if (custom != null) img = await doc.embedImage(await toBytes(custom));
          }
          if (!img) img = quality ? await doc.embedImage(await canvasToBytes(sliceCanvas, 'image/jpeg', quality)) : await doc.embedRaw(sliceCtx.getImageData(0, 0, W, sh).data, W, sh);
          const curAw = isFit ? W * scale : aw, dh = isFit ? sh * scale : sh * (aw / W);
          const curPw = isFit ? curAw + ml + mr : pw, curPh = isFit ? dh + mt + mb : ph;
          const p = doc.page(curPw, curPh);
          if (bgRgb) p.ctx.fillRect(0, 0, curPw, curPh, bgRgb);
          p.ctx.drawImage(img, ml, curPh - mt - dh, curAw, dh);
          p.finish();
          y = cutY; pageIdx++;
        }
      } finally { if (bmp.close) bmp.close(); }
    }
    return doc.build();
  }

  global.imgToPdf = { version: '1.2.2', toPdf, longToPdf, createDoc, decodeImage, decodePng: decodeImage, isJpeg, isPng, SIZES };
})(typeof window !== 'undefined' ? window : globalThis);
