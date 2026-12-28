(function (global) {
  'use strict';

  var LIBRARIES = {
    fonteditor: 'fonteditor-core@2.6.3/lib/main.js',
    subsetFont: 'subset-font@2.9.0/index.js',
    harfbuzzWasm: 'harfbuzz-subset.wasm'
  };

  var state = {
    initPromise: null,
    fontEditor: null,
    pako: null,
    subsetFont: null,
    woff2Codec: null,
    fontforge: null
  };

  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var script = document.createElement('script');
      script.src = src;
      script.async = true;
      script.onload = resolve;
      script.onerror = function () { reject(new Error('无法加载脚本: ' + src)); };
      document.head.appendChild(script);
    });
  }

  function normalizeModule(mod) {
    if (mod && mod.default && (mod.default.Font || mod.default.createFont)) return mod.default;
    if (mod && (mod.Font || mod.createFont)) return mod;
    if (mod && mod.FontEditorCoreModule && mod.FontEditorCoreModule.default) return mod.FontEditorCoreModule.default;
    return mod;
  }

  function getFontEditor() {
    var mod = global.FontEditorCoreModule || global.fonteditorCore || global.fontEditor || global.FontEditor;
    return normalizeModule(mod);
  }

  function harfbuzzUrl() {
    return LIBRARIES.harfbuzzWasm;
  }

  function ensureFontEditor() {
    if (state.fontEditor) return Promise.resolve(state.fontEditor);
    state.fontEditor = getFontEditor();
    if (!state.fontEditor || !state.fontEditor.createFont) return Promise.reject(new Error('字体处理库加载失败'));
    return Promise.resolve(state.fontEditor);
  }

  function ensurePako() {
    if (state.pako) return Promise.resolve(state.pako);
    if (!global.pako) return Promise.reject(new Error('pako 加载失败'));
    state.pako = global.pako;
    return Promise.resolve(state.pako);
  }

  function ensureSubsetFont() {
    if (state.subsetFont) return Promise.resolve(state.subsetFont);
    return loadScript('subset-font.bundle.js').then(function () {
      state.subsetFont = global.subsetFont;
      if (!state.subsetFont) throw new Error('subset-font 加载失败');
      return state.subsetFont;
    });
  }

  function ensureWoff2Codec() {
    if (state.woff2Codec) return Promise.resolve(state.woff2Codec);
    if (!global.Woff2Codec || !global.Woff2Codec.encode) return Promise.reject(new Error('woff2-codec 加载失败'));
    state.woff2Codec = global.Woff2Codec;
    return Promise.resolve(state.woff2Codec);
  }

  function ensureFontForge() {
    if (state.fontforge) return Promise.resolve(state.fontforge);
    state.fontforge = import('./fontforge-bridge.js').then(function (module) {
      if (!module || typeof module.convert !== 'function') throw new Error('FontForge WASM 加载失败');
      return module;
    }).catch(function (err) {
      state.fontforge = null;
      throw err;
    });
    return state.fontforge;
  }

  function encodeWoff2Fast(bytes, quality) {
    return ensureWoff2Codec().then(function (codec) {
      return codec.encode(toBytes(bytes), { quality: quality });
    });
  }

  function normalizeSfnt(bytes) {
    var src = toBytes(bytes);
    return ensureWoff2Codec().then(function (codec) {
      if (typeof codec.normalize !== 'function') return src.slice();
      var result = codec.normalize(src);
      return result && result.bytes ? toBytes(result.bytes) : src.slice();
    }).catch(function (err) {
      var fixed = repairSfnt(src);
      if (!fixed.changed) throw err;
      return fixed.bytes;
    });
  }

  function pad4(n) {
    return (n + 3) & ~3;
  }

  function ulongSum(bytes) {
    var sum = 0;
    var i = 0;
    for (; i + 4 <= bytes.length; i += 4) {
      sum = (sum + ((bytes[i] << 24) | (bytes[i + 1] << 16) | (bytes[i + 2] << 8) | bytes[i + 3])) >>> 0;
    }
    if (i < bytes.length) {
      sum = (sum + (((bytes[i] || 0) << 24) | ((bytes[i + 1] || 0) << 16) | ((bytes[i + 2] || 0) << 8))) >>> 0;
    }
    return sum >>> 0;
  }

  // Mirrors Google WOFF2's ReadGlyph checks; a single invalid glyph makes
  // the whole font fail WOFF2 normalization (status 2).
  function isValidGlyph(glyphBytes, start, length) {
    var end = start + length;
    if (length === 0) return true;
    if (length < 10) return false;
    var dv = new DataView(glyphBytes.buffer, glyphBytes.byteOffset, glyphBytes.byteLength);
    var numContours = dv.getInt16(start);
    if (numContours === 0) return true;
    var p = start + 10;
    if (numContours === -1) {
      var flags = 0x20;
      var components = 0;
      while (flags & 0x20) {
        if (components++ > 256 || p + 2 > end) return false;
        flags = dv.getUint16(p);
        p += 2;
        var argSize = 2 + (flags & 1 ? 4 : 2);
        if (flags & 8) argSize += 2;
        else if (flags & 64) argSize += 4;
        else if (flags & 128) argSize += 8;
        p += argSize;
        if (p > end) return false;
      }
      if (flags & 0x100) {
        if (p + 2 > end) return false;
        p += 2 + dv.getUint16(p);
        if (p > end) return false;
      }
      return true;
    }
    if (numContours < -1 || p + numContours * 2 + 2 > end) return false;
    var endPts = [];
    var last = -1;
    for (var c = 0; c < numContours; c++) {
      var pt = dv.getUint16(p);
      p += 2;
      if (pt < last || (pt === 0xffff && c === 0)) return false;
      endPts.push(pt);
      last = pt;
    }
    var numPoints = endPts[0] + 1;
    for (var k = 1; k < endPts.length; k++) numPoints += endPts[k] - endPts[k - 1];
    if (numPoints > 65535) return false;
    var insSize = dv.getUint16(p);
    p += 2 + insSize;
    if (p > end) return false;
    var pointFlags = [];
    while (pointFlags.length < numPoints) {
      if (p >= end) return false;
      var flag = glyphBytes[p++];
      pointFlags.push(flag);
      if (flag & 8) {
        if (p >= end) return false;
        var repeat = glyphBytes[p++];
        if (pointFlags.length + repeat > numPoints) return false;
        for (var r = 0; r < repeat; r++) pointFlags.push(flag);
      }
    }
    if (pointFlags.length !== numPoints) return false;
    for (var x = 0; x < numPoints; x++) {
      var xf = pointFlags[x];
      p += (xf & 2) ? 1 : ((xf & 16) ? 0 : 2);
      if (p > end) return false;
    }
    for (var y = 0; y < numPoints; y++) {
      var yf = pointFlags[y];
      p += (yf & 4) ? 1 : ((yf & 32) ? 0 : 2);
      if (p > end) return false;
    }
    return true;
  }

  // Neutralizes cmap format 4 segments with out-of-range glyphIdArray indices
  // or glyph IDs (which crash fonteditor-core and FontForge).
  function sanitizeCmap(cmapData, numGlyphs) {
    if (cmapData.length < 14) return 0;
    var dv = new DataView(cmapData.buffer, cmapData.byteOffset, cmapData.byteLength);
    var format = dv.getUint16(0);
    var length = Math.min(dv.getUint16(2), cmapData.length);
    if (format !== 4 || length < 16) return 0;
    var segCount = dv.getUint16(6) >> 1;
    if (!segCount) return 0;
    var endOff = 14;
    var startOff = endOff + segCount * 2 + 2;
    var deltaOff = startOff + segCount * 2;
    var roffOff = deltaOff + segCount * 2;
    var arrayOff = roffOff + segCount * 2;
    if (arrayOff > length) return 0;
    var arrayLen = Math.floor((length - arrayOff) / 2);
    var fixed = 0;
    for (var s = 0; s < segCount; s++) {
      var start = dv.getUint16(startOff + s * 2);
      var end = dv.getUint16(endOff + s * 2);
      var delta = dv.getInt16(deltaOff + s * 2);
      var roff = dv.getUint16(roffOff + s * 2);
      if (start === 0xffff && end === 0xffff) continue;
      var bad = false;
      var clamps = [];
      for (var cp = start; cp <= end; cp++) {
        var gid;
        if (roff === 0) {
          gid = (cp + delta) & 0xffff;
        } else {
          var index = s + roff / 2 + (cp - start) - segCount;
          if (index < 0 || index >= arrayLen || arrayOff + index * 2 + 2 > length) {
            bad = true;
            break;
          }
          var raw = dv.getUint16(arrayOff + index * 2);
          gid = raw ? (raw + delta) & 0xffff : 0;
          if (gid >= numGlyphs && clamps.indexOf(index) < 0) clamps.push(index);
        }
        if (gid >= numGlyphs) { bad = true; break; }
      }
      if (bad) {
        dv.setUint16(startOff + s * 2, 0xffff);
        dv.setUint16(endOff + s * 2, 0xffff);
        dv.setInt16(deltaOff + s * 2, 1);
        dv.setUint16(roffOff + s * 2, 0);
        fixed++;
      } else {
        for (var c = 0; c < clamps.length; c++) {
          dv.setUint16(arrayOff + clamps[c] * 2, (-delta) & 0xffff);
          fixed++;
        }
      }
    }
    return fixed;
  }

  function sanitizePostScriptName(nameData) {
    if (nameData.length < 6) return false;
    var dv = new DataView(nameData.buffer, nameData.byteOffset, nameData.byteLength);
    var count = dv.getUint16(2);
    var stringOffset = dv.getUint16(4);
    var changed = false;
    for (var i = 0; i < count; i++) {
      var rec = 6 + i * 12;
      if (rec + 12 > nameData.length) break;
      var platform = dv.getUint16(rec);
      var nameId = dv.getUint16(rec + 6);
      var length = dv.getUint16(rec + 8);
      var offset = dv.getUint16(rec + 10);
      if (nameId !== 6 || !length || stringOffset + offset + length > nameData.length) continue;
      var raw = nameData.slice(stringOffset + offset, stringOffset + offset + length);
      var text = '';
      if (platform === 3 || platform === 0) {
        for (var j = 0; j + 1 < raw.length; j += 2) text += String.fromCharCode((raw[j] << 8) | raw[j + 1]);
      } else {
        for (var m = 0; m < raw.length; m++) text += String.fromCharCode(raw[m]);
      }
      var clean = text.replace(/[^A-Za-z0-9._-]/g, '').slice(0, 63) || 'RepairedFont';
      var encoded;
      if (platform === 3 || platform === 0) {
        encoded = new Uint8Array(clean.length * 2);
        for (var q = 0; q < clean.length; q++) {
          encoded[q * 2] = clean.charCodeAt(q) >> 8;
          encoded[q * 2 + 1] = clean.charCodeAt(q) & 255;
        }
      } else {
        encoded = new Uint8Array(clean.length);
        for (var n = 0; n < clean.length; n++) encoded[n] = clean.charCodeAt(n);
      }
      if (encoded.length > length) encoded = encoded.subarray(0, length);
      var same = raw.length === encoded.length;
      if (same) {
        for (var z = 0; z < raw.length; z++) if (raw[z] !== encoded[z]) { same = false; break; }
      }
      if (same) continue;
      var dest = stringOffset + offset;
      nameData.fill(0, dest, dest + length);
      nameData.set(encoded, dest);
      changed = true;
    }
    return changed;
  }

  // Repairs the structural defects that make WOFF2 / fonteditor-core reject an
  // SFNT: unaligned table offsets, bad checksums, maxp/loca glyph count
  // mismatch, broken loca offsets, corrupted glyph outlines and bad cmap GIDs.
  function repairSfnt(input) {
    var src = toBytes(input);
    if (src.length < 12) throw new Error('字体文件过小，无法修复');
    var view = new DataView(src.buffer, src.byteOffset, src.byteLength);
    var magic = view.getUint32(0);
    if (magic !== 0x00010000 && magic !== 0x4f54544f && magic !== 0x74727565) {
      throw new Error('仅支持修复未压缩的 TTF/OTF 字体');
    }
    var numTables = view.getUint16(4);
    var dirEnd = 12 + numTables * 16;
    if (!numTables || dirEnd > src.length) throw new Error('字体表目录损坏，无法修复');
    var tableMap = {};
    for (var i = 0; i < numTables; i++) {
      var pos = 12 + i * 16;
      var tag = view.getUint32(pos);
      var offset = view.getUint32(pos + 8);
      var length = view.getUint32(pos + 12);
      if (offset < dirEnd || length > src.length || offset + length > src.length) {
        throw new Error('字体表数据越界，无法修复');
      }
      tableMap[tag] = { tag: tag, data: src.slice(offset, offset + length) };
    }
    var tables = Object.keys(tableMap).map(function (k) { return tableMap[k]; })
      .sort(function (a, b) { return (a.tag >>> 0) - (b.tag >>> 0); });
    var notes = [];
    var head = tableMap[0x68656164];
    var maxp = tableMap[0x6d617870];
    var hhea = tableMap[0x68686561];
    var hmtx = tableMap[0x686d7478];
    var loca = tableMap[0x6c6f6361];
    var glyf = tableMap[0x676c7966];
    var cmap = tableMap[0x636d6170];
    var name = tableMap[0x6e616d65];
    var effectiveGlyphs = 0;

    if (head && head.data.length >= 52 && loca && glyf) {
      var indexFmt = head.data[51] === 0 ? 0 : 1;
      var recSize = indexFmt === 0 ? 2 : 4;
      var locaEntries = Math.floor(loca.data.length / recSize);
      var maxpDv = maxp && maxp.data.length >= 6
        ? new DataView(maxp.data.buffer, maxp.data.byteOffset, maxp.data.byteLength) : null;
      var declaredGlyphs = maxpDv ? maxpDv.getUint16(4) : Math.max(0, locaEntries - 1);
      effectiveGlyphs = Math.min(declaredGlyphs, locaEntries - 1);
      if (effectiveGlyphs < 0) effectiveGlyphs = 0;

      if (effectiveGlyphs !== declaredGlyphs) {
        notes.push('修正 maxp/loca 字形数量不一致');
        if (maxpDv) maxpDv.setUint16(4, effectiveGlyphs);
        if (hhea && hhea.data.length >= 36) {
          var hheaDv = new DataView(hhea.data.buffer, hhea.data.byteOffset, hhea.data.byteLength);
          var numMetrics = Math.min(hheaDv.getUint16(34), effectiveGlyphs);
          hheaDv.setUint16(34, numMetrics);
          if (hmtx) {
            var wantHmtx = numMetrics * 4 + Math.max(0, effectiveGlyphs - numMetrics) * 2;
            if (hmtx.data.length !== wantHmtx) {
              var resized = new Uint8Array(wantHmtx);
              resized.set(hmtx.data.subarray(0, Math.min(wantHmtx, hmtx.data.length)));
              hmtx.data = resized;
            }
          }
        }
      }

      var locaDv = new DataView(loca.data.buffer, loca.data.byteOffset, loca.data.byteLength);
      var offsets = [];
      for (var g = 0; g <= effectiveGlyphs; g++) {
        offsets.push(indexFmt === 0 ? locaDv.getUint16(g * 2) * 2 : locaDv.getUint32(g * 4));
      }
      var locaFixed = 0;
      for (var l = 1; l < offsets.length; l++) {
        if (offsets[l] < offsets[l - 1] || offsets[l] > glyf.data.length) {
          offsets[l] = offsets[l - 1];
          locaFixed++;
        }
      }
      if (locaFixed) notes.push('修复 ' + locaFixed + ' 处 loca 偏移异常');

      var badGlyphs = 0;
      for (var n = 0; n < effectiveGlyphs; n++) {
        var start = offsets[n];
        var end = offsets[n + 1];
        if (!isValidGlyph(glyf.data, start, end - start)) {
          badGlyphs++;
          if (end - start >= 2) {
            glyf.data[start] = 0;
            glyf.data[start + 1] = 0;
          } else {
            offsets[n + 1] = start;
          }
        }
      }
      if (badGlyphs) notes.push('清空 ' + badGlyphs + ' 个损坏字形轮廓');

      var newLoca = new Uint8Array((effectiveGlyphs + 1) * recSize);
      var newLocaDv = new DataView(newLoca.buffer);
      for (var w = 0; w < offsets.length; w++) {
        if (indexFmt === 0) newLocaDv.setUint16(w * 2, offsets[w] >> 1);
        else newLocaDv.setUint32(w * 4, offsets[w]);
      }
      loca.data = newLoca;
    } else if (maxp && maxp.data.length >= 6) {
      effectiveGlyphs = new DataView(maxp.data.buffer, maxp.data.byteOffset, maxp.data.byteLength).getUint16(4);
    }

    if (cmap && effectiveGlyphs > 0) {
      var cmapView = new DataView(cmap.data.buffer, cmap.data.byteOffset, cmap.data.byteLength);
      if (cmap.data.length >= 4) {
        var subCount = cmapView.getUint16(2);
        var cmapFixed = 0;
        for (var si = 0; si < subCount; si++) {
          var recPos = 4 + si * 8;
          if (recPos + 8 > cmap.data.length) break;
          var subOffset = cmapView.getUint32(recPos + 4);
          if (subOffset + 2 > cmap.data.length) continue;
          cmapFixed += sanitizeCmap(cmap.data.subarray(subOffset), effectiveGlyphs);
        }
        if (cmapFixed) notes.push('修复 ' + cmapFixed + ' 处 cmap 越界字形引用');
      }
    }

    if (name && sanitizePostScriptName(name.data)) notes.push('修正非法的 PostScript 字体名');

    var outDirEnd = 12 + tables.length * 16;
    var total = outDirEnd;
    for (var t = 0; t < tables.length; t++) total += pad4(tables[t].data.length);
    var out = new Uint8Array(total);
    var outView = new DataView(out.buffer);
    outView.setUint32(0, magic);
    outView.setUint16(4, tables.length);
    var entrySelector = 0;
    while ((1 << (entrySelector + 1)) <= tables.length) entrySelector++;
    var searchRange = (1 << entrySelector) * 16;
    outView.setUint16(6, searchRange);
    outView.setUint16(8, entrySelector);
    outView.setUint16(10, tables.length * 16 - searchRange);

    var headEntry = null;
    var cursor = outDirEnd;
    for (var s = 0; s < tables.length; s++) {
      var table = tables[s];
      var data = table.data;
      var dirPos = 12 + s * 16;
      var check = ulongSum(data);
      if (table.tag === 0x68656164 && data.length >= 12) {
        var headRaw = new DataView(data.buffer, data.byteOffset, data.byteLength);
        headRaw.setUint32(8, 0);
        check = ulongSum(data);
        headEntry = { offset: cursor, length: data.length };
      }
      out.set(new Uint8Array([(table.tag >>> 24) & 255, (table.tag >>> 16) & 255, (table.tag >>> 8) & 255, table.tag & 255]), dirPos);
      outView.setUint32(dirPos + 4, check);
      outView.setUint32(dirPos + 8, cursor);
      outView.setUint32(dirPos + 12, data.length);
      out.set(data, cursor);
      cursor += pad4(data.length);
    }
    if (headEntry) {
      outView.setUint32(headEntry.offset + 8, (0xb1b0afba - ulongSum(out)) >>> 0);
    }
    var changed = out.length !== src.length;
    if (!changed) {
      for (var cmp = 0; cmp < out.length; cmp++) {
        if (out[cmp] !== src[cmp]) { changed = true; break; }
      }
    }
    return { bytes: changed ? out : src, changed: changed, notes: notes };
  }

  function encodeWoff2Safe(bytes, quality) {
    var src = toBytes(bytes);
    return encodeWoff2Fast(src, quality).catch(function (err) {
      var fixed = repairSfnt(src);
      if (!fixed.changed) throw err;
      return encodeWoff2Fast(fixed.bytes, quality);
    });
  }

  function normalizeWoff2Quality(value) {
    var quality = Number(value);
    if (!Number.isInteger(quality) || quality < 0 || quality > 11) return 8;
    return quality;
  }

  function ensureAll() {
    if (state.initPromise) return state.initPromise;
    state.initPromise = Promise.all([
      ensureFontEditor(),
      ensurePako(),
      ensureWoff2Codec()
    ]).then(function () { return true; }).catch(function (err) {
      state.initPromise = null;
      throw err;
    });
    return state.initPromise;
  }

  function toArrayBuffer(input) {
    if (input instanceof ArrayBuffer) return input;
    if (input && input.buffer) return input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength);
    throw new TypeError('需要 ArrayBuffer 或 TypedArray');
  }

  function toBytes(input) {
    if (input instanceof Uint8Array) return input;
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (input && input.buffer) return new Uint8Array(input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength));
    throw new TypeError('需要 ArrayBuffer 或 TypedArray');
  }

  function attrValue(attrs, name) {
    var match = attrs.match(new RegExp('\\b' + name + '\\s*=\\s*(["\'])([\\s\\S]*?)\\1', 'i'));
    return match ? match[2] : '';
  }

  function normalizeUnicode(value) {
    if (!value) return '';
    var text = value.trim();
    var hex = /^0x([0-9a-f]+)$/i.exec(text) || /^uni([0-9a-f]{4})$/i.exec(text) || /^u([0-9a-f]+)$/i.exec(text);
    var code = hex ? parseInt(hex[1], 16) : Array.from(text)[0] ? Array.from(text)[0].codePointAt(0) : NaN;
    return Number.isFinite(code) ? String.fromCodePoint(code) : '';
  }

  function escapeAttr(value) {
    return String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function detectFormat(buffer, filename) {
    var bytes = toBytes(buffer);
    if (new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0) === 2001684018) return 'woff2';
    if (bytes[0] === 0x77 && bytes[1] === 0x4f && bytes[2] === 0x46 && bytes[3] === 0x46) return 'woff';
    if (bytes[0] === 0x4f && bytes[1] === 0x54 && bytes[2] === 0x54 && bytes[3] === 0x4f) return 'otf';
    var head = new TextDecoder('utf-8').decode(bytes.slice(0, 256)).trimStart().toLowerCase();
    if (head.indexOf('<svg') === 0) return 'svg';
    if (filename) {
      var ext = filename.split('.').pop().toLowerCase();
      if (ext === 'eot') return 'eot';
      if (ext === 'svg') return 'svg';
    }
    return 'ttf';
  }

  function makeResult(output, inputSize, sourceFormat, targetFormat, options) {
    options = options || {};
    var outputBytes = typeof output === 'string' ? new TextEncoder().encode(output) : toBytes(output);
    var baseName = (options.originalFilename || 'font').replace(/\.[^.]+$/, '');
    return {
      success: true,
      bytes: outputBytes,
      url: URL.createObjectURL(new Blob([outputBytes], { type: options.mimeType || 'application/octet-stream' })),
      output_filename: baseName + (options.suffix || '') + '.' + targetFormat,
      source_format: sourceFormat,
      target_format: targetFormat,
      input_size: inputSize,
      output_size: outputBytes.length,
      char_count: options.charCount,
      compression_ratio: options.compressionRatio,
      elapsed_time: options.elapsedTime,
      repaired: !!options.repaired,
      repair_notes: options.repairNotes || []
    };
  }

  function readFont(buffer, format) {
    var fe = state.fontEditor;
    var arrayBuffer = toArrayBuffer(buffer);
    var effectiveFormat = format === 'svg' ? 'svg' : (format === 'otf' ? 'otf' : 'ttf');
    var options = {
      type: effectiveFormat,
      hinting: false,
      kerning: false,
      compound2simple: false
    };
    if (effectiveFormat === 'woff') {
      options.inflate = function (input) { return state.pako.inflate(input instanceof Uint8Array ? input : new Uint8Array(input)); };
    }
    return fe.createFont(arrayBuffer, options);
  }

  function decodeWithFontForge(bytes, sourceFormat, targetFormat) {
    return ensureFontForge().then(function (fontforge) {
      if (sourceFormat === 'eot') {
        return fontforge.convert(bytes, 'ttf').catch(function (ttfError) {
          return Promise.resolve(readFont(bytes, 'ttf')).catch(function () { throw ttfError; });
        });
      }
      return fontforge.convert(bytes, 'ttf');
    }).then(function (ttfBytes) {
      if (targetFormat === 'otf') {
        return ensureFontForge().then(function (fontforge) { return fontforge.convert(ttfBytes, 'otf'); });
      }
      if (sourceFormat === 'woff' || sourceFormat === 'woff2' || sourceFormat === 'eot') {
        if (targetFormat === 'woff2') return encodeWoff2Safe(ttfBytes, 8);
        if (targetFormat === 'ttf') return ttfBytes;
      }
      return ensureFontEditor().then(function (fe) {
        var options = { type: targetFormat, toBuffer: false };
        if (targetFormat === 'woff') {
          options.deflate = function (input) { return state.pako.deflate(input instanceof Uint8Array ? input : new Uint8Array(input)); };
        }
        return fe.createFont(toArrayBuffer(ttfBytes), {
          type: 'ttf', hinting: false, kerning: false, compound2simple: false
        }).write(options);
      });
    });
  }

  function writeFont(font, targetFormat, sourceFormat, bytes, woff2Quality) {
    if (targetFormat === 'otf') {
      if (sourceFormat === 'otf') return toBytes(bytes).slice();
      throw new Error('暂不支持将 ' + sourceFormat.toUpperCase() + ' 转换为 OTF/CFF 轮廓，请改用 TTF/WOFF/WOFF2');
    }
    var options = { type: targetFormat, toBuffer: false };
    if (targetFormat === 'woff') {
      options.deflate = function (input) { return state.pako.deflate(input instanceof Uint8Array ? input : new Uint8Array(input)); };
    }
    if (targetFormat === 'woff2') return encodeWoff2Safe(bytes, woff2Quality);
    return font.write(options);
  }

  function subsetWithFontEditor(fontBuffer, sourceFormat, text, targetFormat, woff2Quality) {
    var input = toArrayBuffer(fontBuffer);
    var codePoints = [];
    var chars = Array.from(new Set(text));
    for (var i = 0; i < chars.length; i++) {
      var cp = chars[i].codePointAt(0);
      if (cp >= 32) codePoints.push(cp);
    }
    var readableFormat = sourceFormat === 'woff2' ? 'woff2' : (sourceFormat === 'otf' ? 'otf' : 'ttf');
    var readTask = readableFormat === 'woff2'
      ? ensureFontForge().then(function (fontforge) { return fontforge.convert(fontBuffer, 'ttf'); }).then(function (ttf) {
          return readFont(toArrayBuffer(ttf), 'ttf');
        })
      : Promise.resolve(readFont(input, readableFormat));
    return readTask.then(function (font) {
      var helper = font.getHelper();
      var keepIndices = new Set(helper.findGlyf({ unicode: codePoints }));
      keepIndices.add(0);
      var glyf = font.get().glyf || [];
      var remove = [];
      for (var j = 0; j < glyf.length; j++) if (!keepIndices.has(j)) remove.push(j);
      helper.removeGlyf(remove);
      font.set(helper.get());
      var writeFormat = targetFormat === 'woff2' || targetFormat === 'otf' ? 'ttf' : targetFormat;
      var writeOptions = { type: writeFormat, toBuffer: false };
      if (writeFormat === 'woff') {
        writeOptions.deflate = function (data) { return state.pako.deflate(new Uint8Array(data)); };
      }
      var written = font.write(writeOptions);
      return written instanceof Uint8Array ? written : toBytes(written);
    });
  }

  function subsetWithHarfbuzz(fontBuffer, text, targetFormat) {
    global.__harfbuzzWasmUrl = harfbuzzUrl();
    return ensureSubsetFont().then(function (subsetFont) {
      return subsetFont(toArrayBuffer(fontBuffer), text, { targetFormat: targetFormat });
    });
  }

  function normalizeFontForSubset(bytes, sourceFormat) {
    if (sourceFormat === 'ttf') return Promise.resolve(toBytes(bytes));
    return ensureFontForge().then(function (fontforge) {
      return fontforge.convert(bytes, 'ttf');
    });
  }

  function encodeSubsetOutput(ttfBytes, targetFormat, woff2Quality) {
    if (targetFormat === 'woff2') return encodeWoff2Safe(ttfBytes, normalizeWoff2Quality(woff2Quality));
    if (targetFormat === 'otf') {
      return ensureFontForge().then(function (fontforge) { return fontforge.convert(ttfBytes, 'otf'); });
    }
    if (targetFormat === 'ttf') return Promise.resolve(ttfBytes);
    return ensureFontEditor().then(function (fe) {
      var font = fe.createFont(toArrayBuffer(ttfBytes), {
        type: 'ttf', hinting: false, kerning: false, compound2simple: false
      });
      var options = { type: targetFormat === 'svg' ? 'ttf' : targetFormat, toBuffer: false };
      if (targetFormat === 'woff') {
        options.deflate = function (data) { return state.pako.deflate(new Uint8Array(data)); };
      }
      var written = font.write(options);
      if (targetFormat === 'svg') return ensureFontForge().then(function (fontforge) {
        return fontforge.convert(written instanceof ArrayBuffer ? new Uint8Array(written) : toBytes(written), 'svg');
      });
      return written instanceof ArrayBuffer ? new Uint8Array(written) : toBytes(written);
    });
  }

  function withAutoRepair(primary, sourceBytes, targetFormat) {
    return Promise.resolve().then(function () {
      return primary(sourceBytes);
    }).catch(function (originalError) {
      var fixed;
      try {
        fixed = repairSfnt(sourceBytes);
      } catch (repairError) {
        throw originalError;
      }
      if (!fixed.changed) throw originalError;
      var retry = Promise.resolve().then(function () { return primary(fixed.bytes); });
      if (/^(ttf|otf|woff|woff2|eot)$/.test(targetFormat)) {
        retry = retry.catch(function () {
          return ensureFontForge().then(function (fontforge) {
            return fontforge.convert(fixed.bytes, targetFormat);
          });
        });
      }
      return retry.then(function (output) {
        return { output: output, repaired: true, repairNotes: fixed.notes };
      }).catch(function () {
        throw originalError;
      });
    }).then(function (attempt) {
      if (attempt && typeof attempt === 'object' && attempt.repaired !== undefined) return attempt;
      return { output: attempt, repaired: false, repairNotes: [] };
    });
  }

  function convert(file, targetFormat, options) {
    options = options || {};
    targetFormat = String(targetFormat || '').toLowerCase();
    return Promise.resolve(readFileBytes(file)).then(function (fileData) {
      return ensureAll().then(function () {
      var start = performance.now();
      var bytes = toArrayBuffer(fileData.buffer);
      var sourceFormat = detectFormat(bytes, fileData.name);
      var primary = function (sfntBytes) {
        if (sourceFormat === 'ttf' && targetFormat === 'ttf') {
          return normalizeSfnt(sfntBytes);
        } else if (sourceFormat === 'woff' || sourceFormat === 'woff2' || sourceFormat === 'eot') {
          return decodeWithFontForge(sfntBytes, sourceFormat, targetFormat);
        } else if (targetFormat === 'otf' || sourceFormat === 'otf' || sourceFormat === 'svg') {
          return ensureFontForge().then(function (fontforge) {
            return fontforge.convert(sfntBytes, targetFormat);
          });
        } else if (targetFormat === 'woff2' && (sourceFormat === 'ttf' || sourceFormat === 'otf')) {
          return encodeWoff2Fast(sfntBytes, normalizeWoff2Quality(options.woff2Quality));
        }
        return Promise.resolve(readFont(sfntBytes, sourceFormat)).then(function (font) {
          return writeFont(font, targetFormat, sourceFormat, sfntBytes, normalizeWoff2Quality(options.woff2Quality));
        });
      };
      return withAutoRepair(primary, bytes, targetFormat).then(function (attempt) {
        return makeResult(attempt.output, bytes.byteLength, sourceFormat, targetFormat, {
          originalFilename: fileData.name,
          mimeType: mimeType(targetFormat),
          elapsedTime: Number(((performance.now() - start) / 1000).toFixed(3)),
          repaired: attempt.repaired,
          repairNotes: attempt.repairNotes
        });
      });
      });
    });
  }

  function compress(file, text, targetFormat, options) {
    options = options || {};
    targetFormat = String(targetFormat || '').toLowerCase();
    return Promise.resolve(readFileBytes(file)).then(function (fileData) {
      return ensureAll().then(function () {
      var start = performance.now();
      var bytes = toArrayBuffer(fileData.buffer);
      var sourceFormat = detectFormat(bytes, fileData.name);
      var uniqueChars = Array.from(new Set(text));
      var primary = function (sfntBytes) {
        return normalizeFontForSubset(sfntBytes, sourceFormat).then(function (ttfBytes) {
          return subsetWithFontEditor(ttfBytes, 'ttf', text, 'ttf', options.woff2Quality)
            .then(function (subsetTtf) { return encodeSubsetOutput(subsetTtf, targetFormat, options.woff2Quality); });
        });
      };

      return withAutoRepair(primary, bytes, targetFormat).then(function (attempt) {
        var output = attempt.output;
        var outputBytes = typeof output === 'string' ? new TextEncoder().encode(output) : toBytes(output);
        var ratio = bytes.byteLength ? ((1 - outputBytes.length / bytes.byteLength) * 100).toFixed(2) : '0';
        return makeResult(output, bytes.byteLength, sourceFormat, targetFormat, {
          originalFilename: fileData.name,
          suffix: '_subset',
          mimeType: mimeType(targetFormat),
          charCount: uniqueChars.length,
          compressionRatio: Number(ratio),
          elapsedTime: Number(((performance.now() - start) / 1000).toFixed(3)),
          repaired: attempt.repaired,
          repairNotes: attempt.repairNotes
        });
      });
      });
    });
  }

  function guessExt(type) {
    if (/woff2/i.test(type)) return '.woff2';
    if (/woff/i.test(type)) return '.woff';
    if (/otf/i.test(type)) return '.otf';
    if (/ttf|truetype/i.test(type)) return '.ttf';
    return '';
  }

  function readFileBytes(file) {
    if (file && file.blob && typeof file.blob.arrayBuffer === 'function') {
      return file.blob.arrayBuffer().then(function (buffer) {
        return { name: file.name || 'font', buffer: buffer };
      });
    }
    if (file && typeof file.arrayBuffer === 'function') {
      return file.arrayBuffer().then(function (buffer) {
        return { name: file.name || 'font', buffer: buffer };
      });
    }
    if (file instanceof ArrayBuffer) {
      return Promise.resolve({ name: 'font', buffer: file });
    }
    if (file && file.buffer) {
      return Promise.resolve({ name: file.name || 'font', buffer: toArrayBuffer(file) });
    }
    return Promise.reject(new TypeError('不支持的字体文件对象'));
  }

  function mimeType(format) {
    var types = {
      ttf: 'font/ttf',
      otf: 'font/otf',
      woff: 'font/woff',
      woff2: 'font/woff2',
      eot: 'application/vnd.ms-fontobject',
      svg: 'image/svg+xml'
    };
    return types[format] || 'application/octet-stream';
  }

  function formatSize(bytes) {
    if (!bytes) return '0 B';
    var k = 1024;
    var sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    var i = Math.floor(Math.log(bytes) / Math.log(k));
    return (bytes / Math.pow(k, i)).toFixed(2) + ' ' + sizes[i];
  }

  global.DFontFont = {
    fileFromClipboardItem: function (item) {
      if (!item || typeof item.getType !== 'function') return Promise.reject(new Error('不支持的剪贴板项目'));
      var name = 'pasted-font-' + Date.now();
      var types = Array.prototype.slice.call(item.types || []);
      var fontType = types.find(function (type) {
        return /font|ttf|otf|woff/i.test(type);
      });
      if (!fontType) return Promise.reject(new Error('剪贴板中没有字体文件'));
      return item.getType(fontType).then(function (blob) {
        return { name: name + guessExt(fontType), blob: blob };
      });
    },
    readClipboardFonts: function () {
      if (!navigator.clipboard || typeof navigator.clipboard.read !== 'function') {
        return Promise.reject(new Error('当前浏览器不支持读取剪切板，请使用 Chrome/Edge'));
      }
      return navigator.clipboard.read().then(function (items) {
        var tasks = [];
        for (var i = 0; i < items.length; i++) {
          var types = items[i].types || [];
          if (!Array.prototype.some.call(types, function (type) { return /font|ttf|otf|woff/i.test(type); })) continue;
          tasks.push(global.DFontFont.fileFromClipboardItem(items[i]));
        }
        if (!tasks.length) throw new Error('剪贴板中没有字体文件');
        return Promise.all(tasks);
      });
    },
    ensure: ensureAll,
    convert: convert,
    compress: compress,
    detectFormat: function (buffer, filename) { return detectFormat(buffer, filename); },
    svgTextPreview: function (buffer, text, options) {
      options = options || {};
      var svgText = new TextDecoder('utf-8').decode(toBytes(buffer));
      var glyphs = Object.create(null);
      var fontMatch = svgText.match(/<font\b[\s\S]*?<\/font>/i);
      var scope = fontMatch ? fontMatch[0] : svgText;
      var defaults = scope.match(/<font-face\b([^>]*)>/i);
      var unitsPerEm = Number(attrValue(defaults ? defaults[1] : '', 'units-per-em')) || 1000;
      var ascent = Number(attrValue(defaults ? defaults[1] : '', 'ascent')) || unitsPerEm * 0.8;
      var defaultAdvance = Number(attrValue(defaults ? defaults[1] : '', 'horiz-adv-x')) || Number((scope.match(/<font\b[^>]*horiz-adv-x=["'](\d+)/i) || [])[1]) || unitsPerEm * 0.6;
      var regex = /<glyph\b([\s\S]*?)(?:\/>|<\/glyph>)/gi;
      var match;
      while ((match = regex.exec(scope))) {
        var attrs = match[1];
        var codes = attrValue(attrs, 'unicode');
        if (!codes) continue;
        var glyph = {
          d: attrValue(attrs, 'd'),
          advance: Number(attrValue(attrs, 'horiz-adv-x')) || defaultAdvance
        };
        if (!glyph.d) continue;
        for (var i = 0; i < Array.from(codes).length; i++) {
          var code = normalizeUnicode(Array.from(codes)[i]);
          if (code) glyphs[code] = glyph;
        }
      }
      if (!Object.keys(glyphs).length) throw new Error('SVG 字体中没有可用的字形');

      var lines = [];
      var line = '';
      var lineWidth = 0;
      var lineHeight = unitsPerEm * 1.25;
      var maxWidth = options.width || Math.max(lineHeight * 8, unitsPerEm * 6);
      Array.from(text || '').forEach(function (char) {
        var glyph = glyphs[normalizeUnicode(char)];
        if (!glyph) return;
        if (lineWidth + glyph.advance > maxWidth && line) {
          lines.push(line);
          line = '';
          lineWidth = 0;
        }
        line += '<path transform="translate(' + lineWidth + ' 0) scale(1 -1)" d="' + escapeAttr(glyph.d) + '" fill="currentColor"/>';
        lineWidth += glyph.advance;
      });
      if (line) lines.push(line);
      if (!lines.length) throw new Error('预览文字在 SVG 字体中没有对应字形');
      var viewHeight = lines.length * lineHeight;
      return lines.map(function (content, index) {
        var y = ascent + index * lineHeight;
        return '<svg viewBox="0 0 ' + maxWidth + ' ' + viewHeight + '" width="100%" height="' + Math.round(lineHeight) + '" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="SVG 字体文字预览"><g transform="translate(0 ' + y + ')">' + content + '</g></svg>';
      }).join('');
    },
    formatSize: formatSize
  };
})(window);
