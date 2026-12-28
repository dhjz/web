/* CLI 实验室：
   - 顶部「运行引擎」条：默认浏览器 WASM（不自动探测），支持手动输入地址探测并切换本地 media-bridge.exe
   - 本地模式：原生选文件/输出路径、ffmpeg -i 自动探测、fetch-stream 实时进度/日志/中止、即时体积估算 + 试压 10 秒精准估算
   - WASM 模式：保持原有 MEMFS 拖入、虚拟路径、快捷模板与产物收集
   - 底部平铺合并「常见命令模板」（复用 window.MpCheatsheet） */
(function () {
  'use strict';

  const { ref, reactive, computed, watch, onMounted, onActivated, onBeforeUnmount } = Vue;
  const {
    detectMediaKind, sanitizeName, dedupFiles, baseNameOf, extOf, getMime,
    toast, enqueue, runOnce, probeFile, inspectOutputMeta,
    intake, consumeIntake, queueState, formatBytes, formatDuration,
    parseProbe, estimateVideoBitrate, parseBitrateBps, pushLog,
    localBridge, setBridgeUrl, probeBridge, switchBridgeMode, pendingConsoleCmd,
  } = window.MpCore;
  const G = (window.myComponents = window.myComponents || {});

  const WASM_TEMPLATES = [
    { name: '探测媒体详细信息', args: '-hide_banner -i /input/input.bin' },
    { name: '视频转 H.264 MP4 (CRF 23)', args: '-hide_banner -y -i /input/input.bin -c:v libx264 -crf 23 -preset veryfast -pix_fmt yuv420p -c:a aac -b:a 128k /output/out.mp4' },
    { name: 'ASR 16k 单声道 WAV', args: '-hide_banner -y -i /input/input.bin -vn -ar 16000 -ac 1 -c:a pcm_s16le /output/asr_16k.wav' },
    { name: '响度测量 (ebur128)', args: '-hide_banner -i /input/input.bin -af ebur128=framelog=verbose -f null -' },
    { name: '音频拼接 (2 输入)', args: '-hide_banner -y -i /input/input.bin -i /input/f2.bin -filter_complex "[0:a][1:a]concat=n=2:v=0:a=1[out]" -map "[out]" -c:a libmp3lame -b:a 192k /output/joined.mp3' },
    { name: '音频混音 (2 输入)', args: '-hide_banner -y -i /input/input.bin -i /input/f2.bin -filter_complex "[0:a][1:a]amix=inputs=2:duration=longest:normalize=0[out]" -map "[out]" -c:a libmp3lame -b:a 192k /output/mixed.mp3' },
    { name: '视频抽取 4×2 缩略图雪碧图 (tile)', args: '-hide_banner -y -i /input/input.bin -vf "fps=1/2,scale=320:-1,tile=4x2" -frames:v 1 /output/sprite.png' },
    { name: '图片转 WebP 无损', args: '-hide_banner -y -i /input/input.bin -c:v libwebp -lossless 1 /output/out.webp' },
  ];

  // 支持单双引号的命令行分词器
  const splitShellArgs = (str) => {
    const out = [];
    let cur = '';
    let quote = '';
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (quote) {
        if (ch === quote) quote = '';
        else if (ch === '\\' && quote === '"' && (str[i + 1] === '"' || str[i + 1] === '\\')) cur += str[++i];
        else cur += ch;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (/\s/.test(ch)) {
        if (cur.length) { out.push(cur); cur = ''; }
      } else {
        cur += ch;
      }
    }
    if (cur.length) out.push(cur);
    return out;
  };

  const quoteWin = (s) => `"${String(s || '').replace(/"/g, '\\"')}"`;

  const quoteArgIfNeeded = (s) => {
    const str = String(s);
    return /[\s"'[\];|&<>()^%!\\]/.test(str) && !/^-[a-zA-Z0-9:_]+$/.test(str) ? quoteWin(str) : str;
  };

  const isRealAbsPath = (p) => {
    const s = String(p || '');
    if (/^\/(input|output)\//i.test(s)) return false;
    return /^[a-zA-Z]:[\\/]/.test(s) || /^\\\\/.test(s);
  };

  const baseFromAnyPath = (p) => String(p || '').split(/[\\/]/).pop() || '';

  const QUICK_VIDEO_MAP = [
    { match: '2G 黄金版 · MKV（原音轨 copy）', label: '2G 黄金 MKV' },
    { match: '2G 黄金版 · MP4（原音轨 copy）', label: '2G 黄金 MP4' },
    { match: '2G 黄金版 · MKV + AAC 128k', label: '2G 黄金 MKV+AAC' },
    { match: '2G 黄金版 · MP4 + AAC 128k', label: '2G 黄金 MP4+AAC' },
    { match: 'H.265 10-bit 压缩', label: 'H.265 10bit 省空间' },
    { match: 'H.265 均衡版', label: 'H.265 均衡' },
    { match: '4K / 2K 转 1080p', label: '4K→1080p' },
    { match: '宽不超过 1920', label: '4K→1920w' },
    { match: 'H.264 压缩', label: 'H.264 高兼容' },
    { match: '保留 MKV 全音轨', label: 'H.264 MKV 全轨' },
    { match: '试压 60 秒', label: '试压 60s' },
    { match: 'faststart', label: '转 MP4 faststart' },
    { match: 'GIF 动图', label: '转 GIF' },
    { match: 'NVIDIA 显卡 · H.265 10-bit', label: 'NVENC H.265' },
    { match: 'NVIDIA 显卡 · 4K 转 1080p', label: 'NVENC 1080p' },
    { match: 'NVIDIA 显卡 · H.264', label: 'NVENC H.264' },
    { match: 'Intel 核显', label: 'QSV H.265' },
    { match: 'AMD 显卡', label: 'AMF H.265' },
    { match: '查看所有音轨', label: '查看详情' },
    { match: '无损秒剪', label: '无损秒剪' },
    { match: '精简轨道', label: '仅留 1 音/字' },
    { match: 'EAC3 640k', label: '音轨→EAC3 640k' },
    { match: '无损提取视频中的音轨', label: '提取音轨' },
    { match: '提取内嵌软字幕', label: '提取字幕 SRT' },
  ];

  const QUICK_AUDIO_MAP = [
    { match: 'MP3 192k', label: '转 MP3 192k' },
    { match: 'M4A / AAC', label: '转 M4A/AAC' },
    { match: 'Opus 64k', label: '转 Opus 64k' },
    { match: 'FLAC', label: '转 FLAC 无损' },
    { match: 'ASR 语音识别', label: 'ASR 16k WAV' },
    { match: '响度标准化', label: '响度标准化' },
    { match: '去除首尾与长静音', label: '自动去静音' },
    { match: '1.5 倍速', label: '1.5 倍速' },
    { match: '提取左声道', label: '左声道单声道' },
    { match: '无损裁剪音频', label: '无损裁剪' },
  ];

  const QUICK_IMAGE_EXTRA = [
    { label: '转 WebP 无损', outTag: 'lossless', outExt: 'webp', build: (inp, out) => `ffmpeg -hide_banner -y -i ${inp} -c:v libwebp -lossless 1 ${out}` },
    { label: '转 WebP 85%', outTag: 'q85', outExt: 'webp', build: (inp, out) => `ffmpeg -hide_banner -y -i ${inp} -c:v libwebp -quality 85 ${out}` },
    { label: '转 JPG 90%', outTag: 'q90', outExt: 'jpg', build: (inp, out) => `ffmpeg -hide_banner -y -i ${inp} -q:v 3 ${out}` },
    { label: '转 PNG 无损', outTag: 'png', outExt: 'png', build: (inp, out) => `ffmpeg -hide_banner -y -i ${inp} ${out}` },
    { label: '缩至 1080w', outTag: '1080w', keepExt: true, build: (inp, out) => `ffmpeg -hide_banner -y -i ${inp} -vf "scale='min(1080,iw)':-1" ${out}` },
    { label: '转 AVIF', outTag: 'avif', outExt: 'avif', build: (inp, out) => `ffmpeg -hide_banner -y -i ${inp} -c:v libaom-av1 -crf 30 -b:v 0 -still-picture 1 ${out}` },
  ];

  const QUICK_VIDEO_EXTRA = [
    { label: '去音轨 (-an)', outTag: 'noaudio', keepExt: true, build: (inp, out) => `ffmpeg -hide_banner -y -i ${inp} -c:v copy -an ${out}` },
    { label: '只看视频轨', outTag: 'videoonly', keepExt: true, build: (inp, out) => `ffmpeg -hide_banner -y -i ${inp} -map 0:v:0 -c copy ${out}` },
  ];

  const QUICK_AUDIO_EXTRA = [
    { label: '查看详情', outTag: '', outExt: '', noOut: true, build: (inp) => `ffmpeg -hide_banner -i ${inp}` },
    { label: '转 WAV 48k', outTag: '48k', outExt: 'wav', build: (inp, out) => `ffmpeg -hide_banner -y -i ${inp} -ar 48000 -c:a pcm_s16le ${out}` },
  ];

  const dirOf = (path) => {
    const s = String(path || '');
    const idx = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'));
    return idx >= 0 ? s.slice(0, idx + 1) : '';
  };

  const stampNow = () => {
    const d = new Date();
    const p = (n) => (n < 10 ? '0' + n : '' + n);
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  };

  const parseTimeSec = (str) => {
    const s = String(str || '').trim();
    if (!s) return 0;
    if (/^\d+(?:\.\d+)?$/.test(s)) return parseFloat(s);
    const parts = s.split(':').map(Number);
    if (parts.some((n) => !isFinite(n))) return 0;
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    return 0;
  };

  const parseRateBps = (str) => {
    const m = /^(\d+(?:\.\d+)?)\s*(k|m)?$/i.exec(String(str || '').trim());
    if (!m) return 0;
    const v = parseFloat(m[1]);
    const u = (m[2] || '').toLowerCase();
    return Math.round(v * (u === 'm' ? 1_000_000 : (u === 'k' ? 1_000 : 1)));
  };

  const parseScalePixels = (vf, srcW, srcH) => {
    if (!vf || !srcW || !srcH) return null;
    const m = /scale\s*=\s*([^,;]+)/i.exec(vf);
    if (!m) return null;
    const expr = m[1].replace(/['"]/g, '');
    const parts = expr.split(':');
    if (parts.length < 2) return null;
    const parseDim = (p, srcVal) => {
      const minM = /min\(\s*(\d+)\s*,\s*i[wh]\s*\)/i.exec(p);
      if (minM) return Math.min(parseInt(minM[1], 10), srcVal);
      if (/^-?\d+$/.test(p.trim())) return parseInt(p.trim(), 10);
      return 0;
    };
    let nw = parseDim(parts[0], srcW);
    let nh = parseDim(parts[1], srcH);
    if (nw <= 0 && nh > 0) nw = Math.round((srcW * nh) / srcH);
    else if (nh <= 0 && nw > 0) nh = Math.round((srcH * nw) / srcW);
    if (nw > 0 && nh > 0) return nw * nh;
    return null;
  };

  // 解析 CLI 参数并用原片 probe 估算输出体积
  const estimateOutputSize = (probe, fileSize, rawCmd) => {
    if (!probe || !probe.durationSec || probe.durationSec <= 0) return null;
    const rawArgs = splitShellArgs(rawCmd || '');
    if (!rawArgs.length) return null;
    const args = /^(ffmpeg|ffprobe)(\.exe)?$/i.test(rawArgs[0]) ? rawArgs.slice(1) : rawArgs;
    if (!args.length) return null;

    // 跳过 -f null / 纯探测命令
    let hasOutput = false;
    let isNull = false;
    let ssSec = 0;
    let tSec = 0;
    let toSec = 0;
    let vn = false;
    let an = false;
    let cAll = '';
    let cv = '';
    let ca = '';
    let bv = 0;
    let ba = 0;
    let crf = null;
    let cq = null;
    let gq = null;
    let preset = '';
    let vf = '';
    let ar = 0;
    let ac = 0;

    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      const next = i + 1 < args.length ? args[i + 1] : '';
      if (a === '-f' && next === 'null') { isNull = true; i++; }
      else if (a === '-ss') { ssSec = parseTimeSec(next); i++; }
      else if (a === '-t') { tSec = parseTimeSec(next); i++; }
      else if (a === '-to') { toSec = parseTimeSec(next); i++; }
      else if (a === '-vn') { vn = true; }
      else if (a === '-an') { an = true; }
      else if (a === '-c' || a === '-codec') { cAll = next.toLowerCase(); i++; }
      else if (a === '-c:v' || a === '-vcodec' || a === '-codec:v') { cv = next.toLowerCase(); i++; }
      else if (a === '-c:a' || a === '-acodec' || a === '-codec:a') { ca = next.toLowerCase(); i++; }
      else if (a === '-b:v' || a === '-b') { bv = parseRateBps(next); i++; }
      else if (a === '-b:a') { ba = parseRateBps(next); i++; }
      else if (a === '-crf') { crf = parseFloat(next); i++; }
      else if (a === '-cq') { cq = parseFloat(next); i++; }
      else if (a === '-global_quality') { gq = parseFloat(next); i++; }
      else if (a === '-preset') { preset = next.toLowerCase(); i++; }
      else if (a === '-vf' || a === '-filter:v') { vf = next; i++; }
      else if (a === '-ar') { ar = parseInt(next, 10) || 0; i++; }
      else if (a === '-ac') { ac = parseInt(next, 10) || 0; i++; }
    }
    const last = args[args.length - 1];
    if (last && !last.startsWith('-') && last !== '-') hasOutput = true;
    if (!hasOutput || isNull) return null;

    let outDur = probe.durationSec - ssSec;
    if (toSec > ssSec) outDur = Math.min(outDur, toSec - ssSec);
    if (tSec > 0) outDur = Math.min(outDur, tSec);
    if (outDur <= 0.1) outDur = probe.durationSec;

    const effCv = cv || cAll;
    const effCa = ca || cAll;
    const hasVideo = !!probe.video && !vn;
    const hasAudio = ((probe.audioTracks && probe.audioTracks.length > 0) || !!probe.audio) && !an;

    const srcVideoBps = estimateVideoBitrate({ probe, file: { size: fileSize || 0 } });
    const srcVCodec = ((probe.video && probe.video.codec) || '').toLowerCase();
    const srcW = (probe.video && probe.video.width) || 0;
    const srcH = (probe.video && probe.video.height) || 0;
    const srcTracks = (probe.audioTracks && probe.audioTracks.length) ? probe.audioTracks : (probe.audio ? [probe.audio] : []);
    const srcAudioBps = srcTracks.reduce((sum, tr) => sum + (parseBitrateBps(tr.bitrate) || 160_000), 0);

    let isExact = true;
    let vLow = 0;
    let vHigh = 0;
    const notes = [];

    if (hasVideo) {
      if (effCv === 'copy') {
        vLow = vHigh = srcVideoBps;
        notes.push('视频 copy');
      } else if (bv > 0) {
        vLow = vHigh = bv;
        notes.push(`视频 ${(bv / 1_000_000).toFixed(2)} Mbps`);
      } else if (effCv) {
        isExact = false;
        const dstHevc = /265|hevc/.test(effCv);
        const dstAv1 = /av1/.test(effCv);
        const dstH264 = /264/.test(effCv);
        const isHw = /nvenc|qsv|amf|vaapi/.test(effCv);
        const srcHevc = /hevc|h265/.test(srcVCodec);

        let ratio = 0.72;
        if (dstHevc) ratio = srcHevc ? 0.90 : 0.62;
        else if (dstAv1) ratio = srcHevc ? 0.72 : 0.48;
        else if (dstH264) ratio = srcHevc ? 1.25 : 0.85;
        if (isHw) ratio *= 1.22;

        // 分辨率缩放折算（亚线性 0.75 次方）
        const newPx = parseScalePixels(vf, srcW, srcH);
        const srcPx = srcW * srcH;
        if (newPx && srcPx && newPx < srcPx) {
          ratio *= Math.pow(newPx / srcPx, 0.75);
        }

        const qVal = crf !== null && isFinite(crf) ? crf : (cq !== null && isFinite(cq) ? cq : (gq !== null && isFinite(gq) ? gq : null));
        if (qVal !== null) {
          const refQ = dstAv1 ? 28 : (dstHevc ? (isHw ? 25 : 22) : (isHw ? 23 : 21));
          ratio *= Math.pow(2, (refQ - qVal) / 6);
        }

        // preset 对体积的近似系数（以 slow / p6 为基准）
        if (preset) {
          const swFactor = {
            ultrafast: 1.65, superfast: 1.45, veryfast: 1.30,
            faster: 1.22, fast: 1.16, medium: 1.09,
            slow: 1.00, slower: 0.95, veryslow: 0.91,
          };
          const nvFactor = { p1: 1.25, p2: 1.18, p3: 1.12, p4: 1.06, p5: 1.03, p6: 1.00, p7: 0.97 };
          const pf = isHw ? nvFactor[preset] : swFactor[preset];
          if (pf) {
            ratio *= pf;
            notes.push(`preset ${preset}`);
          }
        }

        const baseV = srcVideoBps || 4_000_000;
        const mid = Math.max(150_000, baseV * ratio);
        vLow = mid * 0.72;
        vHigh = mid * 1.35;
        if (dstHevc && srcHevc && mid / baseV >= 0.85) {
          notes.push('原片已是 H.265，重压可能省不多或变大');
        }
        if (isHw) notes.push('硬编估算');
      } else {
        isExact = false;
        vLow = srcVideoBps * 0.7;
        vHigh = srcVideoBps * 1.1;
      }
    }

    let aLow = 0;
    let aHigh = 0;
    if (hasAudio) {
      if (effCa === 'copy') {
        aLow = aHigh = srcAudioBps;
        notes.push('音频 copy');
      } else if (effCa.startsWith('pcm_')) {
        const bps = effCa.includes('24') ? 3 : (effCa.includes('32') ? 4 : 2);
        const sr = ar || (srcTracks[0] && srcTracks[0].sampleRate) || 48000;
        const ch = ac || (srcTracks[0] && srcTracks[0].channels) || 2;
        aLow = aHigh = sr * ch * bps * 8;
        notes.push(`PCM ${Math.round(aLow / 1000)}k`);
      } else if (ba > 0) {
        aLow = aHigh = ba * (srcTracks.length > 1 && args.includes('-map') && args.some((x) => x === '0') ? srcTracks.length : 1);
      } else if (effCa) {
        aLow = aHigh = 160_000;
      } else {
        aLow = aHigh = srcAudioBps;
      }
    }

    const overhead = (effCv === 'copy' && effCa === 'copy') ? 1.005 : 1.015;
    const lowBytes = Math.round(((vLow + aLow) * outDur / 8) * overhead);
    const highBytes = Math.round(((vHigh + aHigh) * outDur / 8) * overhead);
    const ratioPct = fileSize > 0 ? Math.round(((lowBytes + highBytes) / 2 / fileSize) * 100) : 0;

    return {
      isExact,
      lowBytes,
      highBytes,
      outDur,
      ratioPct,
      notes,
      isCopyAll: effCv === 'copy' && effCa === 'copy',
    };
  };

  // 通过 fetch + ReadableStream 读取 SSE 文本流
  const readSseStream = async (url, { onEvent, signal }) => {
    const res = await fetch(url, { signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const parts = buf.split('\n\n');
      buf = parts.pop();
      for (const frame of parts) {
        const evM = /^event:\s*(.+)$/m.exec(frame);
        const dtM = /^data:\s*(.+)$/m.exec(frame);
        if (!dtM) continue;
        let payload = {};
        try { payload = JSON.parse(dtM[1]); } catch (e) { payload = { line: dtM[1] }; }
        onEvent(evM ? evM[1].trim() : 'message', payload);
      }
    }
  };

  const ConsolePage = {
    name: 'ConsolePage',
    setup() {
      // ===== 运行引擎（默认 wasm，绝不自动探测） =====
      const bridgeUrlInput = ref(localBridge.url);
      const isLocal = computed(() => localBridge.mode === 'local' && localBridge.connected);

      const doProbeBridge = async () => {
        try {
          const data = await probeBridge(bridgeUrlInput.value);
          bridgeUrlInput.value = localBridge.url;
          if (!data.ffmpeg) {
            toast('已连接本地服务，但未检测到 ffmpeg.exe', 'warn', 4500);
          } else {
            toast(`已切换到本地模式 · ${data.ffmpeg}`, 'ok', 3500);
          }
        } catch (e) {
          toast(`未检测到本地服务：${e.message || '连接失败'}`, 'warn', 4000);
        }
      };

      const toggleMode = (mode) => {
        if (!switchBridgeMode(mode)) {
          toast('请先探测并连接本地服务', 'warn');
          return;
        }
        toast(mode === 'local' ? '已切换到本地 ffmpeg.exe 模式' : '已切回浏览器 WASM 模式', 'ok');
      };

      // ===== 公共命令与日志状态 =====
      const rawArgs = ref(WASM_TEMPLATES[1].args);
      const localCmd = ref('');
      const logs = ref([]);
      const progressLine = ref('');
      const lastExit = ref(null);
      const lastKilled = ref(false);
      const localRunning = ref(false);
      const localResult = ref(null);
      const activeJobId = ref('');
      let activeAbortCtrl = null;
      let seq = 0;

      // ===== WASM 文件与产物 =====
      const files = ref([]);
      const outputs = ref([]);
      const previewItem = ref(null);
      const selectedFiles = computed(() => files.value.filter((it) => it.selected !== false));

      // ===== 本地文件与输出路径 =====
      const localFiles = ref([]);
      const localOutPath = ref('');
      const sampling = ref(false);
      const sampleEstimate = ref(null);
      const selectedLocalFiles = computed(() => localFiles.value.filter((it) => it.selected !== false));
      const firstLocalFile = computed(() => selectedLocalFiles.value[0] || null);

      const activeCmdText = computed({
        get: () => (isLocal.value ? localCmd.value : rawArgs.value),
        set: (v) => {
          if (isLocal.value) localCmd.value = v;
          else rawArgs.value = v;
        },
      });

      const addFiles = async (list) => {
        const { unique: arr, skipped } = dedupFiles(files.value, Array.from(list || []).filter(Boolean));
        if (skipped > 0) toast(`已自动跳过 ${skipped} 个重复文件`, 'info');
        for (const f of arr) {
          const item = reactive({
            id: ++seq,
            file: f,
            selected: true,
            url: URL.createObjectURL(f),
            probe: null,
            probing: true,
          });
          files.value.push(item);
          probeFile(f).then((p) => { item.probe = p; item.probing = false; });
        }
      };

      // 调本地 bridge 执行 ffmpeg -hide_banner -i 探测原片信息
      const probeLocalFile = async (item) => {
        item.probing = true;
        item.probe = null;
        try {
          const res = await fetch(`${localBridge.url}/run`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ args: ['-hide_banner', '-i', item.path] }),
          });
          const data = await res.json();
          if (!res.ok || !data.job_id) throw new Error(data.error || 'probe 失败');
          const lines = [];
          await readSseStream(`${localBridge.url}/events/${data.job_id}`, {
            onEvent: (ev, payload) => {
              if ((ev === 'log' || ev === 'progress') && payload.line) lines.push(payload.line);
            },
          });
          item.probe = parseProbe(lines);
        } catch (e) {
          pushLog(`[local probe] ${item.name}: ${e.message || e}`);
        } finally {
          item.probing = false;
        }
      };

      // 将命令中的纯文件名 / /input/* / /output/* 自动补全为本地真实全路径
      const rewriteCmdPathsForLocal = (cmdStr, { forceOut = '' } = {}) => {
        const raw = String(cmdStr || '').trim();
        if (!raw) return { cmd: raw, matched: 0 };
        const pool = selectedLocalFiles.value.length ? selectedLocalFiles.value : localFiles.value;
        if (!pool.length) return { cmd: raw, matched: 0 };

        let args = splitShellArgs(raw);
        if (args.length && /^(ffmpeg|ffprobe)(\.exe)?$/i.test(args[0])) args = args.slice(1);
        if (!args.length) return { cmd: raw, matched: 0 };

        const byName = new Map();
        pool.forEach((it) => byName.set(String(it.name || '').toLowerCase(), it));

        let inIdx = 0;
        let matched = 0;
        let firstMatchedPath = pool[0].path;
        let isNullOut = false;

        for (let i = 0; i < args.length; i++) {
          if (args[i] === '-f' && args[i + 1] === 'null') {
            isNullOut = true;
            continue;
          }
          if (args[i] === '-i' && i + 1 < args.length) {
            const val = args[i + 1];
            if (!isRealAbsPath(val)) {
              const fn = baseFromAnyPath(val).toLowerCase();
              const hit = byName.get(fn) || pool[inIdx] || pool[0];
              if (hit) {
                args[i + 1] = hit.path;
                if (inIdx === 0) firstMatchedPath = hit.path;
                matched++;
              }
            } else if (inIdx === 0) {
              firstMatchedPath = val;
            }
            inIdx++;
          }
        }

        // 处理最后一个输出参数（跳过 -f null - / 无输出探测）
        const lastIdx = args.length - 1;
        const lastVal = args[lastIdx];
        const prevVal = lastIdx > 0 ? args[lastIdx - 1] : '';
        const looksLikeOutput = lastVal
          && !lastVal.startsWith('-')
          && lastVal !== '-'
          && !isNullOut
          && prevVal !== '-i'
          && prevVal !== '-f'
          && !/^nul$/i.test(lastVal);

        if (looksLikeOutput) {
          if (forceOut) {
            args[lastIdx] = forceOut;
          } else if (localOutPath.value) {
            args[lastIdx] = localOutPath.value;
          } else if (!isRealAbsPath(lastVal)) {
            const fname = baseFromAnyPath(lastVal);
            args[lastIdx] = `${dirOf(firstMatchedPath)}${fname}`;
            matched++;
          }
        }

        return {
          cmd: args.map(quoteArgIfNeeded).join(' '),
          matched,
        };
      };

      const MEDIA_FILTERS = (() => {
        const video = ['mp4', 'mov', 'mkv', 'webm', 'avi', 'flv', 'ts', 'm2ts', 'm4v', 'mpg', 'mpeg', '3gp', 'wmv', 'vob', 'y4m', 'h264', 'hevc'];
        const audio = ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'opus', 'flac', 'wma', 'aiff', 'aif', 'au', 'amr', 'oga', 'mka', 'ape', 'ac3', 'eac3', 'dts'];
        const image = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'apng', 'bmp', 'tif', 'tiff', 'tga', 'ico', 'avif', 'jxl', 'qoi', 'heic'];
        return [
          ['常见媒体文件', [...video, ...audio, ...image]],
          ['视频文件', video],
          ['音频文件', audio],
          ['图片文件', image],
          ['所有文件', ['*']],
        ];
      })();

      const pickLocalFiles = async () => {
        try {
          const res = await fetch(`${localBridge.url}/dialog/open`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ multiple: true, title: '选择媒体文件', filters: MEDIA_FILTERS }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
          const picked = data.files || [];
          if (!picked.length) return;
          const existing = new Set(localFiles.value.map((it) => it.path.toLowerCase()));
          let added = 0;
          for (const f of picked) {
            if (existing.has(f.path.toLowerCase())) continue;
            const item = reactive({
              id: ++seq,
              path: f.path,
              name: f.name || f.path.split(/[\\/]/).pop(),
              size: f.size || 0,
              selected: true,
              probe: null,
              probing: false,
            });
            localFiles.value.push(item);
            added++;
            probeLocalFile(item);
          }
          if (added > 0) {
            if (!localCmd.value.trim()) {
              const inp = localFiles.value[0].path;
              const kind = detectLocalKind(localFiles.value[0]);
              if (kind === 'audio') {
                const out = buildLocalOutPath(inp, 'mp3', 'mp3', false);
                localCmd.value = `-hide_banner -i ${quoteWin(inp)} -vn -c:a libmp3lame -b:a 192k ${quoteWin(out)}`;
              } else if (kind === 'image') {
                const out = buildLocalOutPath(inp, 'q85', 'webp', false);
                localCmd.value = `-hide_banner -y -i ${quoteWin(inp)} -c:v libwebp -quality 85 ${quoteWin(out)}`;
              } else {
                const out = buildLocalOutPath(inp, 'x265', 'mkv', false);
                localCmd.value = `-hide_banner -i ${quoteWin(inp)} -map 0 -c:v libx265 -preset medium -crf 22 -pix_fmt yuv420p10le -c:a copy -c:s copy ${quoteWin(out)}`;
              }
            } else {
              // 若命令行里还有来自其他 tab 的纯文件名 / 虚拟路径，自动替换为刚选的真实全路径
              const rw = rewriteCmdPathsForLocal(localCmd.value);
              if (rw.matched > 0) {
                localCmd.value = rw.cmd;
                toast('已自动补全命令行中的输入/输出路径', 'ok');
              }
            }
          }
          sampleEstimate.value = null;
        } catch (e) {
          toast(`打开文件对话框失败：${e.message || e}`, 'warn');
        }
      };

      const pickLocalSave = async () => {
        const first = firstLocalFile.value;
        const defaultDir = first ? dirOf(first.path) : undefined;
        const defaultName = first ? `${baseNameOf(first.name)}_out.${extOf(first.name) || 'mkv'}` : 'output.mkv';
        try {
          const res = await fetch(`${localBridge.url}/dialog/save`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ title: '选择输出路径', default_dir: defaultDir, default_name: defaultName }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
          if (data.path) {
            localOutPath.value = data.path;
            if (localCmd.value.trim()) {
              localCmd.value = rewriteCmdPathsForLocal(localCmd.value, { forceOut: data.path }).cmd;
            }
            toast(`已指定输出：${data.path}`, 'ok');
          }
        } catch (e) {
          toast(`打开保存对话框失败：${e.message || e}`, 'warn');
        }
      };

      const moveLocalFile = (idx, dir) => {
        const ni = idx + dir;
        if (ni < 0 || ni >= localFiles.value.length) return;
        const tmp = localFiles.value[idx];
        localFiles.value[idx] = localFiles.value[ni];
        localFiles.value[ni] = tmp;
      };
      const removeLocalFile = (idx) => {
        localFiles.value.splice(idx, 1);
        sampleEstimate.value = null;
      };
      const clearLocalFiles = () => {
        localFiles.value = [];
        sampleEstimate.value = null;
      };

      // ===== 接收来自其他工作台的「转到 CLI」命令与文件 =====
      let lastCmdSeq = 0;
      const checkIncomingCmd = () => {
        if (pendingConsoleCmd.seq <= lastCmdSeq) return;
        lastCmdSeq = pendingConsoleCmd.seq;
        if (isLocal.value) {
          const raw = pendingConsoleCmd.localCmd || pendingConsoleCmd.wasmArgs || '';
          const rw = rewriteCmdPathsForLocal(raw);
          localCmd.value = rw.cmd;
          if (rw.matched > 0) {
            toast('已转入 CLI 并自动匹配本地输入/输出路径', 'ok', 3500);
          } else {
            toast('已转入 CLI（请点左侧选择本地文件，会自动补全路径）', 'info', 4200);
          }
        } else {
          rawArgs.value = pendingConsoleCmd.wasmArgs || pendingConsoleCmd.localCmd || '';
          toast('已转入 CLI 实验室（WASM 模式）', 'ok');
        }
        sampleEstimate.value = null;
      };
      const checkIntake = () => {
        const incoming = consumeIntake('console');
        if (incoming.length) addFiles(incoming);
        checkIncomingCmd();
      };
      onMounted(checkIntake);
      onActivated(checkIntake);
      watch(() => intake.seq, checkIntake);
      watch(() => pendingConsoleCmd.seq, checkIncomingCmd);
      watch(localCmd, () => { sampleEstimate.value = null; });

      onBeforeUnmount(() => {
        if (activeAbortCtrl) activeAbortCtrl.abort();
        files.value.forEach((it) => { try { URL.revokeObjectURL(it.url); } catch (e) {} });
        outputs.value.forEach((o) => { try { URL.revokeObjectURL(o.url); } catch (e) {} });
      });

      const moveFile = (idx, dir) => {
        const ni = idx + dir;
        if (ni < 0 || ni >= files.value.length) return;
        const tmp = files.value[idx];
        files.value[idx] = files.value[ni];
        files.value[ni] = tmp;
      };
      const removeFile = (idx) => {
        const r = files.value.splice(idx, 1)[0];
        if (r) { try { URL.revokeObjectURL(r.url); } catch (e) {} }
      };
      const clearFiles = () => {
        files.value.forEach((it) => { try { URL.revokeObjectURL(it.url); } catch (e) {} });
        files.value = [];
      };

      const parsedWasmArgs = computed(() => splitShellArgs(rawArgs.value));
      const detectedOutputs = computed(() =>
        parsedWasmArgs.value.filter((a) => a.startsWith('/output/') && a.length > 8)
      );

      // ===== 体积估算（即时） =====
      const sizeEst = computed(() => {
        if (isLocal.value) {
          const item = firstLocalFile.value;
          if (!item || !item.probe) return null;
          return estimateOutputSize(item.probe, item.size, localCmd.value);
        }
        const item = selectedFiles.value[0];
        if (!item || !item.probe) return null;
        return estimateOutputSize(item.probe, item.file.size, rawArgs.value);
      });

      // ===== 试压 10 秒精准估算（仅本地模式） =====
      const runSampleEstimate = async () => {
        const item = firstLocalFile.value;
        if (!isLocal.value || !item || !item.probe || !item.probe.durationSec) {
          return toast('请先在本地模式下选择并探测一个媒体文件', 'warn');
        }
        if (sizeEst.value && sizeEst.value.isCopyAll) {
          return toast('当前是无损 copy，即时估算已足够准确', 'info');
        }
        const raw = splitShellArgs(localCmd.value);
        const args = /^(ffmpeg|ffprobe)(\.exe)?$/i.test(raw[0] || '') ? raw.slice(1) : raw;
        if (!args.length) return toast('命令为空', 'warn');

        const cleaned = [];
        for (let i = 0; i < args.length; i++) {
          const a = args[i];
          if (a === '-ss' || a === '-t' || a === '-to' || a === '-f') { i++; continue; }
          if (a === '-y' || a === '-n') continue;
          cleaned.push(a);
        }
        // 移除末尾输出路径
        if (cleaned.length && !cleaned[cleaned.length - 1].startsWith('-')) cleaned.pop();

        const totalDur = (sizeEst.value && sizeEst.value.outDur) || item.probe.durationSec;
        const sampleSec = Math.min(10, Math.max(2, totalDur));
        const startSec = totalDur > 25 ? Math.round(item.probe.durationSec * 0.3) : 0;

        // 把 -ss / -t 放在第一个 -i 之前实现极速 seek
        const idxI = cleaned.indexOf('-i');
        const finalArgs = idxI >= 0
          ? [...cleaned.slice(0, idxI), '-ss', String(startSec), '-t', String(sampleSec), ...cleaned.slice(idxI), '-f', 'null', '-']
          : ['-ss', String(startSec), '-t', String(sampleSec), ...cleaned, '-f', 'null', '-'];

        sampling.value = true;
        sampleEstimate.value = null;
        try {
          const res = await fetch(`${localBridge.url}/run`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ args: finalArgs }),
          });
          const data = await res.json();
          if (!res.ok || !data.job_id) throw new Error(data.error || '试压启动失败');

          const tailLines = [];
          await readSseStream(`${localBridge.url}/events/${data.job_id}`, {
            onEvent: (ev, payload) => {
              if ((ev === 'log' || ev === 'progress') && payload.line) {
                tailLines.push(payload.line);
                if (tailLines.length > 30) tailLines.shift();
                if (ev === 'progress') progressLine.value = payload.line;
              }
            },
          });

          const text = tailLines.join('\n');
          let sampleBytes = 0;
          const mVA = /video:\s*([\d.]+)\s*(KiB|kB|MiB|MB|B)\s+audio:\s*([\d.]+)\s*(KiB|kB|MiB|MB|B)/i.exec(text);
          const toBytes = (n, u) => {
            const val = parseFloat(n);
            const ul = u.toLowerCase();
            if (ul === 'mib') return val * 1024 * 1024;
            if (ul === 'mb') return val * 1_000_000;
            if (ul === 'kib') return val * 1024;
            if (ul === 'kb') return val * 1000;
            return val;
          };
          if (mVA) {
            sampleBytes = toBytes(mVA[1], mVA[2]) + toBytes(mVA[3], mVA[4]);
          } else {
            const mSz = /L?size=\s*([\d.]+)\s*(KiB|kB|MiB|MB|B)/ig;
            let m;
            while ((m = mSz.exec(text)) !== null) sampleBytes = toBytes(m[1], m[2]);
          }
          if (sampleBytes <= 0) throw new Error('未能从输出解析到样本大小');
          const estBytes = Math.round(sampleBytes * (totalDur / sampleSec) * 1.015);
          const ratioPct = item.size > 0 ? Math.round((estBytes / item.size) * 100) : 0;
          sampleEstimate.value = { estBytes, sampleBytes, sampleSec, startSec, ratioPct };
          toast(`试压估算完成：约 ${formatBytes(estBytes)}`, 'ok');
        } catch (e) {
          toast(`试压估算失败：${e.message || e}`, 'warn');
        } finally {
          sampling.value = false;
        }
      };

      // ===== 执行与中止 =====
      const runLocal = async () => {
        const cmd = localCmd.value.trim();
        if (!cmd) return toast('请输入 FFmpeg 命令或参数', 'warn');
        logs.value = [];
        progressLine.value = '';
        localResult.value = null;
        lastExit.value = null;
        lastKilled.value = false;
        localRunning.value = true;
        activeAbortCtrl = new AbortController();
        const srcItem = firstLocalFile.value;
        const srcSize = srcItem ? srcItem.size : 0;

        try {
          const res = await fetch(`${localBridge.url}/run`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ cmd }),
          });
          const data = await res.json();
          if (!res.ok || !data.job_id) throw new Error(data.error || `HTTP ${res.status}`);
          activeJobId.value = data.job_id;
          pushLog(`[local] job#${data.job_id} pid=${data.pid} > ${cmd}`);

          await readSseStream(`${localBridge.url}/events/${data.job_id}`, {
            signal: activeAbortCtrl.signal,
            onEvent: (ev, payload) => {
              if (ev === 'progress') {
                progressLine.value = payload.line || '';
              } else if (ev === 'log') {
                const line = payload.line || '';
                logs.value.push(line);
                pushLog(line);
              } else if (ev === 'done') {
                lastExit.value = payload.code;
                lastKilled.value = !!payload.killed;
                const elapsedSec = payload.elapsed_ms ? (payload.elapsed_ms / 1000).toFixed(1) : '';
                if (payload.killed) {
                  toast('任务已中止', 'info');
                } else if (payload.ok) {
                  if (payload.output && payload.output.path) {
                    const out = payload.output;
                    const diffPct = srcSize > 0 ? Math.round(((out.size - srcSize) / srcSize) * 1000) / 10 : null;
                    const rec = reactive({
                      path: out.path,
                      name: out.name || baseFromAnyPath(out.path),
                      size: out.size || 0,
                      srcSize,
                      diffPct,
                      elapsedSec,
                      probe: null,
                      probing: true,
                    });
                    localResult.value = rec;
                    logs.value.push('');
                    logs.value.push('=== 转换完成 ===');
                    logs.value.push(`产物: ${rec.path}`);
                    const pctTxt = diffPct === null ? '' : (diffPct <= 0 ? `（省 ${Math.abs(diffPct)}%）` : `（增 ${diffPct}%）`);
                    logs.value.push(`体积: ${formatBytes(rec.size)}${srcSize > 0 ? ' / 原片 ' + formatBytes(srcSize) : ''}${pctTxt}`);
                    if (elapsedSec) logs.value.push(`耗时: ${elapsedSec}s`);
                    pushLog(`[local done] ${rec.path} (${formatBytes(rec.size)}) ${elapsedSec ? elapsedSec + 's' : ''}`);
                    // 异步探测产物参数
                    probeLocalFile(rec).then(() => {
                      if (rec.probe && localResult.value === rec) {
                        const parts = [];
                        if (rec.probe.video) parts.push(`${rec.probe.video.codec} ${rec.probe.video.width}×${rec.probe.video.height}`);
                        if (rec.probe.durationSec) parts.push(formatDuration(rec.probe.durationSec));
                        if (rec.probe.bitrate) parts.push(rec.probe.bitrate);
                        if (rec.probe.audioTracks && rec.probe.audioTracks.length) parts.push(`${rec.probe.audioTracks.length} 音轨`);
                        if (parts.length) logs.value.push(`参数: ${parts.join(' | ')}`);
                      }
                    });
                    toast(`转换完成：${rec.name}（${formatBytes(rec.size)}）`, 'ok', 4200);
                  } else {
                    toast('本地 FFmpeg 执行完成', 'ok');
                  }
                } else {
                  toast(`本地 FFmpeg 退出码: ${payload.code}`, 'warn');
                }
              }
            },
          });
        } catch (e) {
          if (e.name !== 'AbortError') toast(`执行失败：${e.message || e}`, 'warn');
        } finally {
          localRunning.value = false;
          activeJobId.value = '';
          activeAbortCtrl = null;
        }
      };

      const revealResult = async () => {
        if (!localResult.value) return;
        try {
          const res = await fetch(`${localBridge.url}/reveal`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: localResult.value.path }),
          });
          const data = await res.json();
          if (!res.ok || !data.ok) throw new Error((data && data.error) || `HTTP ${res.status}`);
        } catch (e) {
          toast(`打开目录失败：${e.message || e}`, 'warn');
        }
      };

      const copyResultPath = async () => {
        if (!localResult.value) return;
        try {
          await navigator.clipboard.writeText(localResult.value.path);
          toast('已复制产物路径', 'ok');
        } catch (e) {
          toast('复制失败', 'warn');
        }
      };

      const useLocalResultAsInput = () => {
        const rec = localResult.value;
        if (!rec) return;
        if (!localFiles.value.some((it) => it.path.toLowerCase() === rec.path.toLowerCase())) {
          const item = reactive({
            id: ++seq,
            path: rec.path,
            name: rec.name,
            size: rec.size,
            selected: true,
            probe: rec.probe,
            probing: false,
          });
          localFiles.value.unshift(item);
          if (!item.probe) probeLocalFile(item);
        }
        toast(`已将「${rec.name}」加入本地文件列表`, 'ok');
      };

      const cancelLocal = async () => {
        const id = activeJobId.value;
        if (!id) return;
        try {
          await fetch(`${localBridge.url}/cancel/${id}`, { method: 'POST' });
          toast('已发送中止指令', 'info');
        } catch (e) {
          toast(`中止失败：${e.message || e}`, 'warn');
        }
      };

      const runWasm = async () => {
        const list = selectedFiles.value;
        if (!list.length) return toast('请至少勾选一个输入文件', 'warn');
        const args = parsedWasmArgs.value;
        if (!args.length) return toast('请输入 FFmpeg 参数', 'warn');
        logs.value = [];
        progressLine.value = '';
        lastExit.value = null;
        lastKilled.value = false;

        const firstBase = sanitizeName(baseNameOf(list[0].file.name));
        const finalArgs = args.map((a) => {
          if (/^\/output\/out\.([a-z0-9]+)$/i.test(a)) {
            return a.replace(/^\/output\/out\./i, `/output/${firstBase}.`);
          }
          return a;
        });
        const outPaths = finalArgs.filter((a) => a.startsWith('/output/') && a.length > 8);

        try {
          const res = await enqueue('CLI 自定义命令', () =>
            runOnce({
              files: list.map((it) => it.file),
              args: finalArgs,
              outputs: outPaths,
              stallMs: 180000,
              onLog: (line) => logs.value.push(line),
            })
          );
          lastExit.value = res.exitCode;
          for (const rawOut of res.outputs) {
            const fname = rawOut.path.split('/').pop() || 'output.bin';
            const ext = extOf(fname);
            const mime = getMime(ext);
            const kind = detectMediaKind({ name: fname }) || 'video';
            const blob = rawOut.file || new Blob([rawOut.data], { type: mime });
            const file = new File([blob], fname, { type: mime });
            const url = URL.createObjectURL(file);
            const meta = await inspectOutputMeta(url, kind === 'image' ? 'image' : 'video');
            outputs.value.unshift({
              id: ++seq,
              url,
              file,
              selected: true,
              downloadName: fname,
              kind: kind === 'image' ? 'image' : (kind === 'audio' ? 'audio' : 'video'),
              size: rawOut.size,
              duration: meta.duration || 0,
              width: meta.width || 0,
              height: meta.height || 0,
              unplayable: !meta.playable,
              elapsedMs: res.elapsedMs,
              createdAt: new Date().toLocaleTimeString(),
            });
          }
          toast(res.exitCode === 0 ? '命令执行完成' : `退出码: ${res.exitCode}`, res.exitCode === 0 ? 'ok' : 'warn');
        } catch (e) {
          toast(e.message || '执行出错', 'warn');
        }
      };

      const run = () => (isLocal.value ? runLocal() : runWasm());
      const useAsInput = (out) => {
        if (!out || !out.file) return;
        addFiles([out.file]);
        toast(`已将「${out.downloadName}」追加到 MEMFS 输入列表`, 'ok');
      };
      const applyWasmTemplate = (tpl) => {
        rawArgs.value = tpl.args;
      };

      // ===== 常见命令模板（从 page.cheatsheet.js 复用） =====
      const cs = window.MpCheatsheet || { CATEGORIES: [], ITEMS: [] };
      const csCat = ref('all');
      const csQuery = ref('');
      const csInputName = ref('movie.mkv');
      const csUseTimestamp = ref(false);
      const audioGuideOpen = ref(false);

      const buildLocalOutPath = (inpPath, outTag, outExt, useTs) => {
        const dir = dirOf(inpPath);
        const fileName = baseFromAnyPath(inpPath);
        const base = baseNameOf(fileName);
        const srcExt = extOf(fileName) || 'mkv';
        const ext = outExt || srcExt;
        const suffix = useTs ? stampNow() : (outTag || 'out');
        return `${dir}${base}_${suffix}.${ext}`;
      };

      const renderCsCmd = (item) => {
        const first = isLocal.value ? firstLocalFile.value : null;
        if (first) {
          const inp = first.path;
          const srcExt = extOf(baseFromAnyPath(inp)) || 'mkv';
          const outExt = item.keepExt ? srcExt : (item.outExt || srcExt);
          const out = localOutPath.value || buildLocalOutPath(inp, item.outTag, outExt, csUseTimestamp.value);
          return item.build(quoteWin(inp), quoteWin(out));
        }
        const rawIn = (csInputName.value || 'movie.mkv').trim() || 'movie.mkv';
        const base = baseNameOf(rawIn);
        const srcExt = extOf(rawIn) || 'mkv';
        const ext = item.keepExt ? srcExt : (item.outExt || srcExt);
        const suffix = csUseTimestamp.value ? stampNow() : (item.outTag || 'out');
        const outName = `${base}_${suffix}.${ext}`;
        return item.build(quoteWin(rawIn), quoteWin(outName));
      };

      const csFiltered = computed(() => {
        const q = csQuery.value.trim().toLowerCase();
        return cs.ITEMS.filter((it) => {
          if (csCat.value !== 'all' && it.cat !== csCat.value) return false;
          if (!q) return true;
          const hay = `${it.title} ${it.desc} ${(it.tags || []).join(' ')} ${renderCsCmd(it)}`.toLowerCase();
          return hay.includes(q);
        });
      });

      const fillCsCmd = (item) => {
        const full = renderCsCmd(item);
        const body = full.replace(/^ffmpeg\s+/i, '');
        if (isLocal.value) {
          localCmd.value = body;
          toast(`已填入命令：${item.title}`, 'ok');
        } else {
          rawArgs.value = body;
          toast('已填入本地命令模板（如需直跑请先切换到本地模式）', 'info', 3600);
        }
        window.scrollTo({ top: 0, behavior: 'smooth' });
      };

      const copyCsCmd = async (item) => {
        try {
          await navigator.clipboard.writeText(renderCsCmd(item));
          toast(`已复制：${item.title}`, 'ok');
        } catch (e) {
          toast('复制失败，请手动选中复制', 'warn');
        }
      };

      // ===== 本地文件类型识别 & 快速选择标签 =====
      const detectLocalKind = (item) => {
        if (!item) return 'video';
        const k = detectMediaKind({ name: item.name });
        if (k === 'video' || k === 'audio' || k === 'image') return k;
        if (item.probe) {
          if (item.probe.video) return 'video';
          if (item.probe.audioTracks && item.probe.audioTracks.length) return 'audio';
        }
        return 'video';
      };

      const localFileKind = computed(() => detectLocalKind(firstLocalFile.value));

      const localQuickChips = computed(() => {
        const kind = localFileKind.value;
        const pickFromCs = (map) => {
          const list = [];
          for (const entry of map) {
            const found = cs.ITEMS.find((it) => it.title.includes(entry.match));
            if (found) list.push({ label: entry.label, item: found });
          }
          return list;
        };
        if (kind === 'audio') {
          return [...pickFromCs(QUICK_AUDIO_MAP), ...QUICK_AUDIO_EXTRA.map((x) => ({ label: x.label, item: x }))];
        }
        if (kind === 'image') {
          return QUICK_IMAGE_EXTRA.map((x) => ({ label: x.label, item: x }));
        }
        return [...pickFromCs(QUICK_VIDEO_MAP), ...QUICK_VIDEO_EXTRA.map((x) => ({ label: x.label, item: x }))];
      });

      const applyQuickChip = (chip) => {
        const item = chip.item;
        const first = firstLocalFile.value;
        if (!first) return;
        const inp = first.path;
        const srcExt = extOf(baseFromAnyPath(inp)) || 'mkv';
        const outExt = item.keepExt ? srcExt : (item.outExt || srcExt);
        const out = item.noOut ? '' : (localOutPath.value || buildLocalOutPath(inp, item.outTag, outExt, csUseTimestamp.value));
        const full = item.noOut ? item.build(quoteWin(inp)) : item.build(quoteWin(inp), quoteWin(out));
        localCmd.value = full.replace(/^ffmpeg\s+/i, '');
        toast(`已应用预设：${chip.label}`, 'ok');
      };

      // ===== 音轨与字幕管理（本地模式） =====
      const trackState = reactive({
        filePath: '',
        audioKeep: {},
        audioDefault: -1,
        subKeep: {},
        subDefault: -1,
      });
      const subMeta = reactive({ counting: false, counts: {}, samples: {} });
      const extSubs = ref([]);
      const extSubDefaultPath = ref('');
      const selectedExtSubs = computed(() => extSubs.value.filter((s) => s.selected !== false));

      const localAudioTracks = computed(() => {
        const p = firstLocalFile.value && firstLocalFile.value.probe;
        return (p && Array.isArray(p.audioTracks)) ? p.audioTracks : [];
      });
      const localSubTracks = computed(() => {
        const p = firstLocalFile.value && firstLocalFile.value.probe;
        return (p && Array.isArray(p.subtitleTracks)) ? p.subtitleTracks : [];
      });

      const syncTrackState = () => {
        const f = firstLocalFile.value;
        const path = f ? f.path : '';
        if (!f || !f.probe) {
          trackState.filePath = path;
          trackState.audioKeep = {};
          trackState.audioDefault = -1;
          trackState.subKeep = {};
          trackState.subDefault = -1;
          return;
        }
        const aTracks = f.probe.audioTracks || [];
        const sTracks = f.probe.subtitleTracks || [];
        const ak = {};
        let aDef = -1;
        aTracks.forEach((tr) => {
          ak[tr.idx] = true;
          if (tr.isDefault && aDef < 0) aDef = tr.idx;
        });
        if (aDef < 0 && aTracks.length) aDef = aTracks[0].idx;

        const sk = {};
        let sDef = -1;
        sTracks.forEach((tr) => {
          sk[tr.idx] = true;
          if (tr.isDefault && sDef < 0) sDef = tr.idx;
        });

        trackState.filePath = path;
        trackState.audioKeep = ak;
        trackState.audioDefault = aDef;
        trackState.subKeep = sk;
        trackState.subDefault = sDef;
        subMeta.counts = {};
        subMeta.samples = {};
        sTracks.forEach((tr) => {
          if (tr.frameCount > 0) subMeta.counts[tr.idx] = tr.frameCount;
        });
      };

      const isImageSubCodec = (codec) => /pgs|dvd_subtitle|vobsub|dvb_subtitle/i.test(String(codec || ''));

      const detectSubCounts = async () => {
        const f = firstLocalFile.value;
        if (!f || !localSubTracks.value.length || subMeta.counting) return;
        subMeta.counting = true;
        try {
          for (const tr of localSubTracks.value) {
            if (isImageSubCodec(tr.codec)) {
              subMeta.counts[tr.idx] = -1; // 标记为图像字幕
              continue;
            }
            const res = await fetch(`${localBridge.url}/run`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                args: ['-hide_banner', '-loglevel', 'error', '-i', f.path, '-map', `0:s:${tr.idx}`, '-c:s', 'srt', '-f', 'srt', '-'],
              }),
            });
            const data = await res.json();
            if (!res.ok || !data.job_id) continue;
            let count = 0;
            let sample = '';
            let afterArrow = false;
            await readSseStream(`${localBridge.url}/events/${data.job_id}`, {
              onEvent: (ev, payload) => {
                if (ev !== 'log' || payload.stream !== 'stdout') return;
                const ln = String(payload.line || '').trim();
                if (!ln) return;
                if (ln.includes('-->')) {
                  count++;
                  afterArrow = true;
                } else if (afterArrow && !sample && !/^\d+$/.test(ln)) {
                  sample = ln.replace(/<[^>]+>/g, '').replace(/\{[^}]+\}/g, '').trim();
                  afterArrow = false;
                }
              },
            });
            subMeta.counts[tr.idx] = count;
            if (sample) subMeta.samples[tr.idx] = sample;
          }
          toast('字幕条数检测完成（悬停字幕行可预览首句）', 'ok');
        } catch (e) {
          toast(`检测字幕条数失败：${e.message || e}`, 'warn');
        } finally {
          subMeta.counting = false;
        }
      };

      const SUB_FILTERS = [
        ['字幕文件', ['srt', 'ass', 'ssa', 'vtt', 'sup', 'sub', 'idx']],
        ['所有文件', ['*']],
      ];

      const pickLocalSubs = async () => {
        const first = firstLocalFile.value;
        try {
          const res = await fetch(`${localBridge.url}/dialog/open`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              multiple: true,
              title: '选择本地字幕文件',
              default_dir: first ? dirOf(first.path) : undefined,
              filters: SUB_FILTERS,
            }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
          const picked = data.files || [];
          if (!picked.length) return;
          const exists = new Set(extSubs.value.map((x) => x.path.toLowerCase()));
          let added = 0;
          for (const f of picked) {
            if (exists.has(f.path.toLowerCase())) continue;
            extSubs.value.push({
              id: ++seq,
              path: f.path,
              name: f.name || baseFromAnyPath(f.path),
              size: f.size || 0,
              selected: true,
            });
            added++;
          }
          if (added > 0) {
            if (!extSubDefaultPath.value && extSubs.value.length) {
              extSubDefaultPath.value = extSubs.value[0].path;
            }
            toast(`已添加 ${added} 个外部字幕`, 'ok');
          }
        } catch (e) {
          toast(`选择字幕失败：${e.message || e}`, 'warn');
        }
      };

      const removeExtSub = (idx) => {
        const r = extSubs.value.splice(idx, 1)[0];
        if (r && extSubDefaultPath.value === r.path) {
          extSubDefaultPath.value = '';
        }
      };

      watch(
        () => {
          const f = firstLocalFile.value;
          return f ? `${f.path}::${f.probe ? (f.probe.audioTracks.length + ':' + f.probe.subtitleTracks.length) : 'none'}` : '';
        },
        syncTrackState,
        { immediate: true }
      );

      const audioExtForCodec = (codec) => {
        const c = String(codec || '').toLowerCase();
        if (c.includes('aac')) return 'm4a';
        if (c.includes('eac3')) return 'eac3';
        if (c.includes('ac3')) return 'ac3';
        if (c.includes('dts')) return 'dts';
        if (c.includes('truehd')) return 'thd';
        if (c.includes('opus')) return 'opus';
        if (c.includes('vorbis')) return 'ogg';
        if (c.includes('flac')) return 'flac';
        if (c.includes('mp3')) return 'mp3';
        if (c.startsWith('pcm_')) return 'wav';
        return 'mka';
      };

      const subExportSpec = (codec) => {
        const c = String(codec || '').toLowerCase();
        if (c.includes('subrip') || c === 'srt') return { ext: 'srt', cArg: 'srt' };
        if (c.includes('ass')) return { ext: 'ass', cArg: 'copy' };
        if (c.includes('ssa')) return { ext: 'ssa', cArg: 'copy' };
        if (c.includes('webvtt') || c === 'vtt') return { ext: 'vtt', cArg: 'copy' };
        if (c.includes('pgs')) return { ext: 'sup', cArg: 'copy' };
        if (c.includes('dvd_subtitle') || c.includes('vobsub')) return { ext: 'mkv', cArg: 'copy' };
        return { ext: 'mks', cArg: 'copy' };
      };

      const trackLabel = (tr, kind) => {
        const parts = [`#${tr.idx}`];
        if (tr.lang && tr.lang !== 'und') parts.push(tr.lang);
        if (tr.codec) parts.push(tr.codec);
        if (kind === 'audio') {
          if (tr.channelLayout) parts.push(tr.channelLayout);
          if (tr.bitrate) parts.push(tr.bitrate);
        }
        if (tr.title) parts.push(tr.title);
        return parts.join(' · ');
      };

      const extractSingleAudio = (tr) => {
        const f = firstLocalFile.value;
        if (!f) return;
        const ext = audioExtForCodec(tr.codec);
        const lang = sanitizeName(tr.lang || 'und');
        const out = buildLocalOutPath(f.path, `a${tr.idx}_${lang}`, ext, csUseTimestamp.value);
        localCmd.value = `-hide_banner -y -i ${quoteWin(f.path)} -map 0:a:${tr.idx} -vn -c:a copy ${quoteWin(out)}`;
        toast(`已生成音轨 #${tr.idx} 提取命令（.${ext}）`, 'ok');
      };

      const extractSingleSub = (tr) => {
        const f = firstLocalFile.value;
        if (!f) return;
        const spec = subExportSpec(tr.codec);
        const lang = sanitizeName(tr.lang || 'und');
        const out = buildLocalOutPath(f.path, `s${tr.idx}_${lang}`, spec.ext, csUseTimestamp.value);
        localCmd.value = `-hide_banner -y -i ${quoteWin(f.path)} -map 0:s:${tr.idx} -c:s ${spec.cArg} ${quoteWin(out)}`;
        toast(`已生成字幕 #${tr.idx} 提取命令（.${spec.ext}）`, 'ok');
      };

      const buildTrackArgs = (f, includeExt = true) => {
        const mapArgs = [];
        const dispArgs = [];
        const extInputs = [];
        const hasVideo = !!(f.probe && f.probe.video);
        if (hasVideo) mapArgs.push('-map', '0:v:0');

        const keptAudioRaw = localAudioTracks.value.filter((tr) => trackState.audioKeep[tr.idx]);
        // 把默认音轨排到第 1 位（输出为 a:0），兼容所有忽略 default 标志、只播第 1 轨的播放器
        const keptAudio = [
          ...keptAudioRaw.filter((tr) => tr.idx === trackState.audioDefault),
          ...keptAudioRaw.filter((tr) => tr.idx !== trackState.audioDefault),
        ];
        if (keptAudio.length) {
          keptAudio.forEach((tr) => mapArgs.push('-map', `0:a:${tr.idx}`));
          dispArgs.push('-disposition:a', '0');
          if (keptAudio[0].idx === trackState.audioDefault) {
            dispArgs.push('-disposition:a:0', 'default');
          }
        }

        const extList = includeExt ? selectedExtSubs.value : [];
        const extDefActive = extList.some((s) => s.path === extSubDefaultPath.value);
        const keptSub = localSubTracks.value.filter((tr) => trackState.subKeep[tr.idx]);

        // 统一整理字幕输出顺序：把默认字幕（内嵌或外部）排到第 1 位（输出为 s:0）
        const subItems = [];
        keptSub.forEach((tr) => {
          subItems.push({ mapSpec: `0:s:${tr.idx}`, isDef: !extDefActive && tr.idx === trackState.subDefault });
        });
        extList.forEach((sub, i) => {
          extInputs.push('-i', sub.path);
          subItems.push({ mapSpec: `${i + 1}:0`, isDef: sub.path === extSubDefaultPath.value });
        });
        const orderedSubs = [
          ...subItems.filter((x) => x.isDef),
          ...subItems.filter((x) => !x.isDef),
        ];
        if (orderedSubs.length) {
          orderedSubs.forEach((x) => mapArgs.push('-map', x.mapSpec));
          dispArgs.push('-disposition:s', '0');
          if (orderedSubs[0].isDef) {
            dispArgs.push('-disposition:s:0', 'default');
          }
        }

        return { extInputs, mapArgs, dispArgs, keptAudio, keptSub, extList };
      };

      const isSubExtPath = (p) => /\.(srt|ass|ssa|vtt|sup|sub|idx)$/i.test(String(p || ''));

      const stripOldSubInputs = (args) => {
        const extSet = new Set(extSubs.value.map((x) => x.path.toLowerCase()));
        const out = [];
        let firstInSeen = false;
        for (let i = 0; i < args.length; i++) {
          if (args[i] === '-i' && i + 1 < args.length) {
            const p = args[i + 1];
            if (firstInSeen && (extSet.has(p.toLowerCase()) || isSubExtPath(p))) {
              i++;
              continue;
            }
            firstInSeen = true;
          }
          out.push(args[i]);
        }
        return out;
      };

      const insertAfterLastInput = (args, extraInputs) => {
        if (!extraInputs.length) return args;
        let lastInEnd = -1;
        for (let i = 0; i < args.length - 1; i++) {
          if (args[i] === '-i') lastInEnd = i + 2;
        }
        if (lastInEnd < 0) return [...extraInputs, ...args];
        return [...args.slice(0, lastInEnd), ...extraInputs, ...args.slice(lastInEnd)];
      };

      const buildTrackRemuxOnly = () => {
        const f = firstLocalFile.value;
        if (!f || !f.probe) return;
        const { extInputs, mapArgs, dispArgs, keptAudio, keptSub, extList } = buildTrackArgs(f, true);
        const srcExt = extOf(baseFromAnyPath(f.path)) || 'mkv';
        const hasSpecialSub = keptSub.some((tr) => /pgs|dvd_subtitle|vobsub|ass|ssa/i.test(String(tr.codec || '')))
          || extList.some((s) => /\.(ass|ssa|sup|sub|idx)$/i.test(s.name));
        const outExt = (srcExt === 'mp4' && hasSpecialSub) ? 'mkv' : srcExt;
        const out = localOutPath.value || buildLocalOutPath(f.path, extList.length ? 'sub' : 'tracks', outExt, csUseTimestamp.value);
        const csArgs = (outExt === 'mp4' && extList.length) ? ['-c:v', 'copy', '-c:a', 'copy', '-c:s', 'mov_text'] : ['-c', 'copy'];
        const parts = ['-hide_banner', '-i', f.path, ...extInputs, ...mapArgs, ...csArgs, ...dispArgs, out];
        localCmd.value = parts.map(quoteArgIfNeeded).join(' ');
        toast(`已生成无损改轨命令（${keptAudio.length} 音轨 / ${keptSub.length} 内嵌字幕${extList.length ? ' + ' + extList.length + ' 外部字幕' : ''}）`, 'ok');
      };

      const mergeTracksIntoCmd = () => {
        const f = firstLocalFile.value;
        if (!f || !f.probe) return;
        const raw = localCmd.value.trim();
        if (!raw) return buildTrackRemuxOnly();

        let args = splitShellArgs(raw);
        if (args.length && /^(ffmpeg|ffprobe)(\.exe)?$/i.test(args[0])) args = args.slice(1);
        const lastVal = args[args.length - 1] || '';
        const prevVal = args.length >= 2 ? args[args.length - 2] : '';
        const hasRealOut = args.length >= 2 && !lastVal.startsWith('-') && lastVal !== '-' && prevVal !== '-i' && prevVal !== '-f';
        if (!hasRealOut) return buildTrackRemuxOnly();

        args = stripOldSubInputs(args);
        const { extInputs, mapArgs, dispArgs, keptAudio, keptSub, extList } = buildTrackArgs(f, true);

        // 移除旧的 -map 与 -disposition* 参数
        const cleaned = [];
        let hasCs = false;
        for (let i = 0; i < args.length; i++) {
          const a = args[i];
          if (a === '-map' || a === '-disposition' || a.startsWith('-disposition:')) {
            i++;
            continue;
          }
          if (a === '-c:s' || a === '-scodec' || a === '-codec:s' || a === '-c') hasCs = true;
          cleaned.push(a);
        }

        const outPath = cleaned.pop();
        const outExt = extOf(baseFromAnyPath(outPath)).toLowerCase();
        const totalSub = keptSub.length + extList.length;
        const hasSpecialSub = keptSub.some((tr) => /pgs|dvd_subtitle|vobsub|ass|ssa/i.test(String(tr.codec || '')))
          || extList.some((s) => /\.(ass|ssa|sup|sub|idx)$/i.test(s.name));

        let body = insertAfterLastInput(cleaned, extInputs);
        let extraSub = [];
        if (totalSub > 0 && outExt === 'mp4') {
          if (!hasSpecialSub && extList.length > 0) {
            // MP4 封装外部 SRT/VTT 需要转 mov_text（不能 -c:s copy）
            body = body.map((x, idx) => (idx > 0 && (body[idx - 1] === '-c:s' || body[idx - 1] === '-scodec') ? 'mov_text' : x));
            if (!hasCs) extraSub = ['-c:s', 'mov_text'];
          }
        } else if (totalSub > 0 && !hasCs && outExt !== 'mp4') {
          extraSub = ['-c:s', 'copy'];
        }

        if (totalSub > 0 && outExt === 'mp4' && hasSpecialSub) {
          toast('MP4 不支持拷贝 PGS/ASS 字幕，建议改为 .mkv 或点「提取」单独导出', 'warn', 4800);
        } else {
          toast(`已合并到当前命令（${keptAudio.length} 音轨 / ${keptSub.length} 内嵌字幕${extList.length ? ' + ' + extList.length + ' 外部字幕' : ''}）`, 'ok');
        }

        const merged = [...body, ...mapArgs, ...extraSub, ...dispArgs, outPath];
        localCmd.value = merged.map(quoteArgIfNeeded).join(' ');
      };

      const formatEta = (sec) => {
        if (!isFinite(sec) || sec <= 0) return '';
        const s = Math.round(sec);
        if (s < 60) return `${s}秒`;
        const m = Math.floor(s / 60);
        const rs = s % 60;
        if (m < 60) return rs ? `${m}分${rs}秒` : `${m}分`;
        const h = Math.floor(m / 60);
        const rm = m % 60;
        return rm ? `${h}小时${rm}分` : `${h}小时`;
      };

      const activeOutDur = computed(() => {
        const item = isLocal.value ? firstLocalFile.value : selectedFiles.value[0];
        const total = (item && item.probe && item.probe.durationSec) || 0;
        if (!total) return 0;
        const raw = isLocal.value ? localCmd.value : rawArgs.value;
        const args = splitShellArgs(raw || '');
        let ss = 0; let t = 0; let to = 0;
        for (let i = 0; i < args.length; i++) {
          const a = args[i];
          const nx = i + 1 < args.length ? args[i + 1] : '';
          if (a === '-ss') { ss = parseTimeSec(nx); i++; }
          else if (a === '-t') { t = parseTimeSec(nx); i++; }
          else if (a === '-to') { to = parseTimeSec(nx); i++; }
        }
        let dur = total - ss;
        if (to > ss) dur = Math.min(dur, to - ss);
        if (t > 0) dur = Math.min(dur, t);
        return dur > 0.1 ? dur : total;
      });

      const progressInfo = computed(() => {
        const line = progressLine.value;
        const total = activeOutDur.value;
        if (!line || !total) return null;
        const tm = /time=\s*([0-9:.]+)/i.exec(line);
        if (!tm) return null;
        const cur = parseTimeSec(tm[1]);
        if (!isFinite(cur) || cur <= 0) return null;
        const pct = Math.min(100, Math.max(0, (cur / total) * 100));
        const sp = /speed=\s*([\d.]+)x/i.exec(line);
        const speed = sp ? parseFloat(sp[1]) : 0;
        const remain = Math.max(0, total - cur);
        const etaSec = speed > 0.001 ? remain / speed : 0;

        // 顺便用已写入 size= 按时间比例实时外推最终体积
        let estSizeText = '';
        const sm = /size=\s*([\d.]+)\s*(KiB|kB|MiB|MB|GiB|GB|B)/i.exec(line);
        if (sm && cur >= 5) {
          const v = parseFloat(sm[1]);
          const u = sm[2].toLowerCase();
          const bytes = u === 'gib' ? v * 1024 ** 3
            : u === 'gb' ? v * 1e9
            : u === 'mib' ? v * 1024 ** 2
            : u === 'mb' ? v * 1e6
            : u === 'kib' ? v * 1024
            : u === 'kb' ? v * 1000
            : v;
          if (bytes > 0) estSizeText = formatBytes(Math.round(bytes * (total / cur)));
        }

        return {
          pct,
          pctText: `${pct.toFixed(1)}%`,
          curText: formatDuration(cur),
          totalText: formatDuration(total),
          etaText: etaSec > 0 ? formatEta(etaSec) : '',
          estSizeText,
        };
      });

      // ===== 快捷调整 -preset（联动命令与体积估算） =====
      const SW_PRESETS = [
        { val: 'ultrafast', speed: '最快 ~8×', size: '体积 +50%~100%', tip: '临时预览/粗剪' },
        { val: 'veryfast', speed: '极快 ~4~5×', size: '体积 +25%~40%', tip: '赶时间快速出片' },
        { val: 'fast', speed: '快 ~3×', size: '体积 +15%~20%', tip: '日常挂后台推荐' },
        { val: 'medium', speed: '较快 ~2×', size: '体积 +8%~12%', tip: '速度/体积均衡' },
        { val: 'slow', speed: '基准 1×', size: '体积基准', tip: '画质与体积最香' },
        { val: 'slower', speed: '慢 ~0.5×', size: '体积 -3%~-8%', tip: '极限压体积' },
      ];
      const NV_PRESETS = [
        { val: 'p1', speed: '最快', size: '体积 +20%~30%', tip: '最低延迟' },
        { val: 'p3', speed: '极快', size: '体积 +10%~15%', tip: '速度优先' },
        { val: 'p4', speed: '较快', size: '体积 +5%~8%', tip: '均衡' },
        { val: 'p5', speed: '基准', size: '体积 +2%~4%', tip: '常用推荐' },
        { val: 'p6', speed: '较慢', size: '体积基准', tip: '高质量推荐' },
        { val: 'p7', speed: '最慢', size: '体积 -2%~-5%', tip: '极限画质' },
      ];

      const presetState = computed(() => {
        const raw = activeCmdText.value || '';
        const args = splitShellArgs(raw);
        let cv = '';
        let cur = '';
        for (let i = 0; i < args.length; i++) {
          const a = args[i];
          const nx = i + 1 < args.length ? args[i + 1] : '';
          if (a === '-c:v' || a === '-vcodec' || a === '-codec:v') { cv = nx.toLowerCase(); i++; }
          else if (a === '-preset') { cur = nx.toLowerCase(); i++; }
        }
        if (cv === 'copy' || !cv) return null;
        const isNv = /nvenc/.test(cv);
        const isSw = /libx265|libx264/.test(cv);
        if (!isNv && !isSw) return null;
        const options = isNv ? NV_PRESETS : SW_PRESETS;
        const activeMeta = options.find((o) => o.val === cur) || null;
        return { cv, cur, options, activeMeta, isNv };
      });

      const setCmdPreset = (val) => {
        const raw = activeCmdText.value || '';
        if (!raw.trim()) return;
        let next;
        if (/-preset\s+\S+/i.test(raw)) {
          next = raw.replace(/-preset\s+\S+/i, `-preset ${val}`);
        } else {
          next = raw.replace(/(-(?:c:v|vcodec|codec:v)\s+\S+)/i, `$1 -preset ${val}`);
        }
        activeCmdText.value = next;
      };

      const logText = computed(() => logs.value.join('\n'));
      const isBusy = computed(() => (isLocal.value ? localRunning.value : queueState.running));

      return {
        localBridge, bridgeUrlInput, isLocal, doProbeBridge, toggleMode,
        files, selectedFiles, localFiles, selectedLocalFiles, firstLocalFile, localOutPath,
        localFileKind, localQuickChips, applyQuickChip,
        trackState, localAudioTracks, localSubTracks, trackLabel, subMeta, detectSubCounts,
        extSubs, extSubDefaultPath, selectedExtSubs, pickLocalSubs, removeExtSub,
        extractSingleAudio, extractSingleSub, buildTrackRemuxOnly, mergeTracksIntoCmd,
        pickLocalFiles, pickLocalSave, moveLocalFile, removeLocalFile, clearLocalFiles,
        activeCmdText, logs, logText, progressLine, progressInfo, localResult, revealResult, copyResultPath, useLocalResultAsInput, outputs, previewItem, lastExit, lastKilled,
        WASM_TEMPLATES, detectedOutputs, queueState, localRunning, isBusy,
        sizeEst, sampling, sampleEstimate, runSampleEstimate, presetState, setCmdPreset,
        addFiles, moveFile, removeFile, clearFiles, applyWasmTemplate, run, cancelLocal, useAsInput,
        formatBytes, formatDuration,
        csCategories: cs.CATEGORIES, csCat, csQuery, csInputName, csUseTimestamp, audioGuideOpen,
        csFiltered, renderCsCmd, fillCsCmd, copyCsCmd,
      };
    },
    template: `
      <div class="mp-console-wrap">
        <!-- 顶部运行引擎切换条（默认 WASM，绝不自动探测） -->
        <div class="card mp-bridge-bar">
          <div class="mp-bridge-left">
            <span class="mp-dot" :class="isLocal ? 'is-ready' : 'is-idle'"></span>
            <strong>{{ isLocal ? '本地模式 · ffmpeg.exe' : '浏览器模式 · WASM' }}</strong>
            <span v-if="isLocal && localBridge.ffmpeg" class="mp-bridge-path" :title="localBridge.ffmpeg">
              {{ localBridge.ffmpeg }}
            </span>
            <span v-else-if="localBridge.error" class="mp-bridge-err">{{ localBridge.error }}</span>
          </div>
          <div class="mp-bridge-right">
            <input v-model="bridgeUrlInput" class="input mp-bridge-in"
              placeholder="http://127.0.0.1:26699"
              @keyup.enter="doProbeBridge" />
            <button type="button" class="btn btn-sm" :class="{ 'btn-primary': !isLocal }"
              :disabled="localBridge.probing" @click="doProbeBridge">
              {{ localBridge.probing ? '探测中…' : (localBridge.connected ? '重新探测' : '探测并切换本地') }}
            </button>
            <button v-if="localBridge.connected && isLocal" type="button" class="btn btn-sm" @click="toggleMode('wasm')">
              切回 WASM
            </button>
            <button v-else-if="localBridge.connected && !isLocal" type="button" class="btn btn-sm btn-primary" @click="toggleMode('local')">
              切回本地
            </button>
          </div>
        </div>

        <div class="studio">
          <!-- 左栏：文件箱（本地 / WASM 分开） -->
          <aside class="bin">
            <div v-if="isLocal" class="card">
              <div class="card-hd">
                <span>📂 本地文件</span>
                <button v-if="localFiles.length" type="button" class="btn-link" @click="clearLocalFiles">清空</button>
              </div>
              <button type="button" class="btn btn-primary btn-block" @click="pickLocalFiles">选择本地文件…</button>
              <div v-if="localFiles.length" class="mp-local-list">
                <div v-for="(it, idx) in localFiles" :key="it.id" class="mp-local-item">
                  <div class="mp-local-row">
                    <label class="mp-chk" style="min-width:0;flex:1;">
                      <input type="checkbox" v-model="it.selected" />
                      <span class="mp-local-name" :title="it.path">{{ it.name }}</span>
                    </label>
                    <span class="mp-local-acts">
                      <button type="button" class="btn-link" @click="moveLocalFile(idx, -1)" :disabled="idx === 0">↑</button>
                      <button type="button" class="btn-link" @click="moveLocalFile(idx, 1)" :disabled="idx === localFiles.length - 1">↓</button>
                      <button type="button" class="btn-link warn" @click="removeLocalFile(idx)">×</button>
                    </span>
                  </div>
                  <div class="mp-local-path" :title="it.path">{{ it.path }}</div>
                  <div class="mp-local-meta">
                    <span>{{ formatBytes(it.size) }}</span>
                    <span v-if="it.probing">探测中…</span>
                    <template v-else-if="it.probe">
                      <span v-if="it.probe.durationSec">{{ formatDuration(it.probe.durationSec) }}</span>
                      <span v-if="it.probe.video">{{ it.probe.video.codec }} {{ it.probe.video.width }}×{{ it.probe.video.height }}</span>
                      <span v-if="it.probe.audioTracks && it.probe.audioTracks.length">{{ it.probe.audioTracks.length }} 音轨</span>
                      <span v-if="it.probe.subtitleTracks && it.probe.subtitleTracks.length">{{ it.probe.subtitleTracks.length }} 字幕</span>
                    </template>
                  </div>
                </div>
              </div>
              <div v-else class="mp-hint" style="margin-top:10px;">
                直接读取硬盘真实路径（零拷贝），支持几十 GB 原盘与显卡硬编。
              </div>

              <!-- 音轨与字幕管理（支持提取 / 切换默认 / 合并进当前命令） -->
              <div v-if="firstLocalFile && (localAudioTracks.length || localSubTracks.length)" class="mp-quick-box">
                <div class="mp-quick-hd">🎚️ 音轨与字幕</div>

                <template v-if="localAudioTracks.length">
                  <div class="mp-track-sub-hd">
                    <span class="mp-track-grp">音轨（{{ localAudioTracks.length }}）</span>
                    <span class="mp-track-grp">勾选保留 · 单选默认</span>
                  </div>
                  <div class="mp-track-box">
                    <div v-for="tr in localAudioTracks" :key="'a' + tr.idx" class="mp-track-row" :class="{ 'is-drop': !trackState.audioKeep[tr.idx] }">
                      <input type="checkbox" v-model="trackState.audioKeep[tr.idx]" />
                      <span class="mp-track-main" :title="tr.raw">{{ trackLabel(tr, 'audio') }}</span>
                      <label class="mp-track-def" :title="'设为输出默认音轨'">
                        <input type="radio" name="cli-a-def" :value="tr.idx" v-model="trackState.audioDefault" :disabled="!trackState.audioKeep[tr.idx]" />
                        默认
                      </label>
                      <button type="button" class="btn-link" @click="extractSingleAudio(tr)">提取</button>
                    </div>
                  </div>
                </template>

                <template v-if="localSubTracks.length">
                  <div class="mp-track-sub-hd">
                    <span class="mp-track-grp">字幕（{{ localSubTracks.length }}）</span>
                    <span class="mp-cs-acts">
                      <button type="button" class="btn-link" :disabled="subMeta.counting" @click="detectSubCounts">
                        {{ subMeta.counting ? '检测中…' : '测条数' }}
                      </button>
                      <button v-if="trackState.subDefault >= 0" type="button" class="btn-link" @click="trackState.subDefault = -1">不设默认</button>
                    </span>
                  </div>
                  <div class="mp-track-box">
                    <div v-for="tr in localSubTracks" :key="'s' + tr.idx" class="mp-track-row" :class="{ 'is-drop': !trackState.subKeep[tr.idx] }">
                      <input type="checkbox" v-model="trackState.subKeep[tr.idx]" />
                      <span class="mp-track-main" :title="subMeta.samples[tr.idx] ? tr.raw + '\\n首句：' + subMeta.samples[tr.idx] : tr.raw">
                        {{ trackLabel(tr, 'sub') }}
                      </span>
                      <span v-if="subMeta.counts[tr.idx] !== undefined" class="mp-sub-cnt" :class="{ warn: subMeta.counts[tr.idx] === 0 }">
                        {{ subMeta.counts[tr.idx] < 0 ? '图像' : (subMeta.counts[tr.idx] + ' 条') }}
                      </span>
                      <label class="mp-track-def" :title="'设为输出默认字幕'">
                        <input type="radio" name="cli-s-def" :value="tr.idx" v-model="trackState.subDefault" :disabled="!trackState.subKeep[tr.idx]" @change="extSubDefaultPath = ''" />
                        默认
                      </label>
                      <button type="button" class="btn-link" @click="extractSingleSub(tr)">提取</button>
                    </div>
                  </div>
                </template>

                <div class="mp-track-actions">
                  <button type="button" class="btn btn-sm btn-primary" @click="mergeTracksIntoCmd">合并到当前命令</button>
                  <button type="button" class="btn btn-sm" @click="buildTrackRemuxOnly">仅改轨(无损)</button>
                </div>
              </div>
              <div v-if="firstLocalFile && localQuickChips.length" class="mp-quick-box">
                <div class="mp-quick-hd">
                  ⚡ {{ localFileKind === 'audio' ? '音频快捷预设' : (localFileKind === 'image' ? '图片快捷预设' : '视频快捷预设') }}
                </div>
                <div class="mp-presets mp-quick-chips">
                  <button v-for="c in localQuickChips" :key="c.label" type="button" class="chip" @click="applyQuickChip(c)">
                    {{ c.label }}
                  </button>
                </div>
              </div>
            </div>

            <div v-else class="card">
              <div class="card-hd"><span>📂 MEMFS 媒体箱</span></div>
              <mp-dropzone :compact="files.length > 0"
                title="拖入任意媒体文件"
                sub="第 1 个 → /input/input.bin，第 2 个起 → /input/f2.bin …"
                @files="addFiles">
              </mp-dropzone>
              <mp-filelist :items="files" @move="moveFile" @remove="removeFile" @clear="clearFiles"></mp-filelist>
              <div class="mp-presets">
                <button v-for="t in WASM_TEMPLATES" :key="t.name" type="button" class="chip" @click="applyWasmTemplate(t)">
                  {{ t.name }}
                </button>
              </div>
            </div>
          </aside>

          <!-- 中栏：实时进度 + 日志 + WASM 产物 -->
          <section class="stage">
            <div class="card">
              <div class="card-hd">
                <span>⌨️ 命令实时日志</span>
                <span v-if="lastKilled" class="tag warn">已中止</span>
                <span v-else-if="lastExit !== null" class="tag" :class="lastExit === 0 ? 'ok' : 'warn'">
                  exitCode: {{ lastExit }}
                </span>
              </div>
              <div v-if="progressLine" class="mp-progress-line">
                <template v-if="progressInfo">
                  <div class="mp-prog-top">
                    <span><b>{{ progressInfo.pctText }}</b> · {{ progressInfo.curText }} / {{ progressInfo.totalText }}</span>
                    <span class="mp-prog-extra">
                      <span v-if="progressInfo.etaText">剩余约 <b>{{ progressInfo.etaText }}</b></span>
                      <span v-if="progressInfo.estSizeText">预计 ≈ <b>{{ progressInfo.estSizeText }}</b></span>
                    </span>
                  </div>
                  <div class="mp-prog-track"><div class="mp-prog-bar" :style="{ width: progressInfo.pct + '%' }"></div></div>
                </template>
                <div class="mp-prog-raw">{{ progressLine }}</div>
              </div>
              <div v-if="isLocal && localResult" class="mp-result-box">
                <div class="mp-result-hd">
                  <span>✅ 转换完成：<strong>{{ localResult.name }}</strong></span>
                  <span class="mp-cs-acts">
                    <button type="button" class="btn-link" @click="useLocalResultAsInput">作为输入</button>
                    <button type="button" class="btn-link" @click="copyResultPath">复制路径</button>
                    <button type="button" class="btn-link" @click="revealResult">打开目录</button>
                  </span>
                </div>
                <div class="mp-local-path" :title="localResult.path">{{ localResult.path }}</div>
                <div class="mp-result-meta">
                  <span><b>{{ formatBytes(localResult.size) }}</b></span>
                  <span v-if="localResult.srcSize">原片 {{ formatBytes(localResult.srcSize) }}</span>
                  <span v-if="localResult.diffPct !== null" :class="localResult.diffPct <= 0 ? 'ok' : 'warn'">
                    {{ localResult.diffPct <= 0 ? '省 ' + Math.abs(localResult.diffPct) + '%' : '增 ' + localResult.diffPct + '%' }}
                  </span>
                  <span v-if="localResult.elapsedSec">耗时 {{ localResult.elapsedSec }}s</span>
                  <span v-if="localResult.probing">探测参数中…</span>
                  <template v-else-if="localResult.probe">
                    <span v-if="localResult.probe.video">{{ localResult.probe.video.codec }} {{ localResult.probe.video.width }}×{{ localResult.probe.video.height }}</span>
                    <span v-if="localResult.probe.durationSec">{{ formatDuration(localResult.probe.durationSec) }}</span>
                    <span v-if="localResult.probe.bitrate">{{ localResult.probe.bitrate }}</span>
                    <span v-if="localResult.probe.audioTracks && localResult.probe.audioTracks.length">{{ localResult.probe.audioTracks.length }} 音轨</span>
                  </template>
                </div>
              </div>
              <pre class="mp-log-pre mp-log-tall">{{ logText || '点击右侧「执行命令」后在此实时显示 FFmpeg 输出…' }}</pre>
            </div>

            <mp-outputs v-if="!isLocal" :items="outputs" @preview="previewItem = $event"
              @use-input="useAsInput"
              @remove="outputs.splice($event, 1)"
              @clear="outputs.forEach(o => { try { URL.revokeObjectURL(o.url); } catch(e){} }); outputs = []">
            </mp-outputs>
          </section>

          <!-- 右栏：参数检查器 + 体积估算 -->
          <aside class="inspector">
            <div class="card">
              <div class="card-hd"><span>⚙️ 参数检查器</span></div>
              <mp-field :label="isLocal ? 'FFmpeg 参数（支持完整命令，自动去掉开头 ffmpeg）' : 'FFmpeg 参数（不含开头的 ffmpeg）'"
                :hint="isLocal ? '可从下方常见命令一键填入' : '产物请写到 /output/xxx'">
                <textarea v-model="activeCmdText" rows="7" class="input mp-mono-ta" spellcheck="false"></textarea>
              </mp-field>

              <div v-if="presetState" class="mp-preset-bar">
                <div class="mp-preset-hd">
                  <span>编码 preset</span>
                  <span v-if="presetState.activeMeta" class="mp-preset-cur">
                    {{ presetState.activeMeta.speed }} · {{ presetState.activeMeta.size }}
                  </span>
                  <span v-else-if="presetState.cur" class="mp-preset-cur">当前：{{ presetState.cur }}</span>
                  <span v-else class="mp-preset-cur">未显式指定（点选添加）</span>
                </div>
                <div class="mp-presets mp-preset-chips">
                  <button v-for="o in presetState.options" :key="o.val" type="button"
                    class="chip" :class="{ on: presetState.cur === o.val }"
                    :title="o.speed + ' · ' + o.size + '（' + o.tip + '）'"
                    @click="setCmdPreset(o.val)">
                    {{ o.val }}
                  </button>
                </div>
                <div v-if="presetState.activeMeta" class="mp-preset-tip">
                  💡 {{ presetState.activeMeta.tip }}（相对 {{ presetState.isNv ? 'p6' : 'slow' }} 基准）
                </div>
              </div>

              <div v-if="isLocal" class="mp-out-pick">
                <div class="mp-out-pick-row">
                  <button type="button" class="btn btn-sm" @click="pickLocalSave">选择输出…</button>
                  <button type="button" class="btn btn-sm" @click="pickLocalSubs">选择字幕…</button>
                  <button v-if="localOutPath" type="button" class="btn-link warn" @click="localOutPath = ''">清除输出</button>
                </div>
                <div v-if="localOutPath" class="mp-out-path" :title="localOutPath">输出：{{ localOutPath }}</div>
                <div v-if="extSubs.length" class="mp-extsub-box">
                  <div class="mp-track-sub-hd" style="margin-top:0;">
                    <span class="mp-track-grp">外部字幕（已选 {{ selectedExtSubs.length }}/{{ extSubs.length }}）</span>
                    <button type="button" class="btn-link" @click="mergeTracksIntoCmd">合并到命令</button>
                  </div>
                  <div v-for="(s, idx) in extSubs" :key="s.id" class="mp-track-row" :class="{ 'is-drop': !s.selected }">
                    <input type="checkbox" v-model="s.selected" />
                    <span class="mp-track-main" :title="s.path">{{ s.name }}</span>
                    <label class="mp-track-def" title="设为默认字幕">
                      <input type="radio" name="cli-ext-s-def" :value="s.path" v-model="extSubDefaultPath" :disabled="!s.selected" @change="trackState.subDefault = -1" />
                      默认
                    </label>
                    <button type="button" class="btn-link warn" @click="removeExtSub(idx)">×</button>
                  </div>
                </div>
              </div>

              <div v-if="!isLocal && detectedOutputs.length" class="mp-hint-ok">
                将自动收集产物：{{ detectedOutputs.join(', ') }}
              </div>

              <!-- 体积估算卡片 -->
              <div v-if="sizeEst" class="mp-est-box">
                <div class="mp-est-hd">
                  <span>预计输出体积</span>
                  <span class="tag info">{{ sizeEst.isExact ? '精确' : '估算' }}</span>
                </div>
                <div class="mp-est-val">
                  <template v-if="sizeEst.isExact">≈ {{ formatBytes(sizeEst.lowBytes) }}</template>
                  <template v-else>{{ formatBytes(sizeEst.lowBytes) }} ~ {{ formatBytes(sizeEst.highBytes) }}</template>
                  <span v-if="sizeEst.ratioPct" class="mp-est-pct">（约原片 {{ sizeEst.ratioPct }}%）</span>
                </div>
                <div v-if="sizeEst.notes && sizeEst.notes.length" class="mp-est-note">
                  {{ sizeEst.notes.join(' · ') }}
                </div>
                <div v-if="sampleEstimate" class="mp-est-sample">
                  🎯 试压 {{ sampleEstimate.sampleSec }}s（@{{ formatDuration(sampleEstimate.startSec) }}）外推：
                  <strong>{{ formatBytes(sampleEstimate.estBytes) }}</strong>
                  <span v-if="sampleEstimate.ratioPct">（{{ sampleEstimate.ratioPct }}%）</span>
                </div>
                <button v-if="isLocal && !sizeEst.isCopyAll" type="button" class="btn btn-sm btn-block"
                  style="margin-top:6px;" :disabled="sampling || localRunning" @click="runSampleEstimate">
                  {{ sampling ? '试压估算中…' : '试压 10 秒精准估算' }}
                </button>
              </div>

              <div class="mp-action-bar">
                <button type="button" class="btn btn-primary btn-block"
                  :disabled="isBusy || (!isLocal && !selectedFiles.length)" @click="run">
                  {{ isBusy ? '执行中…' : '执行命令' }}
                </button>
                <button v-if="isLocal && localRunning" type="button" class="btn btn-block warn" style="margin-top:6px;" @click="cancelLocal">
                  中止任务
                </button>
              </div>
            </div>
          </aside>
        </div>

        <!-- 底部平铺合并：常见命令模板 -->
        <section class="mp-cmdsheet mp-console-cs">
          <div class="card">
            <div class="card-hd">
              <span>📖 常见 FFmpeg 命令模板</span>
              <span class="tag ok">共 {{ csFiltered.length }} 条</span>
            </div>
            <div class="mp-cs-guide" :class="{ open: audioGuideOpen }">
              <button type="button" class="mp-cs-guide-hd" @click="audioGuideOpen = !audioGuideOpen">
                <span class="mp-cs-guide-sum">
                  <span>{{ audioGuideOpen ? '▾' : '▸' }}</span>
                  <strong>音轨压缩省空间参考（1.5h 单轨）</strong>：
                  TrueHD/DTS-HD/DTS 可省 600MB~2.5GB，AC3/AAC 直接 <code>-c:a copy</code>
                </span>
                <span class="mp-cs-guide-act">{{ audioGuideOpen ? '收起' : '展开详情' }}</span>
              </button>
              <div v-show="audioGuideOpen" class="mp-cs-guide-bd">
                <div class="mp-cs-tbl-wrap">
                  <table class="mp-cs-tbl">
                    <thead>
                      <tr>
                        <th>原音轨类型</th><th>常见码率</th><th>1.5h 原体积</th>
                        <th>转 EAC3 640k</th><th>转 EAC3 384k</th><th>转 AAC 192k 2.0</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr><td><b>TrueHD / DTS-HD MA</b></td><td>2000~4000 kbps</td><td>1.3 ~ 2.6 GB</td><td class="ok">省 900MB ~ 2.2GB</td><td class="ok">省 1.0 ~ 2.4GB</td><td class="ok">省 1.2 ~ 2.5GB</td></tr>
                      <tr><td><b>DTS</b></td><td>~1509 kbps</td><td>约 995 MB</td><td class="ok">省 ~570 MB</td><td class="ok">省 ~740 MB</td><td class="ok">省 ~870 MB</td></tr>
                      <tr><td><b>AC3 5.1</b></td><td>448~640 kbps</td><td>295 ~ 422 MB</td><td class="muted">直接 copy</td><td>省 40~170 MB</td><td>省 170~295 MB</td></tr>
                      <tr><td><b>AAC / AC3 2.0</b></td><td>128~192 kbps</td><td>84 ~ 127 MB</td><td class="warn">会变大</td><td class="warn">会变大</td><td class="muted">直接 copy</td></tr>
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
            <div class="mp-cs-bar">
              <mp-seg v-model="csCat" :options="csCategories"></mp-seg>
              <div class="mp-cs-inputs">
                <label v-if="!isLocal || !firstLocalFile" class="mp-cs-lbl">输入文件名
                  <input v-model="csInputName" class="input mp-cs-in" placeholder="movie.mkv" />
                </label>
                <label class="mp-cs-lbl">搜索
                  <input v-model="csQuery" class="input mp-cs-in" placeholder="x265 / 4K / 字幕 / opus…" />
                </label>
                <label class="mp-chk" title="开启后输出名自动带 yyyyMMddHHmmss 时间戳">
                  <input type="checkbox" v-model="csUseTimestamp" /> 输出加时间戳
                </label>
              </div>
            </div>
          </div>

          <div class="mp-cs-grid">
            <div v-for="it in csFiltered" :key="it.title" class="card mp-cs-card">
              <div class="mp-cs-hd">
                <div class="mp-cs-title">{{ it.title }}</div>
                <span class="mp-cs-acts">
                  <button type="button" class="btn btn-sm btn-primary" @click="fillCsCmd(it)">填入命令</button>
                  <button type="button" class="btn btn-sm" @click="copyCsCmd(it)">复制</button>
                </span>
              </div>
              <div class="mp-cs-desc">{{ it.desc }}</div>
              <div v-if="it.tags && it.tags.length" class="mp-cs-tags">
                <span v-for="tg in it.tags" :key="tg" class="tag info">{{ tg }}</span>
              </div>
              <pre class="mp-cmdbar-code mp-cs-code">{{ renderCsCmd(it) }}</pre>
            </div>
          </div>

          <div v-if="!csFiltered.length" class="card mp-empty-stage">
            <div class="mp-empty-title">没有找到匹配的命令</div>
            <div class="mp-empty-sub">换个关键词或切换到「全部」分类试试。</div>
          </div>
        </section>

        <mp-modal :item="previewItem" @close="previewItem = null"></mp-modal>
      </div>`,
  };

  G.ConsolePage = ConsolePage;
})();
