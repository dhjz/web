/* MKV (Matroska / EBML) 轨道元数据解析与原地 FlagDefault 修改工具（零外部依赖）。
   用途：针对 5GB+ 的 .mkv 电影，无需重写整个文件即可读取全部音轨/字幕轨并原地翻转 FlagDefault (0x88)，
   若 Tracks 或 TrackEntry 带 CRC-32 (0xBF) 也会同步重算更新。 */
(function () {
  'use strict';

  const MAX_TRACKS_BYTES = 64 * 1024 * 1024; // 安全上限，正常 Tracks 块仅几 KB
  const MAX_SCAN_STEPS = 2048;

  // IEEE 802.3 CRC-32（Matroska CRC-32 使用小端序 uint32）
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      t[i] = c >>> 0;
    }
    return t;
  })();

  const crc32Range = (u8, start, end) => {
    let c = 0xffffffff;
    for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };

  // 读取 EBML VINT（元素 ID 不去前导 1，长度去前导 1）
  const readVint = (u8, pos, end, stripMarker) => {
    if (pos >= end) return null;
    const first = u8[pos];
    if (first === 0) return null;
    let len = 1;
    let mask = 0x80;
    while (len <= 8 && (first & mask) === 0) {
      mask >>>= 1;
      len += 1;
    }
    if (len > 8 || pos + len > end) return null;
    let val = stripMarker ? (first & (mask - 1)) : first;
    let allOnes = stripMarker && ((first & (mask - 1)) === (mask - 1));
    for (let i = 1; i < len; i++) {
      const b = u8[pos + i];
      val = val * 256 + b;
      if (b !== 0xff) allOnes = false;
    }
    return { len, value: val, unknown: stripMarker && allOnes };
  };

  const readUintBE = (u8, pos, len) => {
    let v = 0;
    for (let i = 0; i < len; i++) v = v * 256 + u8[pos + i];
    return v;
  };

  const utf8Decoder = new TextDecoder('utf-8');
  const readStr = (u8, pos, len) => utf8Decoder.decode(u8.subarray(pos, pos + len)).replace(/\0+$/, '');

  const readSlice = async (file, start, length) => {
    const end = Math.min(file.size, start + Math.max(0, length));
    if (end <= start) return new Uint8Array(0);
    const buf = await file.slice(start, end).arrayBuffer();
    return new Uint8Array(buf);
  };

  // 读取一个 EBML 元素头（返回 { id, size, headerLen, unknown, dataStart, dataEnd }）
  const readHeaderAt = async (file, offset, limitEnd) => {
    const buf = await readSlice(file, offset, 16);
    if (buf.length < 2) return null;
    const idV = readVint(buf, 0, buf.length, false);
    if (!idV) return null;
    const szV = readVint(buf, idV.len, buf.length, true);
    if (!szV) return null;
    const headerLen = idV.len + szV.len;
    const dataStart = offset + headerLen;
    const dataEnd = szV.unknown ? limitEnd : Math.min(limitEnd, dataStart + szV.value);
    return {
      id: idV.value,
      size: szV.value,
      headerLen,
      unknown: szV.unknown,
      offset,
      dataStart,
      dataEnd,
    };
  };

  // 从 SeekHead (0x114D9B74) 寻找 Tracks (0x1654AE6B) 的绝对偏移
  const findTracksViaSeekHead = async (file, shDataStart, shDataEnd, segDataStart) => {
    const len = shDataEnd - shDataStart;
    if (len <= 0 || len > 1024 * 1024) return null;
    const u8 = await readSlice(file, shDataStart, len);
    let p = 0;
    while (p < u8.length) {
      const idV = readVint(u8, p, u8.length, false);
      if (!idV) break;
      const szV = readVint(u8, p + idV.len, u8.length, true);
      if (!szV || szV.unknown) break;
      const dStart = p + idV.len + szV.len;
      const dEnd = Math.min(u8.length, dStart + szV.value);
      if (idV.value === 0x4dbb) { // Seek
        let sp = dStart;
        let seekId = null;
        let seekPos = null;
        while (sp < dEnd) {
          const sid = readVint(u8, sp, dEnd, false);
          if (!sid) break;
          const ssz = readVint(u8, sp + sid.len, dEnd, true);
          if (!ssz || ssz.unknown) break;
          const sd = sp + sid.len + ssz.len;
          const se = Math.min(dEnd, sd + ssz.value);
          if (sid.value === 0x53ab) seekId = readUintBE(u8, sd, se - sd);
          else if (sid.value === 0x53ac) seekPos = readUintBE(u8, sd, se - sd);
          sp = se;
        }
        if (seekId === 0x1654ae6b && seekPos !== null) {
          return segDataStart + seekPos;
        }
      }
      p = dEnd;
    }
    return null;
  };

  // 查找 Segment 里的 Tracks 元素
  const locateTracks = async (file) => {
    const ebml = await readHeaderAt(file, 0, file.size);
    if (!ebml || ebml.id !== 0x1a45dfa3) {
      throw new Error('不是有效的 EBML / MKV 文件');
    }
    const seg = await readHeaderAt(file, ebml.dataEnd, file.size);
    if (!seg || seg.id !== 0x18538067) {
      throw new Error('未找到 Matroska Segment');
    }
    const segDataStart = seg.dataStart;
    const segDataEnd = seg.dataEnd;

    let cursor = segDataStart;
    let seekHeadCandidates = [];
    for (let step = 0; step < MAX_SCAN_STEPS && cursor < segDataEnd; step++) {
      const h = await readHeaderAt(file, cursor, segDataEnd);
      if (!h) break;
      if (h.id === 0x1654ae6b) return h; // Tracks!
      if (h.id === 0x114d9b74) seekHeadCandidates.push(h);
      if (h.id === 0x1f43b675) break; // 到达 Cluster，停止线性扫描，改查 SeekHead
      if (h.unknown) break;
      cursor = h.dataEnd;
    }

    for (const sh of seekHeadCandidates) {
      const pos = await findTracksViaSeekHead(file, sh.dataStart, sh.dataEnd, segDataStart);
      if (pos !== null && pos < segDataEnd) {
        const h = await readHeaderAt(file, pos, segDataEnd);
        if (h && h.id === 0x1654ae6b) return h;
      }
    }
    throw new Error('未在文件头或 SeekHead 中定位到 Tracks 元数据');
  };

  // 解析单个 TrackEntry 元素（相对 Tracks 载荷的偏移）
  const parseTrackEntry = (u8, entryStart, entryEnd, tracksFileOffset) => {
    const info = {
      entryStart,
      entryEnd,
      trackNumber: 0,
      trackType: 0, // 1=video, 2=audio, 17=subtitle
      codecId: '',
      lang: 'und',
      name: '',
      hasFlagDefault: false,
      flagDefault: 1, // Matroska 规范：缺失时默认为 1
      flagDefaultOffset: -1, // 绝对文件偏移
      flagDefaultRelOffset: -1, // 相对 Tracks 载荷偏移
      flagDefaultSize: 0,
      flagForced: 0,
      crcOffset: -1, // CRC-32 数据绝对偏移（4 字节小端）
      crcRelStart: -1,
      crcRelEnd: -1,
    };

    let p = entryStart;
    while (p < entryEnd) {
      const idV = readVint(u8, p, entryEnd, false);
      if (!idV) break;
      const szV = readVint(u8, p + idV.len, entryEnd, true);
      if (!szV || szV.unknown) break;
      const dStart = p + idV.len + szV.len;
      const dEnd = Math.min(entryEnd, dStart + szV.value);
      const len = dEnd - dStart;

      if (idV.value === 0xbf && len === 4) { // CRC-32
        info.crcOffset = tracksFileOffset + dStart;
        info.crcRelStart = p;
        info.crcRelEnd = dEnd;
      } else if (idV.value === 0xd7 && len > 0) {
        info.trackNumber = readUintBE(u8, dStart, len);
      } else if (idV.value === 0x83 && len > 0) {
        info.trackType = readUintBE(u8, dStart, len);
      } else if (idV.value === 0x88 && len > 0) { // FlagDefault
        info.hasFlagDefault = true;
        info.flagDefault = readUintBE(u8, dStart, len);
        info.flagDefaultRelOffset = dStart;
        info.flagDefaultOffset = tracksFileOffset + dStart;
        info.flagDefaultSize = len;
      } else if (idV.value === 0x55aa && len > 0) {
        info.flagForced = readUintBE(u8, dStart, len);
      } else if (idV.value === 0x86 && len > 0) {
        info.codecId = readStr(u8, dStart, len);
      } else if (idV.value === 0x22b59c && len > 0) {
        if (info.lang === 'und') info.lang = readStr(u8, dStart, len);
      } else if (idV.value === 0x22b59d && len > 0) {
        info.lang = readStr(u8, dStart, len);
      } else if (idV.value === 0x536e && len > 0) {
        info.name = readStr(u8, dStart, len);
      }
      p = dEnd;
    }
    return info;
  };

  /**
   * 读取 MKV 文件头中的 Tracks，返回所有音频轨/字幕轨及是否支持原地改写 FlagDefault。
   */
  const inspectMkv = async (file) => {
    const tracksHdr = await locateTracks(file);
    const tracksLen = tracksHdr.dataEnd - tracksHdr.dataStart;
    if (tracksLen <= 0 || tracksLen > MAX_TRACKS_BYTES) {
      throw new Error('Tracks 元数据大小异常');
    }
    const u8 = await readSlice(file, tracksHdr.dataStart, tracksLen);
    const tracks = [];
    let tracksCrcOffset = -1;
    let tracksCrcRelStart = -1;
    let tracksCrcRelEnd = -1;

    let p = 0;
    while (p < u8.length) {
      const idV = readVint(u8, p, u8.length, false);
      if (!idV) break;
      const szV = readVint(u8, p + idV.len, u8.length, true);
      if (!szV || szV.unknown) break;
      const dStart = p + idV.len + szV.len;
      const dEnd = Math.min(u8.length, dStart + szV.value);
      const len = dEnd - dStart;

      if (idV.value === 0xbf && len === 4) {
        tracksCrcOffset = tracksHdr.dataStart + dStart;
        tracksCrcRelStart = p;
        tracksCrcRelEnd = dEnd;
      } else if (idV.value === 0xae) { // TrackEntry
        tracks.push(parseTrackEntry(u8, dStart, dEnd, tracksHdr.dataStart));
      }
      p = dEnd;
    }

    const audioTracks = tracks.filter((t) => t.trackType === 2).map((t, idx) => ({ ...t, idx }));
    const subtitleTracks = tracks.filter((t) => t.trackType === 17).map((t, idx) => ({ ...t, idx }));

    return {
      tracksDataStart: tracksHdr.dataStart,
      tracksBytes: u8,
      tracksCrc: tracksCrcOffset >= 0 ? { offset: tracksCrcOffset, relStart: tracksCrcRelStart, relEnd: tracksCrcRelEnd } : null,
      audioTracks,
      subtitleTracks,
      allTracks: tracks,
    };
  };

  /**
   * 检查给定目标默认轨索引（-1 表示无默认）是否可以原地改写 FlagDefault。
   * 返回 { ok, reason, changes }。
   */
  const planDefaultPatch = (parsed, { defaultAudio, defaultSub }) => {
    const changes = [];
    const checkGroup = (group, targetIdx, label) => {
      if (targetIdx === undefined || targetIdx === null) return null;
      for (const tr of group) {
        const want = tr.idx === targetIdx ? 1 : 0;
        const cur = tr.flagDefault ? 1 : 0;
        if (want === cur) continue;
        if (!tr.hasFlagDefault || tr.flagDefaultOffset < 0 || tr.flagDefaultSize < 1) {
          return `${label} #${tr.idx}（${tr.name || tr.lang}）未包含显式 FlagDefault 字段，无法原地改写（请改用「FFmpeg 转封装 + 直接落盘」）`;
        }
        changes.push({ track: tr, want });
      }
      return null;
    };

    const errA = checkGroup(parsed.audioTracks, defaultAudio, '音轨');
    if (errA) return { ok: false, reason: errA, changes: [] };
    const errS = checkGroup(parsed.subtitleTracks, defaultSub, '字幕轨');
    if (errS) return { ok: false, reason: errS, changes: [] };
    return { ok: true, reason: '', changes };
  };

  // 计算排除 CRC-32 元素本身之后的区间 CRC-32（Matroska 规范）
  const computeCrcExcluding = (u8, rangeStart, rangeEnd, crcRelStart, crcRelEnd) => {
    let c = 0xffffffff;
    for (let i = rangeStart; i < rangeEnd; i++) {
      if (i >= crcRelStart && i < crcRelEnd) continue;
      c = CRC_TABLE[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  };

  const uint32LEBytes = (val) => {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, val >>> 0, true);
    return b;
  };

  const encodeFlagValue = (want, size) => {
    const b = new Uint8Array(size);
    b[size - 1] = want ? 1 : 0;
    return b;
  };

  /**
   * 通过可写 FileSystemFileHandle 原地翻转 FlagDefault 并同步更新受影响的 CRC-32。
   */
  const applyDefaultPatch = async (fileHandle, parsed, { defaultAudio, defaultSub }) => {
    const plan = planDefaultPatch(parsed, { defaultAudio, defaultSub });
    if (!plan.ok) throw new Error(plan.reason);
    if (!plan.changes.length) return { changed: 0, crcUpdated: 0 };

    // 在内存副本里先打好补丁，便于精确重算 CRC-32
    const copy = new Uint8Array(parsed.tracksBytes);
    const writes = [];
    const touchedEntries = new Set();

    for (const ch of plan.changes) {
      const tr = ch.track;
      const bytes = encodeFlagValue(ch.want, tr.flagDefaultSize);
      copy.set(bytes, tr.flagDefaultRelOffset);
      writes.push({ position: tr.flagDefaultOffset, data: bytes });
      touchedEntries.add(tr);
    }

    let crcUpdated = 0;
    for (const tr of touchedEntries) {
      if (tr.crcOffset >= 0 && tr.crcRelStart >= 0) {
        const crc = computeCrcExcluding(copy, tr.entryStart, tr.entryEnd, tr.crcRelStart, tr.crcRelEnd);
        const bytes = uint32LEBytes(crc);
        copy.set(bytes, tr.crcOffset - parsed.tracksDataStart);
        writes.push({ position: tr.crcOffset, data: bytes });
        crcUpdated += 1;
      }
    }

    if (parsed.tracksCrc) {
      const tc = parsed.tracksCrc;
      const crc = computeCrcExcluding(copy, 0, copy.length, tc.relStart, tc.relEnd);
      const bytes = uint32LEBytes(crc);
      writes.push({ position: tc.offset, data: bytes });
      crcUpdated += 1;
    }

    const perm = await fileHandle.queryPermission({ mode: 'readwrite' });
    if (perm !== 'granted') {
      const req = await fileHandle.requestPermission({ mode: 'readwrite' });
      if (req !== 'granted') throw new Error('未授予文件写入权限');
    }

    const writable = await fileHandle.createWritable({ keepExistingData: true });
    try {
      for (const w of writes) {
        await writable.write({ type: 'write', position: w.position, data: w.data });
      }
      await writable.close();
    } catch (e) {
      await writable.abort().catch(() => {});
      throw e;
    }

    return { changed: plan.changes.length, crcUpdated };
  };

  window.MpMkvPatch = {
    inspectMkv,
    planDefaultPatch,
    applyDefaultPatch,
    // 导出内部纯函数便于校验
    _test: { crc32Range, computeCrcExcluding, readVint },
  };
})();
