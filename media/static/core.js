/* 公共层：FFmpeg wasm 引擎、线程代理、队列、媒体探测、格式能力表、Toast、共享文件接力。
   挂在 window.MpCore，所有页面与组件从这里解构使用。 */
(function () {
  'use strict';

  const { reactive, ref } = Vue;

  const WORKER_URL = 'static/wasm/ffmpeg-worker.js';
  const STALL_MS = 45000;

  // ===== 1. 工具函数 =====
  const pad2 = (n) => (n < 10 ? '0' + n : '' + n);
  const formatBytes = (b) => {
    if (!b || b < 0) return '0 B';
    if (b < 1024) return b + ' B';
    if (b < 1048576) return (b / 1024).toFixed(1) + ' KB';
    if (b < 1073741824) return (b / 1048576).toFixed(2) + ' MB';
    return (b / 1073741824).toFixed(2) + ' GB';
  };
  const formatTime = (sec) => {
    if (sec == null || !isFinite(sec) || sec < 0) return '0:00';
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    const sStr = s < 10 ? '0' + s.toFixed(2) : s.toFixed(2);
    return h > 0 ? `${h}:${pad2(m)}:${sStr}` : `${m}:${sStr}`;
  };
  const formatTimeShort = (sec) => {
    if (sec == null || !isFinite(sec) || sec < 0) return '0:00';
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = Math.floor(sec % 60);
    return h > 0 ? `${h}:${pad2(m)}:${pad2(s)}` : `${m}:${pad2(s)}`;
  };
  const formatDuration = (sec) => {
    if (sec == null || !isFinite(sec) || sec < 0) return '00:00:00';
    const total = Math.floor(Number(sec));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    return `${pad2(h)}:${pad2(m)}:${pad2(s)}`;
  };
  const sanitizeName = (name) =>
    String(name || 'file').replace(/['"`\\/:*?\r\n<>|]/g, '_');
  const dedupFiles = (existingItems, newFiles) => {
    const seen = new Set((existingItems || []).map((it) => {
      const f = it && it.file ? it.file : it;
      return f ? `${f.name}|${f.size}|${f.lastModified || 0}` : '';
    }));
    const unique = [];
    let skipped = 0;
    for (const f of newFiles || []) {
      if (!f) continue;
      const key = `${f.name}|${f.size}|${f.lastModified || 0}`;
      if (seen.has(key)) { skipped++; continue; }
      seen.add(key);
      unique.push(f);
    }
    return { unique, skipped };
  };
  const baseNameOf = (name) => {
    const s = String(name || 'output');
    const idx = s.lastIndexOf('.');
    return idx > 0 ? s.slice(0, idx) : s;
  };
  const extOf = (name) => {
    const s = String(name || '');
    const idx = s.lastIndexOf('.');
    return idx >= 0 ? s.slice(idx + 1).toLowerCase() : '';
  };

  // ===== 1.5. 零依赖 ZIP 打包（STORE 无压缩，支持 UTF-8 文件名） =====
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      t[i] = c >>> 0;
    }
    return t;
  })();
  const crc32 = (u8) => {
    let c = 0xffffffff;
    for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const createZipBlob = (entries) => {
    const enc = new TextEncoder();
    const localParts = [];
    const centralParts = [];
    const usedNames = new Set();
    let offset = 0;

    for (const ent of entries) {
      let rawName = String(ent.name || 'file');
      if (usedNames.has(rawName)) {
        const dot = rawName.lastIndexOf('.');
        const base = dot > 0 ? rawName.slice(0, dot) : rawName;
        const ext = dot > 0 ? rawName.slice(dot) : '';
        let n = 2;
        while (usedNames.has(`${base}_${n}${ext}`)) n++;
        rawName = `${base}_${n}${ext}`;
      }
      usedNames.add(rawName);

      const nameBytes = enc.encode(rawName);
      const data = ent.data instanceof Uint8Array ? ent.data : new Uint8Array(ent.data);
      const crc = crc32(data);
      const size = data.length;

      // Local File Header (30 bytes + name)
      const lfh = new ArrayBuffer(30);
      const lv = new DataView(lfh);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);     // version needed
      lv.setUint16(6, 0x0800, true); // UTF-8 flag
      lv.setUint16(8, 0, true);      // method 0 = STORE
      lv.setUint16(10, 0, true);     // mod time
      lv.setUint16(12, 0x5421, true);// mod date
      lv.setUint32(14, crc, true);
      lv.setUint32(18, size, true);
      lv.setUint32(22, size, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);

      localParts.push(lfh, nameBytes, data);

      // Central Directory Header (46 bytes + name)
      const cdh = new ArrayBuffer(46);
      const cv = new DataView(cdh);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, 0, true);
      cv.setUint16(14, 0x5421, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, size, true);
      cv.setUint32(24, size, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);

      centralParts.push(cdh, nameBytes);
      offset += 30 + nameBytes.length + size;
    }

    const centralSize = centralParts.reduce((s, p) => s + (p.byteLength || p.length), 0);
    const eocd = new ArrayBuffer(22);
    const ev = new DataView(eocd);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);

    return new Blob([...localParts, ...centralParts, eocd], { type: 'application/zip' });
  };

  // ===== 2. MIME 与格式能力表 =====
  const MIME_MAP = {
    mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime',
    mkv: 'video/x-matroska', webm: 'video/webm', avi: 'video/x-msvideo',
    flv: 'video/x-flv', ts: 'video/mp2t', mpg: 'video/mpeg', mpeg: 'video/mpeg',
    mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac',
    ogg: 'audio/ogg', opus: 'audio/opus', flac: 'audio/flac',
    wma: 'audio/x-ms-wma', aiff: 'audio/aiff', au: 'audio/basic', amr: 'audio/amr',
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
    webp: 'image/webp', gif: 'image/gif', apng: 'image/apng',
    bmp: 'image/bmp', tif: 'image/tiff', tiff: 'image/tiff',
    ico: 'image/x-icon', avif: 'image/avif', jxl: 'image/jxl',
    tga: 'image/x-tga', qoi: 'image/qoi', ppm: 'image/x-portable-pixmap',
    srt: 'text/plain;charset=utf-8', ass: 'text/plain;charset=utf-8',
    ssa: 'text/plain;charset=utf-8', vtt: 'text/vtt;charset=utf-8',
    mks: 'video/x-matroska',
  };
  const getMime = (ext) => MIME_MAP[String(ext || '').toLowerCase()] || 'application/octet-stream';

  const VIDEO_EXTS = new Set(['mp4', 'mov', 'mkv', 'webm', 'avi', 'flv', 'ts', 'm4v', 'mpg', 'mpeg', '3gp', 'wmv', 'vob', 'y4m', 'h264', 'hevc']);
  const AUDIO_EXTS = new Set(['mp3', 'wav', 'm4a', 'aac', 'ogg', 'opus', 'flac', 'wma', 'aiff', 'aif', 'au', 'amr', 'oga', 'mka']);
  const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'apng', 'bmp', 'tif', 'tiff', 'tga', 'ico', 'avif', 'jxl', 'qoi', 'pcx', 'ppm', 'pgm', 'pbm', 'pam', 'hdr', 'exr', 'dds', 'dpx']);
  const SUB_EXTS = new Set(['srt', 'ass', 'ssa', 'vtt', 'webvtt', 'sub']);

  const detectMediaKind = (file) => {
    if (!file) return 'unknown';
    const ext = extOf(file.name);
    if (IMAGE_EXTS.has(ext)) return 'image';
    if (AUDIO_EXTS.has(ext)) return 'audio';
    if (VIDEO_EXTS.has(ext)) return 'video';
    if (SUB_EXTS.has(ext)) return 'subtitle';
    const t = String(file.type || '').toLowerCase();
    if (t.startsWith('image/')) return 'image';
    if (t.startsWith('audio/')) return 'audio';
    if (t.startsWith('video/')) return 'video';
    return 'unknown';
  };

  // 本构建支持的容器与编码兼容表
  const VIDEO_CONTAINERS = [
    { ext: 'mp4', label: 'MP4 (.mp4)', muxer: 'mp4', codecs: ['h264', 'hevc', 'mpeg4', 'mpeg2video', 'mpeg1video', 'copy'] },
    { ext: 'mov', label: 'MOV (.mov)', muxer: 'mov', codecs: ['h264', 'hevc', 'mpeg4', 'prores', 'dnxhd', 'copy'] },
    { ext: 'mkv', label: 'MKV (.mkv)', muxer: 'matroska', codecs: ['*'] },
    { ext: 'webm', label: 'WebM (.webm)', muxer: 'webm', codecs: ['vp8', 'vp9', 'av1'] },
    { ext: 'avi', label: 'AVI (.avi)', muxer: 'avi', codecs: ['h264', 'mpeg4', 'mpeg2video', 'mpeg1video', 'rawvideo'] },
    { ext: 'flv', label: 'FLV (.flv)', muxer: 'flv', codecs: ['h264', 'flv1'] },
    { ext: 'ts', label: 'MPEG-TS (.ts)', muxer: 'mpegts', codecs: ['h264', 'hevc', 'mpeg2video', 'mpeg1video'] },
  ];

  const AUDIO_TARGETS = [
    { ext: 'mp3', label: 'MP3 (.mp3)', codec: 'libmp3lame', srcCodecs: ['mp3'], lossy: true },
    { ext: 'm4a', label: 'M4A / AAC (.m4a)', codec: 'aac', srcCodecs: ['aac'], lossy: true },
    { ext: 'wav', label: 'WAV PCM (.wav)', codec: 'pcm_s16le', srcCodecs: ['pcm_s16le', 'pcm_s24le', 'pcm_s32le', 'pcm_f32le', 'pcm_u8', 'pcm_alaw', 'pcm_mulaw'], lossy: false },
    { ext: 'flac', label: 'FLAC 无损 (.flac)', codec: 'flac', srcCodecs: ['flac'], lossy: false },
    { ext: 'ogg', label: 'OGG Vorbis (.ogg)', codec: 'libvorbis', srcCodecs: ['vorbis', 'opus'], lossy: true },
    { ext: 'opus', label: 'Opus (.opus)', codec: 'libopus', srcCodecs: ['opus'], lossy: true },
    { ext: 'webm', label: 'WebM Opus (.webm)', codec: 'libopus', srcCodecs: ['opus', 'vorbis'], lossy: true },
    { ext: 'wma', label: 'WMA v2 (.wma)', codec: 'wmav2', srcCodecs: ['wmav1', 'wmav2'], lossy: true },
    { ext: 'aiff', label: 'AIFF (.aiff)', codec: 'pcm_s16be', srcCodecs: ['pcm_s16be', 'pcm_s16le'], lossy: false },
    { ext: 'au', label: 'AU (.au)', codec: 'pcm_s16be', srcCodecs: ['pcm_s16be', 'pcm_mulaw'], lossy: false },
  ];

  // 当前 wasm 构建已补齐 eq / fade / afade / colorchannelmixer / pan / pcm_s32le / ivf
  const MISSING_FILTERS = new Set();
  const OPUS_SAMPLE_RATES = [8000, 12000, 16000, 24000, 48000];
  const hasVideoEncoder = (codec) => !['vp8', 'vp9', 'av1', 'libvpx', 'libvpx-vp9'].includes(String(codec || '').toLowerCase());

  const IMAGE_TARGETS = [
    { ext: 'png', label: 'PNG 无损', lossless: true, animated: false },
    { ext: 'jpg', label: 'JPEG', lossless: false, animated: false },
    { ext: 'webp', label: 'WebP (libwebp)', lossless: true, animated: true },
    { ext: 'gif', label: 'GIF 动图', lossless: false, animated: true },
    { ext: 'apng', label: 'APNG 动图', lossless: true, animated: true },
    { ext: 'bmp', label: 'BMP 位图', lossless: true, animated: false },
    { ext: 'tiff', label: 'TIFF', lossless: true, animated: false },
    { ext: 'tga', label: 'TGA', lossless: true, animated: false },
    { ext: 'qoi', label: 'QOI 无损', lossless: true, animated: false },
    { ext: 'ico', label: 'ICO 图标', lossless: true, animated: false },
  ];

  // 判断某容器在 -c copy 下是否装得下源编码
  const containerAcceptsVideo = (targetExt, srcCodec) => {
    if (!srcCodec) return true;
    const c = srcCodec.toLowerCase();
    const item = VIDEO_CONTAINERS.find((x) => x.ext === targetExt);
    if (!item) return false;
    if (item.codecs.includes('*')) return true;
    return item.codecs.some((k) => c.includes(k));
  };

  const audioCopyTargetForCodec = (srcCodec, srcExt) => {
    if (!srcCodec) return null;
    const c = srcCodec.toLowerCase();
    if (c.includes('amr')) return null; // AMR 只能解码
    if (c === 'mp3') return 'mp3';
    if (c === 'aac') return srcExt === 'aac' ? 'm4a' : 'm4a';
    if (c === 'flac') return 'flac';
    if (c === 'opus') return srcExt === 'webm' ? 'webm' : (srcExt === 'ogg' ? 'ogg' : 'opus');
    if (c === 'vorbis') return srcExt === 'webm' ? 'webm' : 'ogg';
    if (c.startsWith('pcm_')) return srcExt === 'aiff' || srcExt === 'aif' ? 'aiff' : (srcExt === 'au' ? 'au' : 'wav');
    if (c.startsWith('wmav1') || c.startsWith('wmav2')) return 'wma';
    return null;
  };

  const COPY_TRIM_UNSAFE = {
    flac: 'FLAC 时长写在 STREAMINFO 编码器头里，-c copy 裁剪后头信息不更新（虽可触发二次无损重写，但部分播放器仍可能读旧头）',
    webm: 'WebM/Matroska 按簇对齐且时长写在头部，-c copy 裁剪精度差（实测裁 4s 可能出 5.98s）',
    aiff: 'AIFF 容器在 -c copy 裁剪下帧计数不会准确重写',
    au: 'AU 容器在 -c copy 裁剪下头长度不会准确重写',
    wma: 'WMA/ASF 容器在 -c copy 裁剪下索引与时长易错乱',
  };

  // 构建 atempo 滤镜链（FFmpeg atempo 单节点限制 0.5 ~ 2.0）
  const buildAtempoChain = (speed) => {
    let s = Number(speed);
    if (!isFinite(s) || Math.abs(s - 1) < 0.001) return [];
    s = Math.max(0.25, Math.min(4.0, s));
    const parts = [];
    while (s > 2.0 + 1e-6) {
      parts.push('atempo=2.0');
      s /= 2.0;
    }
    while (s < 0.5 - 1e-6) {
      parts.push('atempo=0.5');
      s /= 0.5;
    }
    parts.push('atempo=' + Number(s.toFixed(4)));
    return parts;
  };

  // ===== 3. FFmpeg 日志解析 =====
  const parseDurationSec = (str) => {
    const m = /^(\d+):(\d+):(\d+(?:\.\d+)?)$/.exec(String(str || '').trim());
    if (!m) return 0;
    return parseInt(m[1], 10) * 3600 + parseInt(m[2], 10) * 60 + parseFloat(m[3]);
  };

  // 解析 "448 kb/s" / "1.5 Mb/s" 为 bps，并估算源视频真实码率（用于「保持原画质」与硬编防虚胖）
  const parseBitrateBps = (str) => {
    const m = /([\d.]+)\s*(k|m)?b(?:it)?\/s/i.exec(String(str || ''));
    if (!m) return 0;
    const val = parseFloat(m[1]);
    if (!isFinite(val) || val <= 0) return 0;
    const unit = (m[2] || '').toLowerCase();
    return Math.round(val * (unit === 'm' ? 1_000_000 : (unit === 'k' ? 1_000 : 1)));
  };

  const estimateVideoBitrate = (item) => {
    if (!item || !item.probe) return 0;
    const p = item.probe;
    const vBps = p.video && p.video.bitrate ? parseBitrateBps(p.video.bitrate) : 0;
    if (vBps > 0) return vBps;
    let totalBps = p.bitrate ? parseBitrateBps(p.bitrate) : 0;
    if (!totalBps && item.file && item.file.size > 0 && p.durationSec > 0) {
      totalBps = Math.round((item.file.size * 8) / p.durationSec);
    }
    if (!totalBps) return 0;
    const aBps = (p.audio && p.audio.bitrate) ? parseBitrateBps(p.audio.bitrate) : (p.audio ? 128_000 : 0);
    return Math.max(120_000, totalBps - aBps);
  };

  const parseProbe = (logs) => {
    const lines = Array.isArray(logs) ? logs : String(logs || '').split(/\r?\n/);
    const info = {
      format: '',
      durationSec: 0,
      durationText: '',
      bitrate: '',
      video: null,
      audio: null,
      audioTracks: [],
      subtitles: [],
      subtitleTracks: [],
    };
    let inInput = true;
    let lastStream = null;
    for (const raw of lines) {
      const line = String(raw || '').trim();
      // 兼容含逗号的容器名，如 mov,mp4,m4a,3gp,3g2,mj2 与 matroska,webm
      const mIn = /^(Input|Output) #\d+, (.+?), (?:from|to) '([^']+)':/.exec(line);
      if (mIn) {
        if (mIn[1] === 'Output') { inInput = false; lastStream = null; continue; }
        inInput = true;
        if (!info.format) info.format = mIn[2];
        lastStream = null;
        continue;
      }
      if (!inInput) continue;
      const mDur = /^Duration:\s*([0-9:.]+|N\/A)(?:,\s*start:\s*[^,]+)?(?:,\s*bitrate:\s*(.+))?/.exec(line);
      if (mDur && !info.durationSec) {
        if (mDur[1] && mDur[1] !== 'N/A') {
          info.durationSec = parseDurationSec(mDur[1]);
          info.durationText = mDur[1];
        }
        if (mDur[2]) info.bitrate = mDur[2].trim();
        lastStream = null;
        continue;
      }
      // 兼容轨道号与语言标签：Stream #0:1[0x1](chi): Audio: ...
      const mVid = /^Stream #\d+:(\d+)(?:\[[^\]]*\])?(?:\(([^)]*)\))?: Video:\s*(.+)$/.exec(line);
      if (mVid) {
        if (!info.video) {
          const body = mVid[3];
          const parts = body.split(',').map((s) => s.trim());
          const codec = (parts[0] || '').split(/\s+/)[0];
          let width = 0, height = 0, fps = 0, bitrate = '';
          for (const p of parts) {
            const dim = /\b(\d{2,5})x(\d{2,5})\b/.exec(p);
            if (dim && !width) { width = parseInt(dim[1], 10); height = parseInt(dim[2], 10); }
            const fm = /([\d.]+)\s*fps/.exec(p);
            if (fm && !fps) fps = parseFloat(fm[1]);
            const bm = /(\d+\s*kb\/s)/.exec(p);
            if (bm && !bitrate) bitrate = bm[1];
          }
          info.video = { streamIndex: parseInt(mVid[1], 10), lang: mVid[2] || 'und', codec, width, height, fps, bitrate, raw: body };
          lastStream = info.video;
        } else {
          lastStream = null;
        }
        continue;
      }
      const mAud = /^Stream #\d+:(\d+)(?:\[[^\]]*\])?(?:\(([^)]*)\))?: Audio:\s*(.+)$/.exec(line);
      if (mAud) {
        const body = mAud[3];
        const parts = body.split(',').map((s) => s.trim());
        const codec = (parts[0] || '').split(/\s+/)[0];
        let sampleRate = 0, channels = 0, channelLayout = '', bitrate = '';
        for (const p of parts) {
          const hz = /(\d+)\s*Hz/i.exec(p);
          if (hz && !sampleRate) sampleRate = parseInt(hz[1], 10);
          if (/mono/i.test(p)) { channels = 1; channelLayout = 'mono'; }
          else if (/stereo/i.test(p)) { channels = 2; channelLayout = 'stereo'; }
          else if (/7\.1/i.test(p)) { channels = 8; channelLayout = '7.1'; }
          else if (/5\.1/i.test(p)) { channels = 6; channelLayout = '5.1'; }
          const bm = /(\d+\s*kb\/s)/.exec(p);
          if (bm && !bitrate) bitrate = bm[1];
        }
        const track = {
          idx: info.audioTracks.length,
          streamIndex: parseInt(mAud[1], 10),
          lang: mAud[2] || 'und',
          codec,
          sampleRate,
          channels,
          channelLayout,
          bitrate,
          isDefault: /\(default\)/i.test(body),
          isForced: /\(forced\)/i.test(body),
          title: '',
          raw: body,
        };
        info.audioTracks.push(track);
        if (!info.audio) info.audio = track;
        lastStream = track;
        continue;
      }
      const mSub = /^Stream #\d+:(\d+)(?:\[[^\]]*\])?(?:\(([^)]*)\))?: Subtitle:\s*(.+)$/.exec(line);
      if (mSub) {
        const body = mSub[3];
        const codec = (body.split(',')[0] || '').trim().split(/\s+/)[0];
        const track = {
          idx: info.subtitleTracks.length,
          streamIndex: parseInt(mSub[1], 10),
          lang: mSub[2] || 'und',
          codec,
          isDefault: /\(default\)/i.test(body),
          isForced: /\(forced\)/i.test(body),
          title: '',
          raw: body,
        };
        info.subtitleTracks.push(track);
        info.subtitles.push(body);
        lastStream = track;
        continue;
      }
      // 读取当前轨道的 Metadata title（如「国语配音」「简体中文」）与 NUMBER_OF_FRAMES
      if (lastStream) {
        const mTitle = /^title\s*:\s*(.+)$/i.exec(line);
        if (mTitle && !lastStream.title) {
          lastStream.title = mTitle[1].trim();
        }
        const mNf = /^NUMBER_OF_FRAMES(?:-[a-z]+)?\s*:\s*(\d+)/i.exec(line);
        if (mNf && !lastStream.frameCount) {
          lastStream.frameCount = parseInt(mNf[1], 10) || 0;
        }
      }
    }
    return info;
  };

  // ===== 4. Toast 与日志 =====
  const toasts = reactive([]);
  let toastSeq = 0;
  const toast = (text, type = 'info', duration = 3200) => {
    const id = ++toastSeq;
    toasts.push({ id, text: String(text), type });
    setTimeout(() => {
      const idx = toasts.findIndex((t) => t.id === id);
      if (idx >= 0) toasts.splice(idx, 1);
    }, duration);
  };

  const logHistory = reactive([]);
  const pushLog = (line) => {
    const t = String(line || '');
    if (!t) return;
    if (logHistory.length > 600) logHistory.splice(0, logHistory.length - 500);
    logHistory.push(t);
  };
  const clearLogs = () => { logHistory.splice(0, logHistory.length); };

  // 从 FFmpeg 日志里提取最关键的错误行，便于 Toast 直接显示真实失败原因
  const extractErrorLine = (logs) => {
    const arr = Array.isArray(logs) ? logs : String(logs || '').split(/\r?\n/);
    const errRe = /(filter not found|no such filter|error opening|error initializing|invalid argument|unknown encoder|unknown decoder|nothing was written|matches no streams|conversion failed|not found|failed|cannot|unable|abort|out of memory)/i;
    for (let i = arr.length - 1; i >= 0; i--) {
      const s = String(arr[i] || '').trim();
      if (!s || /^\[(pthread|thread|worker|env|wasm)\]/i.test(s)) continue;
      if (/^size=\s*0kB/i.test(s) || /^conversion failed!?$/i.test(s)) continue;
      if (errRe.test(s)) return s.length > 120 ? s.slice(0, 120) + '…' : s;
    }
    for (let i = arr.length - 1; i >= 0; i--) {
      const s = String(arr[i] || '').trim();
      if (!s || /^\[(pthread|thread|worker|env|wasm)\]/i.test(s)) continue;
      return s.length > 120 ? s.slice(0, 120) + '…' : s;
    }
    return '';
  };

  // 清洗 FFmpeg 日志：去掉线程心跳/wasm诊断、Metadata 键值对、无用提示，并折叠连续进度行
  const filterCleanLogs = (lines) => {
    const out = [];
    let inMeta = false;
    for (let i = 0; i < (lines || []).length; i++) {
      const line = String(lines[i] || '');
      const trimmed = line.trim();
      if (!trimmed) continue;

      // 1. 过滤底层 worker/pthread/env/wasm 诊断（保留含 error/failed/rejection 的行）
      if (/^\[(pthread|thread|worker|env|wasm)\]/i.test(trimmed)) {
        if (!/(error|failed|rejection|失败|报错)/i.test(trimmed)) continue;
      }
      if (/^(Press \[q\] to stop|At least one output file must be specified)/i.test(trimmed)) continue;

      // 2. 过滤 Metadata / Side data 块
      if (/^(Metadata|Side data):$/i.test(trimmed)) {
        inMeta = true;
        continue;
      }
      if (inMeta) {
        if (/^(Duration:|Stream #|Input #|Output #|Stream mapping:|\[)/.test(trimmed)) {
          inMeta = false;
        } else if (/^\s{2,}/.test(line) && /:/.test(trimmed)) {
          continue;
        } else {
          inMeta = false;
        }
      }

      // 3. 折叠连续的 frame=/size= 进度刷屏行，只保留最后一行
      const isProg = /^(frame=|size=)\s*\d+/.test(trimmed);
      if (isProg && out.length && /^(frame=|size=)\s*\d+/.test(out[out.length - 1].trim())) {
        out[out.length - 1] = line;
        continue;
      }

      out.push(line);
    }
    return out;
  };

  // 监听子 worker 诊断频道
  try {
    const diagCh = new BroadcastChannel('ffmpeg-wasm-diag');
    diagCh.onmessage = (ev) => {
      if (ev && ev.data && ev.data.text) pushLog(ev.data.text);
    };
  } catch (e) {}

  // ===== 5. Worker 管理与线程代理 =====
  const engineState = reactive({
    status: 'idle', // idle | loading | ready | error
    sab: typeof SharedArrayBuffer !== 'undefined',
    isolated: !!window.crossOriginIsolated,
    wasmPlain: 0,
    wasmWire: 0,
    wasmGz: false,
    error: '',
    coiStatus: window.__coiStatus || '',
  });

  const workerThreads = new WeakMap();
  const activeContainers = new Set();
  let reuseWorker = null;
  let reuseBusy = false;
  let reuseDisabled = false;
  let compiledWasmModule = null;
  let cachedWasmMeta = null;
  let canCloneWasmModule = true;
  let taskSeq = 0;

  const saveWasmCache = (m) => {
    if (m.module && typeof WebAssembly !== 'undefined' && m.module instanceof WebAssembly.Module) {
      compiledWasmModule = m.module;
    }
    if (m.wasm) {
      cachedWasmMeta = {
        plain: m.wasm.plain || 0,
        wire: m.wasm.wire || 0,
        gz: !!m.wasm.gz,
      };
      engineState.wasmPlain = cachedWasmMeta.plain;
      engineState.wasmWire = cachedWasmMeta.wire;
      engineState.wasmGz = cachedWasmMeta.gz;
    }
  };

  const postWithWasm = (w, msg, transfer = []) => {
    if (canCloneWasmModule && compiledWasmModule) {
      try {
        w.postMessage({ ...msg, wasmModule: compiledWasmModule, wasmMeta: cachedWasmMeta || undefined }, transfer);
        return;
      } catch (e) {
        if (e && e.name === 'DataCloneError') {
          canCloneWasmModule = false;
        } else {
          throw e;
        }
      }
    }
    w.postMessage(msg, transfer);
  };

  const terminateThreadsFor = (container) => {
    const map = container ? workerThreads.get(container) : null;
    if (map) {
      map.forEach((tw) => {
        try { tw.terminate(); } catch (e) {}
      });
      map.clear();
      workerThreads.delete(container);
    }
    if (container) activeContainers.delete(container);
  };

  const terminateAllThreads = () => {
    Array.from(activeContainers).forEach((c) => terminateThreadsFor(c));
  };

  const handleThreadMsg = (container, m) => {
    if (m.__thread === 'new') {
      let tw;
      try {
        tw = new Worker(WORKER_URL + '#em-pthread', { name: 'em-pthread' });
      } catch (e) {
        container.postMessage({ __thread: 'error', tid: m.tid, message: '创建线程 worker 失败: ' + e });
        return;
      }
      let map = workerThreads.get(container);
      if (!map) {
        map = new Map();
        workerThreads.set(container, map);
        activeContainers.add(container);
      }
      map.set(m.tid, tw);
      tw.onmessage = (ev) => {
        try { container.postMessage({ __thread: 'from', tid: m.tid, msg: ev.data }); } catch (e) {}
      };
      tw.onerror = (e) => {
        try {
          container.postMessage({
            __thread: 'error',
            tid: m.tid,
            message: (e && (e.message || e.error)) || 'thread worker error',
          });
        } catch (err) {}
      };
      return;
    }
    if (m.__thread === 'to') {
      const map = workerThreads.get(container);
      const rec = map && map.get(m.tid);
      if (rec) {
        try { rec.postMessage(m.msg); } catch (e) {}
      }
      return;
    }
    if (m.__thread === 'terminate') {
      const map = workerThreads.get(container);
      const rec = map && map.get(m.tid);
      if (rec) {
        try { rec.terminate(); } catch (e) {}
        map.delete(m.tid);
      }
    }
  };

  const ensureReuseWorker = () => {
    if (reuseWorker) return reuseWorker;
    reuseWorker = new Worker(WORKER_URL);
    return reuseWorker;
  };

  const ping = () => new Promise((resolve, reject) => {
    if (engineState.status === 'ready') return resolve(engineState);
    engineState.status = 'loading';
    engineState.error = '';
    const w = ensureReuseWorker();
    const id = ++taskSeq;
    const onMsg = (ev) => {
      const m = ev.data || {};
      if (m.__thread) { handleThreadMsg(w, m); return; }
      if (m.type === 'wasm-module') { saveWasmCache(m); return; }
      if (m.id !== id) return;
      if (m.type === 'pong') {
        w.removeEventListener('message', onMsg);
        engineState.status = 'ready';
        engineState.sab = !!m.sab;
        saveWasmCache(m);
        // 模块已缓存在主线程后，释放预热专用 Worker，避免空占 64MB+ wasm 堆
        if (compiledWasmModule && !reuseBusy && w === reuseWorker) {
          try { w.terminate(); } catch (e) {}
          reuseWorker = null;
        }
        resolve(engineState);
      } else if (m.type === 'error') {
        w.removeEventListener('message', onMsg);
        engineState.status = 'error';
        engineState.error = m.message || '引擎初始化失败';
        reject(new Error(engineState.error));
      }
    };
    w.addEventListener('message', onMsg);
    w.postMessage({ id, type: 'ping' });
  });

  // 仅探测/无写盘命令适合 keepAlive
  const isReuseSafe = (args) => {
    if (reuseDisabled || !Array.isArray(args)) return false;
    const hasNull = args.includes('null') && args.includes('-');
    const hasOut = args.some((a) => String(a).startsWith('/output/'));
    return hasNull && !hasOut;
  };

  const readFileBuffer = async (file) => {
    if (file instanceof ArrayBuffer) return file.slice(0);
    if (file && typeof file.arrayBuffer === 'function') return await file.arrayBuffer();
    if (file && file.data instanceof ArrayBuffer) return file.data.slice(0);
    throw new Error('无法读取文件字节');
  };

  // ===== 5.5 OPFS + PROXYFS 流式输出接收端（零 MEMFS 占用） =====
  const PROXY_HDR_BYTES = 24;
  const PROXY_CHUNK = 4 * 1024 * 1024;
  const OPFS_TMP_DIR = 'mp-proxy-out';
  let opfsCleanedOnce = false;

  const getProxyOutDir = async () => {
    if (typeof SharedArrayBuffer === 'undefined' || !navigator.storage
        || typeof navigator.storage.getDirectory !== 'function'
        || typeof FileSystemFileHandle === 'undefined'
        || typeof FileSystemFileHandle.prototype.createWritable !== 'function') {
      return null;
    }
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle(OPFS_TMP_DIR, { create: true });
    if (!opfsCleanedOnce) {
      opfsCleanedOnce = true;
      try {
        for await (const [name] of dir.entries()) {
          await dir.removeEntry(name).catch(() => {});
        }
      } catch (e) {}
    }
    return dir;
  };

  const createProxySink = async (outputs, jobId, outputHandles = null) => {
    if (!outputs || !outputs.length) return null;
    if (typeof SharedArrayBuffer === 'undefined'
        || typeof FileSystemFileHandle === 'undefined'
        || typeof FileSystemFileHandle.prototype.createWritable !== 'function') {
      return null;
    }

    const customHandles = Array.isArray(outputHandles) ? outputHandles : [];
    const needOpfs = outputs.some((_, i) => !customHandles[i]);
    let dir = null;
    if (needOpfs) {
      try { dir = await getProxyOutDir(); } catch (e) { return null; }
      if (!dir) return null;
    }

    const handles = [];
    const tempNames = [];
    const writables = new Array(outputs.length).fill(null);
    try {
      for (let i = 0; i < outputs.length; i++) {
        if (customHandles[i]) {
          handles.push(customHandles[i]);
        } else {
          const base = (outputs[i].split('/').pop() || `out_${i}.bin`).replace(/[^\w.\-]/g, '_');
          const tmpName = `j${jobId}_${i}_${base}`;
          const fh = await dir.getFileHandle(tmpName, { create: true });
          handles.push(fh);
          tempNames.push(tmpName);
        }
      }
    } catch (e) {
      if (dir) {
        for (const n of tempNames) { await dir.removeEntry(n).catch(() => {}); }
      }
      return null;
    }

    const cmdBuf = new SharedArrayBuffer(PROXY_HDR_BYTES + PROXY_CHUNK);
    const statusBuf = new SharedArrayBuffer(8);
    const cmd = new Int32Array(cmdBuf);
    const st = new Int32Array(statusBuf);
    let stopped = false;
    let lastSeq = 0;
    let lastSinkError = '';

    const pumpPromise = (async () => {
      while (!stopped) {
        const cur = Atomics.load(cmd, 0);
        if (cur <= lastSeq) {
          if (typeof Atomics.waitAsync === 'function') {
            const w = Atomics.waitAsync(cmd, 0, cur, 100);
            if (w && w.async) await w.value;
          } else {
            await new Promise((r) => setTimeout(r, 4));
          }
          continue;
        }
        lastSeq = cur;
        const op = cmd[1];
        const len = cmd[2];
        const pathId = cmd[3];
        const pos = (cmd[5] >>> 0) * 4294967296 + (cmd[4] >>> 0);
        let errCode = 0;
        try {
          const fh = handles[pathId];
          if (!fh) throw new Error('invalid pathId');
          if (op === 1) {
            if (writables[pathId]) await writables[pathId].abort().catch(() => {});
            writables[pathId] = await fh.createWritable({ keepExistingData: false });
          } else if (op === 2) {
            const wr = writables[pathId];
            if (!wr) throw new Error('not opened');
            const chunk = new Uint8Array(len);
            chunk.set(new Uint8Array(cmdBuf, PROXY_HDR_BYTES, len));
            await wr.write({ type: 'write', position: pos, data: chunk });
          } else if (op === 3) {
            const wr = writables[pathId];
            writables[pathId] = null;
            if (wr) await wr.close();
          } else if (op === 4) {
            const wr = writables[pathId];
            if (wr) await wr.truncate(pos);
          }
        } catch (e) {
          errCode = 1;
          lastSinkError = (e && (e.message || e)) || String(e);
          pushLog(`[proxyfs] op=${op} 落盘异常：${lastSinkError}`);
        }
        Atomics.store(st, 1, errCode);
        Atomics.store(st, 0, cur);
        Atomics.notify(st, 0);
      }
    })();

    const finalize = async (resultOutputs) => {
      stopped = true;
      await pumpPromise.catch(() => {});
      for (let i = 0; i < writables.length; i++) {
        if (writables[i]) {
          try { await writables[i].close(); } catch (e) {}
          writables[i] = null;
        }
      }
      for (const out of resultOutputs || []) {
        if (!out || !out.streamed) continue;
        const idx = outputs.indexOf(out.path);
        if (idx >= 0 && handles[idx]) {
          const file = await handles[idx].getFile();
          out.file = file;
          out.size = file.size;
        }
      }
    };

    const cleanup = async () => {
      stopped = true;
      await pumpPromise.catch(() => {});
      for (let i = 0; i < writables.length; i++) {
        if (writables[i]) {
          try { await writables[i].abort(); } catch (e) {}
          writables[i] = null;
        }
      }
      if (dir) {
        for (const n of tempNames) {
          await dir.removeEntry(n).catch(() => {});
        }
      }
    };

    return { sink: { cmdBuf, statusBuf }, finalize, cleanup };
  };

  const activeAborts = new Set();
  let batchCancelFlag = false;

  const runOnce = async (opts) => {
    const {
      files = [],
      args = [],
      outputs = [],
      joinInputs = false,
      fixDuration = false,
      keepAlive = false,
      stallMs = STALL_MS,
      silentLog = false,
      onLog = null,
    } = opts;

    const validFiles = files.filter(Boolean);
    const canWorkerFS = !joinInputs && validFiles.length > 0
      && validFiles.every((f) => typeof f.slice === 'function');

    const prepared = [];
    if (canWorkerFS) {
      for (let i = 0; i < validFiles.length; i++) {
        const f = validFiles[i];
        prepared.push({ name: f.name || `file_${i + 1}`, file: f });
      }
    } else {
      for (let i = 0; i < validFiles.length; i++) {
        const f = validFiles[i];
        const buf = await readFileBuffer(f);
        prepared.push({ name: f.name || `file_${i + 1}`, data: buf });
      }
    }

    const useReuse = keepAlive && !reuseBusy && isReuseSafe(args);
    const outHandles = opts.outputHandles || (opts.outputHandle ? [opts.outputHandle] : null);
    const canProxyOut = (!!opts.streamOutputs || !!outHandles) && !useReuse && !fixDuration && outputs.length > 0;
    const proxySink = canProxyOut ? await createProxySink(outputs, taskSeq + 1, outHandles) : null;

    const execOnWorker = (w, isNewWorker) => new Promise((resolve, reject) => {
      const id = ++taskSeq;
      const logs = [];
      const t0 = performance.now();
      let settled = false;
      let timer = null;

      const resetStall = () => {
        if (timer) clearTimeout(timer);
        if (stallMs > 0) {
          timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            cleanup();
            if (proxySink) proxySink.cleanup();
            try { w.terminate(); } catch (e) {}
            if (w === reuseWorker) reuseWorker = null;
            terminateThreadsFor(w);
            reject(new Error(`任务超过 ${Math.round(stallMs / 1000)}s 无日志响应，已中止`));
          }, stallMs);
        }
      };

      const cleanup = () => {
        if (timer) clearTimeout(timer);
        w.removeEventListener('message', onMsg);
        w.removeEventListener('error', onErr);
        activeAborts.delete(abortFn);
        if (!isNewWorker) reuseBusy = false;
      };

      const abortFn = () => {
        if (settled) return;
        settled = true;
        cleanup();
        if (proxySink) proxySink.cleanup();
        try { w.terminate(); } catch (e) {}
        if (w === reuseWorker) reuseWorker = null;
        terminateThreadsFor(w);
        reject(new Error('用户已取消任务'));
      };
      activeAborts.add(abortFn);
      if (!isNewWorker) reuseBusy = true;

      const onErr = (e) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (proxySink) proxySink.cleanup();
        if (isNewWorker) { try { w.terminate(); } catch (_) {} }
        else { try { w.terminate(); } catch (_) {} reuseWorker = null; }
        terminateThreadsFor(w);
        reject(new Error((e && e.message) || 'Worker 运行异常'));
      };

      const onMsg = async (ev) => {
        const m = ev.data || {};
        if (m.__thread) { handleThreadMsg(w, m); return; }
        if (m.type === 'wasm-module') { saveWasmCache(m); return; }
        if (m.id !== id) return;
        resetStall();
        if (m.type === 'log') {
          logs.push(m.text);
          if (!silentLog) pushLog(m.text);
          if (onLog) onLog(m.text);
          return;
        }
        if (m.type === 'error') {
          settled = true;
          cleanup();
          if (proxySink) await proxySink.cleanup();
          if (isNewWorker) { try { w.terminate(); } catch (_) {} }
          terminateThreadsFor(w);
          const err = new Error(m.message || 'FFmpeg 执行失败');
          err.reuseFailed = !!m.reuseFailed;
          err.logs = logs;
          reject(err);
          return;
        }
        if (m.type === 'done') {
          settled = true;
          cleanup();
          if (isNewWorker) { try { w.terminate(); } catch (_) {} }
          terminateThreadsFor(w);
          const resOutputs = m.outputs || [];
          if (proxySink) await proxySink.finalize(resOutputs);
          resolve({
            exitCode: m.exitCode ?? 0,
            outputs: resOutputs,
            needFixDuration: m.needFixDuration || [],
            logs,
            elapsedMs: Math.round(performance.now() - t0),
          });
        }
      };

      w.addEventListener('message', onMsg);
      w.addEventListener('error', onErr);
      resetStall();

      const transfer = canWorkerFS ? [] : prepared.map((p) => p.data);
      postWithWasm(w, {
        id,
        type: 'run',
        args,
        files: prepared,
        useWorkerFS: canWorkerFS,
        streamOutputs: !!proxySink,
        sink: proxySink ? proxySink.sink : undefined,
        joinInputs: !!joinInputs,
        outputs,
        fixDuration: !!fixDuration,
        keepAlive: !!useReuse,
      }, transfer);
    });

    if (useReuse) {
      try {
        return await execOnWorker(ensureReuseWorker(), false);
      } catch (e) {
        if (e && e.reuseFailed) {
          reuseDisabled = true;
          try { if (reuseWorker) reuseWorker.terminate(); } catch (_) {}
          reuseWorker = null;
          // 降级：在全新 worker 上跑一次（仍优先走 WORKERFS，补齐 error / 超时 / 取消保护）
          const freshPrepared = [];
          if (canWorkerFS) {
            for (let i = 0; i < validFiles.length; i++) {
              freshPrepared.push({ name: validFiles[i].name || `file_${i + 1}`, file: validFiles[i] });
            }
          } else {
            for (let i = 0; i < validFiles.length; i++) {
              const buf = await readFileBuffer(validFiles[i]);
              freshPrepared.push({ name: validFiles[i].name || `file_${i + 1}`, data: buf });
            }
          }
          const w2 = new Worker(WORKER_URL);
          return await new Promise((resolve, reject) => {
            const id = ++taskSeq;
            const logs = [];
            const t0 = performance.now();
            let settled = false;
            let timer = null;
            const cleanup2 = () => {
              if (timer) clearTimeout(timer);
              w2.removeEventListener('message', onMsg2);
              w2.removeEventListener('error', onErr2);
              activeAborts.delete(abort2);
            };
            const resetStall2 = () => {
              if (timer) clearTimeout(timer);
              if (stallMs > 0) {
                timer = setTimeout(() => {
                  if (settled) return;
                  settled = true;
                  cleanup2();
                  try { w2.terminate(); } catch (_) {}
                  terminateThreadsFor(w2);
                  reject(new Error(`降级任务超过 ${Math.round(stallMs / 1000)}s 无响应，已中止`));
                }, stallMs);
              }
            };
            const abort2 = () => {
              if (settled) return;
              settled = true;
              cleanup2();
              try { w2.terminate(); } catch (_) {}
              terminateThreadsFor(w2);
              reject(new Error('用户已取消任务'));
            };
            const onErr2 = (errEv) => {
              if (settled) return;
              settled = true;
              cleanup2();
              try { w2.terminate(); } catch (_) {}
              terminateThreadsFor(w2);
              reject(new Error((errEv && errEv.message) || '降级 Worker 运行异常'));
            };
            const onMsg2 = (ev) => {
              const m = ev.data || {};
              if (m.__thread) { handleThreadMsg(w2, m); return; }
              if (m.type === 'wasm-module') { saveWasmCache(m); return; }
              if (m.id !== id) return;
              resetStall2();
              if (m.type === 'log') {
                logs.push(m.text);
                if (!silentLog) pushLog(m.text);
                if (onLog) onLog(m.text);
              } else if (m.type === 'error') {
                settled = true;
                cleanup2();
                try { w2.terminate(); } catch (_) {}
                terminateThreadsFor(w2);
                const err = new Error(m.message || 'FFmpeg 执行失败');
                err.logs = logs;
                reject(err);
              } else if (m.type === 'done') {
                settled = true;
                cleanup2();
                try { w2.terminate(); } catch (_) {}
                terminateThreadsFor(w2);
                resolve({ exitCode: m.exitCode ?? 0, outputs: m.outputs || [], needFixDuration: [], logs, elapsedMs: Math.round(performance.now() - t0) });
              }
            };
            w2.addEventListener('message', onMsg2);
            w2.addEventListener('error', onErr2);
            activeAborts.add(abort2);
            resetStall2();
            const xfer = canWorkerFS ? [] : freshPrepared.map((p) => p.data);
            postWithWasm(w2, { id, type: 'run', args, files: freshPrepared, useWorkerFS: canWorkerFS, outputs }, xfer);
          });
        }
        throw e;
      }
    }

    const res = await execOnWorker(new Worker(WORKER_URL), true);

    // 若需要修正 FLAC STREAMINFO 时长，再起一个专用 worker 补跑
    if (res.exitCode === 0 && res.needFixDuration && res.needFixDuration.length > 0 && res.outputs.length > 0) {
      pushLog('[fixDuration] 正在重写无损流时长元数据...');
      const fixW = new Worker(WORKER_URL);
      try {
        const fixRes = await new Promise((resolve, reject) => {
          const fid = ++taskSeq;
          const outBuffers = res.outputs.map((o) => o.data).filter(Boolean);
          if (outBuffers.length !== res.outputs.length) {
            resolve({ outputs: [] });
            return;
          }
          let settled = false;
          let timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            try { fixW.terminate(); } catch (_) {}
            terminateThreadsFor(fixW);
            reject(new Error('FLAC 时长重写超时'));
          }, Math.max(45000, stallMs));
          const cleanupFix = () => {
            clearTimeout(timer);
            activeAborts.delete(abortFix);
          };
          const abortFix = () => {
            if (settled) return;
            settled = true;
            cleanupFix();
            try { fixW.terminate(); } catch (_) {}
            terminateThreadsFor(fixW);
            reject(new Error('用户已取消任务'));
          };
          activeAborts.add(abortFix);
          fixW.onerror = (errEv) => {
            if (settled) return;
            settled = true;
            cleanupFix();
            try { fixW.terminate(); } catch (_) {}
            terminateThreadsFor(fixW);
            reject(new Error((errEv && errEv.message) || 'FLAC 时长重写异常'));
          };
          fixW.onmessage = (ev) => {
            const m = ev.data || {};
            if (m.__thread) { handleThreadMsg(fixW, m); return; }
            if (m.type === 'wasm-module') { saveWasmCache(m); return; }
            if (m.id !== fid) return;
            if (m.type === 'log') pushLog(m.text);
            else if (m.type === 'error') {
              settled = true;
              cleanupFix();
              try { fixW.terminate(); } catch (_) {}
              terminateThreadsFor(fixW);
              reject(new Error(m.message));
            } else if (m.type === 'done') {
              settled = true;
              cleanupFix();
              try { fixW.terminate(); } catch (_) {}
              terminateThreadsFor(fixW);
              resolve(m);
            }
          };
          postWithWasm(fixW, {
            id: fid,
            type: 'run',
            fixDurationOnly: true,
            files: [],
            outputs: res.outputs.map((o) => o.path),
            outputsData: outBuffers.map((b, idx) => ({ name: 'out_' + idx, data: b })),
          }, outBuffers);
        });
        if (fixRes.outputs && fixRes.outputs.length) {
          fixRes.outputs.forEach((fo) => {
            const target = res.outputs.find((o) => o.path === fo.path);
            if (target) { target.data = fo.data; target.size = fo.size; }
          });
        } else {
          pushLog('[fixDuration] 未生成重写产物，保留原始输出');
        }
      } catch (fixErr) {
        pushLog('[fixDuration] 重写失败（保留原始输出）：' + ((fixErr && fixErr.message) || fixErr));
      }
    }

    return res;
  };

  // ===== 6. 任务队列与并发批处理 =====
  const queueState = reactive({
    running: false,
    current: 0,
    total: 0,
    label: '',
  });
  let queueChain = Promise.resolve();
  let activeQueueTasks = 0;

  const resetQueueIfIdle = () => {
    if (activeQueueTasks <= 0 && queueState.current >= queueState.total) {
      queueState.running = false;
      queueState.current = 0;
      queueState.total = 0;
      queueState.label = '';
    }
  };

  const enqueue = (label, fn) => {
    queueState.total += 1;
    const p = queueChain.then(async () => {
      activeQueueTasks += 1;
      queueState.running = true;
      queueState.current += 1;
      queueState.label = label || '处理中';
      try {
        return await fn();
      } finally {
        activeQueueTasks -= 1;
        resetQueueIfIdle();
      }
    });
    queueChain = p.catch(() => {});
    return p;
  };

  const runBatch = (items, taskFn, opts = {}) => {
    const list = Array.isArray(items) ? items : [];
    if (!list.length) return Promise.resolve([]);
    const maxConc = Math.max(1, Math.min(8, Number(opts.concurrency) || 1, list.length));
    const labelPrefix = opts.label || '批处理';
    queueState.total += list.length;

    const p = queueChain.then(async () => {
      batchCancelFlag = false;
      activeQueueTasks += 1;
      queueState.running = true;
      const results = new Array(list.length);
      let nextIdx = 0;
      let doneCount = 0;
      let inFlight = 0;

      const updateLabel = (itemLabel) => {
        if (maxConc > 1) {
          queueState.label = `${labelPrefix} (${inFlight} 并发${itemLabel ? ' · ' + itemLabel : ''})`;
        } else {
          queueState.label = itemLabel || labelPrefix;
        }
      };

      const workerLoop = async () => {
        while (!batchCancelFlag) {
          const idx = nextIdx++;
          if (idx >= list.length) return;
          const item = list[idx];
          inFlight += 1;
          const itemLabel = opts.itemLabel ? opts.itemLabel(item, idx, list.length) : `${idx + 1}/${list.length}`;
          updateLabel(itemLabel);
          try {
            results[idx] = await taskFn(item, idx);
          } catch (err) {
            results[idx] = { error: err };
          } finally {
            inFlight -= 1;
            doneCount += 1;
            queueState.current += 1;
          }
        }
      };

      try {
        await Promise.all(Array.from({ length: maxConc }, () => workerLoop()));
        const remaining = list.length - doneCount;
        if (remaining > 0) queueState.current += remaining;
        return results;
      } finally {
        batchCancelFlag = false;
        activeQueueTasks -= 1;
        resetQueueIfIdle();
      }
    });
    queueChain = p.catch(() => {});
    return p;
  };

  const abortCurrent = () => {
    batchCancelFlag = true;
    const fns = Array.from(activeAborts);
    if (fns.length) {
      fns.forEach((fn) => { try { fn(); } catch (_) {} });
      toast('已中止当前 FFmpeg 任务', 'warn');
    }
  };

  // 探测单个媒体文件信息（限制并发最多 1 个，避免批量拖入时瞬间拉起大量 Worker / pthread）
  let probeChain = Promise.resolve();
  const probeFile = (file) => {
    const task = probeChain.then(async () => {
      try {
        const res = await runOnce({
          files: [file],
          args: ['-hide_banner', '-threads', '1', '-i', '/input/input.bin'],
          outputs: [],
          keepAlive: false,
          silentLog: true,
          stallMs: 25000,
        });
        return parseProbe(res.logs);
      } catch (e) {
        if (e && e.logs && e.logs.length) {
          return parseProbe(e.logs);
        }
        return null;
      }
    });
    probeChain = task.catch(() => {});
    return task;
  };

  // 浏览器侧读取产物元信息（时长 / 宽高），读完立刻释放
  const inspectOutputMeta = (blobUrl, kind) => new Promise((resolve) => {
    if (kind === 'subtitle') {
      resolve({ duration: 0, width: 0, height: 0, playable: true });
      return;
    }
    if (kind === 'image') {
      const img = new Image();
      img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight, playable: true });
      img.onerror = () => resolve({ width: 0, height: 0, playable: false });
      img.src = blobUrl;
      return;
    }
    const v = document.createElement('video');
    v.preload = 'metadata';
    const done = (res) => {
      v.src = '';
      try { v.load(); } catch (e) {}
      resolve(res);
    };
    const tid = setTimeout(() => done({ duration: 0, width: 0, height: 0, playable: false }), 2500);
    v.onloadedmetadata = () => {
      clearTimeout(tid);
      done({
        duration: isFinite(v.duration) ? v.duration : 0,
        width: v.videoWidth || 0,
        height: v.videoHeight || 0,
        playable: true,
      });
    };
    v.onerror = () => {
      clearTimeout(tid);
      done({ duration: 0, width: 0, height: 0, playable: false });
    };
    v.src = blobUrl;
  });

  // ===== 7. 页面间共享文件接力（按类型分桶，互不干扰） =====
  const intake = reactive({
    buckets: { video: [], audio: [], image: [], console: [] },
    seq: 0,
  });

  const dispatchFiles = (fileList, forceRoute) => {
    const arr = Array.from(fileList || []).filter(Boolean);
    if (!arr.length) return null;
    const counts = { video: 0, audio: 0, image: 0, console: 0 };

    if (forceRoute && intake.buckets[forceRoute]) {
      intake.buckets[forceRoute].push(...arr);
      counts[forceRoute] = arr.length;
      intake.seq += 1;
      return { target: forceRoute, counts };
    }

    for (const f of arr) {
      const k = detectMediaKind(f);
      const bucket = (k === 'video' || k === 'audio' || k === 'image') ? k : 'console';
      intake.buckets[bucket].push(f);
      counts[bucket] += 1;
    }
    intake.seq += 1;

    // 默认跳转到数量最多的类型工作台
    let target = 'video';
    let best = -1;
    for (const r of ['video', 'audio', 'image', 'console']) {
      if (counts[r] > best) { best = counts[r]; target = r; }
    }
    return { target, counts };
  };

  const consumeIntake = (routeName) => {
    const arr = intake.buckets[routeName];
    if (!arr || !arr.length) return [];
    return arr.splice(0, arr.length);
  };

  const pendingConsoleCmd = reactive({ seq: 0, wasmArgs: '', localCmd: '', label: '' });
  const sendToConsole = ({ wasmArgs = '', localCmd = '', label = '' } = {}) => {
    pendingConsoleCmd.wasmArgs = String(wasmArgs || '');
    pendingConsoleCmd.localCmd = String(localCmd || '');
    pendingConsoleCmd.label = String(label || '');
    pendingConsoleCmd.seq += 1;
  };

  // ===== 7b. 本地伴侣进程（media-bridge，仅手动探测，不自动请求） =====
  const LOCAL_BRIDGE_KEY = 'mp:bridgeUrl';
  const readBridgeUrl = () => {
    try {
      return (localStorage.getItem(LOCAL_BRIDGE_KEY) || 'http://127.0.0.1:26699').trim().replace(/\/+$/, '');
    } catch (e) {
      return 'http://127.0.0.1:26699';
    }
  };
  const localBridge = reactive({
    mode: 'wasm', // wasm | local
    url: readBridgeUrl(),
    connected: false,
    probing: false,
    version: '',
    ffmpeg: '',
    ffprobe: '',
    error: '',
  });
  const setBridgeUrl = (u) => {
    const clean = String(u || '').trim().replace(/\/+$/, '') || 'http://127.0.0.1:26699';
    localBridge.url = clean;
    try { localStorage.setItem(LOCAL_BRIDGE_KEY, clean); } catch (e) {}
    return clean;
  };
  const probeBridge = async (customUrl) => {
    const base = setBridgeUrl(customUrl || localBridge.url);
    localBridge.probing = true;
    localBridge.error = '';
    try {
      const res = await fetch(`${base}/ping`);
      const data = await res.json();
      if (!res.ok || !data || !data.ok) {
        throw new Error((data && data.error) || `HTTP ${res.status}`);
      }
      localBridge.connected = true;
      localBridge.version = data.version || '';
      localBridge.ffmpeg = data.ffmpeg || '';
      localBridge.ffprobe = data.ffprobe || '';
      localBridge.mode = 'local';
      return data;
    } catch (e) {
      localBridge.connected = false;
      localBridge.error = (e && e.message) || '连接失败';
      throw e;
    } finally {
      localBridge.probing = false;
    }
  };
  const switchBridgeMode = (mode) => {
    if (mode === 'local' && !localBridge.connected) return false;
    localBridge.mode = mode === 'local' ? 'local' : 'wasm';
    return true;
  };

  // ===== 8. 主题 =====
  const theme = {
    get: () => document.documentElement.classList.contains('dark') ? 'dark' : 'light',
    set: (mode) => {
      const isDark = mode === 'dark';
      document.documentElement.classList.toggle('dark', isDark);
      try { localStorage.setItem('mp:theme', isDark ? 'dark' : 'light'); } catch (e) {}
      return isDark;
    },
  };

  window.MpCore = {
    formatBytes,
    formatTime,
    formatTimeShort,
    formatDuration,
    sanitizeName,
    dedupFiles,
    baseNameOf,
    extOf,
    createZipBlob,
    getMime,
    detectMediaKind,
    VIDEO_CONTAINERS,
    AUDIO_TARGETS,
    IMAGE_TARGETS,
    MISSING_FILTERS,
    OPUS_SAMPLE_RATES,
    hasVideoEncoder,
    containerAcceptsVideo,
    audioCopyTargetForCodec,
    COPY_TRIM_UNSAFE,
    buildAtempoChain,
    parseBitrateBps,
    estimateVideoBitrate,
    parseProbe,
    toasts,
    toast,
    logHistory,
    pushLog,
    clearLogs,
    filterCleanLogs,
    extractErrorLine,
    engineState,
    queueState,
    ping,
    runOnce,
    enqueue,
    runBatch,
    abortCurrent,
    probeFile,
    inspectOutputMeta,
    intake,
    dispatchFiles,
    consumeIntake,
    pendingConsoleCmd,
    sendToConsole,
    localBridge,
    setBridgeUrl,
    probeBridge,
    switchBridgeMode,
    theme,
  };
})();
