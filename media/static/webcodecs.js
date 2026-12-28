/* 浏览器原生 WebCodecs（VideoDecoder + OffscreenCanvas + VideoEncoder）H.264 硬编极速通道。
   零外部 JS 依赖：复用现有 ffmpeg.wasm 做极速 -c copy 解包与混流，仅把最慢的视频帧压制交给显卡/核显。
   任何环节不支持时抛错，由 page.video.js 自动回退到 ffmpeg.wasm 软编。 */
(function () {
  'use strict';

  const { runOnce, buildAtempoChain, pushLog, MISSING_FILTERS, extractErrorLine, estimateVideoBitrate } = window.MpCore;

  const isSupported = () => (
    typeof VideoDecoder === 'function'
    && typeof VideoEncoder === 'function'
    && typeof EncodedVideoChunk === 'function'
    && typeof VideoFrame === 'function'
    && typeof OffscreenCanvas === 'function'
    && typeof createImageBitmap === 'function'
  );

  const even = (n) => Math.max(2, Math.round(n / 2) * 2);

  /** 解析 H.264 Annex-B 码流：提取 SPS codec 字符串并切分为 Access Units（帧） */
  const parseAnnexB = (bytes) => {
    const n = bytes.length;
    const nals = [];
    let i = 0;
    const findStart = (from) => {
      for (let p = from; p <= n - 3; p++) {
        if (bytes[p] === 0 && bytes[p + 1] === 0) {
          if (bytes[p + 2] === 1) return { pos: p, len: 3 };
          if (p <= n - 4 && bytes[p + 2] === 0 && bytes[p + 3] === 1) return { pos: p, len: 4 };
        }
      }
      return null;
    };
    let cur = findStart(0);
    while (cur) {
      const dataStart = cur.pos + cur.len;
      const next = findStart(dataStart);
      const dataEnd = next ? next.pos : n;
      if (dataEnd > dataStart) {
        nals.push({ start: cur.pos, end: dataEnd, hdr: bytes[dataStart], firstByte: bytes[dataStart + 1] || 0 });
      }
      cur = next;
    }

    let spsCodec = 'avc1.640028';
    for (const nal of nals) {
      if ((nal.hdr & 0x1f) === 7 && nal.end - nal.start >= 7) {
        // 找起始码后的 SPS 字节：profile_idc, constraint_set_flags, level_idc
        let s = nal.start + 3;
        if (bytes[nal.start + 2] === 0) s = nal.start + 4;
        const p = bytes[s + 1];
        const c = bytes[s + 2];
        const l = bytes[s + 3];
        if (p !== undefined && c !== undefined && l !== undefined) {
          const hex = (v) => v.toString(16).padStart(2, '0').toUpperCase();
          spsCodec = `avc1.${hex(p)}${hex(c)}${hex(l)}`;
        }
        break;
      }
    }

    // 切分 Access Unit（帧）
    const aus = [];
    let auStart = -1;
    let hasVcl = false;
    let isKey = false;
    const flushAu = (endPos) => {
      if (auStart >= 0 && hasVcl && endPos > auStart) {
        aus.push({ data: bytes.subarray(auStart, endPos), isKey });
      }
      auStart = -1;
      hasVcl = false;
      isKey = false;
    };

    for (const nal of nals) {
      const t = nal.hdr & 0x1f;
      if (t === 9) { // AUD：明确的新帧边界
        flushAu(nal.start);
        auStart = nal.start;
        continue;
      }
      if (hasVcl && (t === 7 || t === 8 || t === 6 || ((t === 1 || t === 5) && (nal.firstByte & 0x80)))) {
        flushAu(nal.start);
      }
      if (auStart < 0) auStart = nal.start;
      if (t === 5) { hasVcl = true; isKey = true; }
      else if (t === 1) { hasVcl = true; }
    }
    flushAu(n);
    return { spsCodec, aus };
  };

  /** 探测当前设备支持的硬件加速 H.264 VideoEncoder 配置 */
  const pickEncoderConfig = async (width, height, bitrate, framerate) => {
    const area = width * height;
    const candidates = area > 1920 * 1080
      ? ['avc1.640033', 'avc1.640032', 'avc1.64002A', 'avc1.4D4033', 'avc1.42E02A']
      : ['avc1.640028', 'avc1.640029', 'avc1.64002A', 'avc1.640033', 'avc1.4D4028', 'avc1.4D402A', 'avc1.4D4033', 'avc1.42E01F', 'avc1.42E02A'];
    // 优先尝试 quality + VBR 模式（静止录屏压缩率高、不虚胖），不支持时逐级回退
    const modeAttempts = [
      { latencyMode: 'quality', bitrateMode: 'variable' },
      { latencyMode: 'quality' },
      { latencyMode: 'realtime' },
    ];
    for (const modeOpt of modeAttempts) {
      for (const codec of candidates) {
        const cfg = {
          codec,
          width,
          height,
          bitrate: Math.max(150_000, Math.round(bitrate)),
          framerate,
          avc: { format: 'annexb' },
          hardwareAcceleration: 'prefer-hardware',
          ...modeOpt,
        };
        try {
          const res = await VideoEncoder.isConfigSupported(cfg);
          if (res && res.supported) return res.config || cfg;
        } catch (e) {}
      }
    }
    return null;
  };

  /** 计算画布与裁剪/缩放几何参数（对齐 page.video.js 的 buildSimpleVfs） */
  const computeGeometry = (srcW, srcH, form) => {
    let cropX = 0, cropY = 0, cropW = srcW, cropH = srcH;
    if (form.customCrop && /^\d+:\d+:\d+:\d+$/.test(form.customCrop.trim())) {
      const [cw, ch, cx, cy] = form.customCrop.trim().split(':').map(Number);
      if (cw > 0 && ch > 0) {
        cropW = Math.min(cw, srcW);
        cropH = Math.min(ch, srcH);
        cropX = Math.min(cx, Math.max(0, srcW - cropW));
        cropY = Math.min(cy, Math.max(0, srcH - cropH));
      }
    } else if (form.aspectMode && form.aspectMode.startsWith('crop-')) {
      const ratioMap = { 'crop-16-9': 16 / 9, 'crop-9-16': 9 / 16, 'crop-1-1': 1 };
      const r = ratioMap[form.aspectMode];
      if (r) {
        if (cropW / cropH > r) {
          const nw = even(cropH * r);
          cropX += Math.floor((cropW - nw) / 2);
          cropW = nw;
        } else {
          const nh = even(cropW / r);
          cropY += Math.floor((cropH - nh) / 2);
          cropH = nh;
        }
      }
    }

    const rot = Number(form.rotate || 0);
    const swap = rot === 90 || rot === 270;
    let rw = swap ? cropH : cropW;
    let rh = swap ? cropW : cropH;

    // 缩放
    if (form.scaleMode === 'preset' && form.scaleH !== '0') {
      const th = Number(form.scaleH);
      if (th > 0 && rh > 0) { rw = even(rw * (th / rh)); rh = even(th); }
    } else if (form.scaleMode === 'exact' && (form.scaleW > 0 || form.scaleCustomH > 0)) {
      const tw = Number(form.scaleW) || 0;
      const th = Number(form.scaleCustomH) || 0;
      if (tw > 0 && th > 0) { rw = even(tw); rh = even(th); }
      else if (tw > 0) { rh = even(rh * (tw / rw)); rw = even(tw); }
      else if (th > 0) { rw = even(rw * (th / rh)); rh = even(th); }
    } else if (form.scaleMode === 'max' && (form.maxW > 0 || form.maxH > 0)) {
      const mw = Number(form.maxW) || Infinity;
      const mh = Number(form.maxH) || Infinity;
      const scale = Math.min(1, mw / rw, mh / rh);
      rw = even(rw * scale);
      rh = even(rh * scale);
    }

    // 填充黑边 / 模糊背景
    let outW = even(rw), outH = even(rh);
    const padRatioMap = { 'pad-16-9': 16 / 9, 'pad-9-16': 9 / 16, 'pad-1-1': 1, 'blur-9-16': 9 / 16 };
    const pr = padRatioMap[form.aspectMode];
    if (pr) {
      if (outW / outH > pr) outH = even(outW / pr);
      else outW = even(outH * pr);
    }

    return { cropX, cropY, cropW, cropH, rot, drawW: even(rw), drawH: even(rh), outW, outH };
  };

  /** 计算目标码率（bps），支持「保持原画质(match)」并对 CRF 模式按源码率封顶防虚胖 */
  const computeBitrate = (outW, outH, form, outSpanSec, item) => {
    if (form.rateMode === 'size' && form.targetMB > 0) {
      const dur = outSpanSec || 30;
      const totalKbps = Math.max(150, Math.floor((form.targetMB * 8192) / dur));
      const aKbps = form.aMode === 'mute' ? 0 : (parseInt(form.aBitrate, 10) || 128);
      return Math.max(120, totalKbps - aKbps) * 1000;
    }
    const vInfo = item && item.probe && item.probe.video;
    const srcBps = estimateVideoBitrate(item);
    const scaleRatio = (vInfo && vInfo.width > 0 && vInfo.height > 0)
      ? Math.min(1.5, (outW * outH) / (vInfo.width * vInfo.height))
      : 1;

    if (form.rateMode === 'match') {
      if (srcBps > 0) {
        return Math.max(150_000, Math.round(srcBps * scaleRatio * 1.1));
      }
      const pixelRatio = (outW * outH) / (1920 * 1080);
      return Math.max(200_000, Math.round(2_200_000 * pixelRatio));
    }

    const base1080 = 3_800_000;
    const pixelRatio = (outW * outH) / (1920 * 1080);
    const crfFactor = Math.pow(2, (23 - Number(form.crf || 23)) / 6);
    let target = base1080 * pixelRatio * crfFactor;
    if (srcBps > 0) {
      // 防止低码率录屏/课件视频被硬编拉到 3.8Mbps 虚胖
      target = Math.min(target, srcBps * scaleRatio * 1.25 * Math.min(2, crfFactor));
    }
    return Math.max(150_000, Math.round(target));
  };

  /** 把 WebCodecs 编码出的 VP9 裸帧打包为 IVF 容器（供 ffmpeg.wasm -f ivf -c:v copy 极速混流成 WebM） */
  const packIvf = (frames, width, height, fps) => {
    const fpsNum = Math.max(1, Math.round((Number(fps) || 30) * 1000));
    const fpsDen = 1000;
    const totalBytes = 32 + frames.reduce((s, f) => s + 12 + f.length, 0);
    const out = new Uint8Array(totalBytes);
    const dv = new DataView(out.buffer);
    out[0] = 0x44; out[1] = 0x4b; out[2] = 0x49; out[3] = 0x46; // 'DKIF'
    dv.setUint16(4, 0, true);
    dv.setUint16(6, 32, true);
    out[8] = 0x56; out[9] = 0x50; out[10] = 0x39; out[11] = 0x30; // 'VP90'
    dv.setUint16(12, width, true);
    dv.setUint16(14, height, true);
    dv.setUint32(16, fpsNum, true);
    dv.setUint32(20, fpsDen, true);
    dv.setUint32(24, frames.length, true);
    dv.setUint32(28, 0, true);
    let off = 32;
    for (let i = 0; i < frames.length; i++) {
      const f = frames[i];
      dv.setUint32(off, f.length, true);
      dv.setUint32(off + 4, i >>> 0, true);
      dv.setUint32(off + 8, Math.floor(i / 4294967296) >>> 0, true);
      out.set(f, off + 12);
      off += 12 + f.length;
    }
    return out;
  };

  /** 探测当前设备支持的 VP9 VideoEncoder 配置（优先硬件加速，不支持时回退浏览器内置 libvpx） */
  const pickVp9EncoderConfig = async (width, height, bitrate, framerate) => {
    const area = width * height;
    const candidates = area > 1920 * 1080
      ? ['vp09.00.51.08', 'vp09.00.50.08', 'vp09.00.41.08']
      : ['vp09.00.41.08', 'vp09.00.40.08', 'vp09.00.31.08', 'vp09.00.50.08', 'vp09.00.51.08'];
    const hwAttempts = ['prefer-hardware', 'no-preference'];
    const modeAttempts = [
      { latencyMode: 'quality', bitrateMode: 'variable' },
      { latencyMode: 'quality' },
      { latencyMode: 'realtime' },
    ];
    for (const hw of hwAttempts) {
      for (const modeOpt of modeAttempts) {
        for (const codec of candidates) {
          const cfg = {
            codec,
            width,
            height,
            bitrate: Math.max(150_000, Math.round(bitrate)),
            framerate,
            hardwareAcceleration: hw,
            ...modeOpt,
          };
          try {
            const res = await VideoEncoder.isConfigSupported(cfg);
            if (res && res.supported) return res.config || cfg;
          } catch (e) {}
        }
      }
    }
    return null;
  };

  const H264_CONTAINERS = new Set(['mp4', 'mov', 'mkv', 'avi', 'flv', 'ts']);

  /** 判断当前任务是否适合走 WebCodecs 极速通道（H.264 容器或 WebM VP9） */
  const canAccelerate = (item, form, outExt, extra) => {
    if (!isSupported()) return false;
    if (form.mode !== 'trim' || form.copyStream) return false;
    const ext = String(outExt || '').toLowerCase();
    const isWebm = ext === 'webm';
    if (!isWebm) {
      if (form.hwAccel === false) return false;
      if (form.vCodec !== 'libx264') return false;
      if (!H264_CONTAINERS.has(ext)) return false;
    }
    if (form.extraArgs && form.extraArgs.trim()) return false;
    if (extra && extra.subFile) return false;
    const v = item && item.probe && item.probe.video;
    if (!v || !v.width || !v.height) return false;
    // 当前零库方案先支持 H.264 输入（覆盖绝大多数 MP4/MOV/MKV 素材）
    if (String(v.codec || '').toLowerCase() !== 'h264') return false;
    return true;
  };

  /** 执行 WebCodecs 硬件加速 H.264 转码并由 ffmpeg.wasm 极速混流 */
  const transcodeH264 = async ({ item, form, trimStart, trimEnd, wmFile, bgmFile, outPath, outputHandle = null }) => {
    const tAll = performance.now();
    const vInfo = item.probe.video;
    const srcFps = vInfo.fps > 0 && vInfo.fps <= 120 ? vInfo.fps : 30;
    const outFps = form.fps !== '0' ? Number(form.fps) : srcFps;
    const startSec = trimStart !== undefined ? Number(trimStart) : 0;
    const endSec = trimEnd !== undefined ? Number(trimEnd) : 0;
    const span = (endSec > startSec) ? Number((endSec - startSec).toFixed(3)) : 0;
    const speed = Number(form.speed) || 1;
    const durLimit = span || item.probe.durationSec || 0;
    const outSpan = span > 0 && Math.abs(speed - 1) > 0.01 ? Number((span / speed).toFixed(3)) : span;
    const fadeOutDur = outSpan || (durLimit ? durLimit / speed : 0);

    const outExtEarly = String(outPath.split('.').pop() || '').toLowerCase();
    const isWebm = outExtEarly === 'webm';
    const geom = computeGeometry(vInfo.width, vInfo.height, form);
    const bitrate = computeBitrate(geom.outW, geom.outH, form, fadeOutDur, item);
    const encCfg = isWebm
      ? await pickVp9EncoderConfig(geom.outW, geom.outH, bitrate, outFps)
      : await pickEncoderConfig(geom.outW, geom.outH, bitrate, outFps);
    if (!encCfg) throw new Error(isWebm ? '当前浏览器不支持 WebCodecs VP9 编码' : '当前设备不支持 WebCodecs H.264 硬件编码');

    pushLog(`[webcodecs] 启用 ${isWebm ? 'VP9 WebM 编码' : '显卡硬编'} (${encCfg.codec} ${geom.outW}x${geom.outH} @ ${Math.round(bitrate / 1000)}kbps)`);

    // 1) ffmpeg.wasm 极速 -c copy 抽裸 H.264 流（< 1s）
    //    -ss 放 -i 前会从 startSec 之前最近关键帧起跳，因此 raw.h264 实际时长 = 预卷 + expectedSpan；
    //    解码后通过帧数差算出 preRoll 并丢弃预卷帧，实现帧级精确裁剪与音画同步。
    const demuxArgs = ['-hide_banner', '-y', '-threads', '1'];
    if (startSec > 0) demuxArgs.push('-ss', String(startSec));
    demuxArgs.push('-i', '/input/input.bin');
    if (span > 0) demuxArgs.push('-t', String(span));
    demuxArgs.push('-an', '-c:v', 'copy', '-bsf:v', 'h264_mp4toannexb', '-f', 'h264', '/output/raw.h264');

    const demuxRes = await runOnce({
      files: [item.file],
      args: demuxArgs,
      outputs: ['/output/raw.h264'],
      silentLog: true,
      stallMs: 60000,
    });
    if (demuxRes.exitCode !== 0 || !demuxRes.outputs.length) {
      const tail = (demuxRes.logs || []).slice(-3).join(' | ');
      throw new Error('抽取 H.264 码流失败' + (tail ? ` (${tail})` : ''));
    }

    const rawOut = demuxRes.outputs[0];
    const rawBytes = rawOut.file ? new Uint8Array(await rawOut.file.arrayBuffer()) : new Uint8Array(rawOut.data);
    const { spsCodec, aus } = parseAnnexB(rawBytes);
    if (!aus.length) throw new Error('未解析到有效 H.264 视频帧');

    let skipSec = 0;
    if (startSec > 0) {
      const totalDur = item.probe.durationSec || 0;
      const expectedSpan = span > 0
        ? (totalDur > startSec ? Math.min(span, totalDur - startSec) : span)
        : (totalDur > startSec ? totalDur - startSec : 0);
      if (expectedSpan > 0) {
        const rawDur = aus.length / srcFps;
        const diff = rawDur - expectedSpan;
        if (diff > 0.05 && diff < 30) skipSec = diff;
      }
    }

    const decSupport = await VideoDecoder.isConfigSupported({ codec: spsCodec });
    if (!decSupport || !decSupport.supported) {
      throw new Error(`WebCodecs 不支持解码 ${spsCodec}`);
    }

    // 水印预加载
    let wmBitmap = null;
    if (wmFile) wmBitmap = await createImageBitmap(wmFile);

    const hasColorFilter = Math.abs(form.brightness) > 0.01
      || Math.abs(form.contrast - 1) > 0.01
      || Math.abs(form.saturation - 1) > 0.01;
    const directPass = !wmBitmap
      && geom.cropX === 0 && geom.cropY === 0
      && geom.cropW === vInfo.width && geom.cropH === vInfo.height
      && geom.outW === vInfo.width && geom.outH === vInfo.height
      && geom.rot === 0 && !form.hflip && !form.vflip
      && (!form.aspectMode || form.aspectMode === 'none')
      && !hasColorFilter
      && !(form.fadeSec > 0);

    // 2) WebCodecs 解码 →（可选 OffscreenCanvas 渲染）→ 硬件 H.264 编码
    const canvas = directPass ? null : new OffscreenCanvas(geom.outW, geom.outH);
    const ctx = canvas ? canvas.getContext('2d', { alpha: false }) : null;
    const encodedChunks = [];
    let encError = null;
    let decError = null;

    const encoder = new VideoEncoder({
      output: (chunk) => {
        const buf = new Uint8Array(chunk.byteLength);
        chunk.copyTo(buf);
        encodedChunks.push(buf);
      },
      error: (e) => { encError = e; },
    });
    encoder.configure(encCfg);

    const frameDurUs = Math.round(1_000_000 / srcFps);
    const outFrameDurUs = Math.round(1_000_000 / outFps);
    let lastOutTs = -Infinity;
    let outIndex = 0;
    const keyInterval = Math.max(1, Math.round(outFps * 2));
    const totalOutDurUs = fadeOutDur > 0 ? fadeOutDur * 1_000_000 : 0;

    // 预构建 CSS 滤镜（亮度/对比度/饱和度）
    const filters = [];
    if (Math.abs(form.brightness) > 0.01) filters.push(`brightness(${(1 + Number(form.brightness)).toFixed(2)})`);
    if (Math.abs(form.contrast - 1) > 0.01) filters.push(`contrast(${Number(form.contrast).toFixed(2)})`);
    if (Math.abs(form.saturation - 1) > 0.01) filters.push(`saturate(${Number(form.saturation).toFixed(2)})`);
    const baseFilter = filters.length ? filters.join(' ') : 'none';

    const skipUs = Math.round(skipSec * 1_000_000);
    const drawFrame = (vf) => {
      const rawTs = vf.timestamp || 0;
      if (skipUs > 0 && rawTs < skipUs - frameDurUs * 0.4) {
        return; // 丢弃关键帧到 startSec 之间的预卷帧
      }
      const tsUs = Math.round(Math.max(0, rawTs - skipUs) / speed);
      if (form.fps !== '0' && outFps < srcFps && tsUs - lastOutTs < outFrameDurUs * 0.9) {
        return; // 降帧丢弃
      }
      lastOutTs = tsUs;
      const outTs = Math.round(outIndex * outFrameDurUs);

      if (directPass) {
        const outVf = new VideoFrame(vf, { timestamp: outTs, duration: outFrameDurUs });
        try {
          encoder.encode(outVf, { keyFrame: outIndex % keyInterval === 0 });
          outIndex += 1;
        } finally {
          outVf.close();
        }
        return;
      }

      ctx.save();
      ctx.globalAlpha = 1;
      ctx.filter = 'none';
      ctx.fillStyle = form.padColor || 'black';
      ctx.fillRect(0, 0, geom.outW, geom.outH);

      // 模糊背景铺满
      if (form.aspectMode === 'blur-9-16') {
        ctx.save();
        ctx.filter = 'blur(24px) brightness(0.75)';
        const bgScale = Math.max(geom.outW / geom.cropW, geom.outH / geom.cropH);
        const bw = geom.cropW * bgScale;
        const bh = geom.cropH * bgScale;
        ctx.drawImage(vf, geom.cropX, geom.cropY, geom.cropW, geom.cropH, (geom.outW - bw) / 2, (geom.outH - bh) / 2, bw, bh);
        ctx.restore();
      }

      // 淡入淡出透明度
      let alpha = 1;
      if (form.fadeSec > 0) {
        const fUs = Number(form.fadeSec) * 1_000_000;
        if (tsUs < fUs) alpha = Math.max(0, tsUs / fUs);
        else if (totalOutDurUs > fUs * 2 && tsUs > totalOutDurUs - fUs) {
          alpha = Math.max(0, (totalOutDurUs - tsUs) / fUs);
        }
      }

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.filter = baseFilter;
      ctx.translate(geom.outW / 2, geom.outH / 2);
      if (geom.rot) ctx.rotate((geom.rot * Math.PI) / 180);
      ctx.scale(form.hflip ? -1 : 1, form.vflip ? -1 : 1);
      const dw = (geom.rot === 90 || geom.rot === 270) ? geom.drawH : geom.drawW;
      const dh = (geom.rot === 90 || geom.rot === 270) ? geom.drawW : geom.drawH;
      ctx.drawImage(vf, geom.cropX, geom.cropY, geom.cropW, geom.cropH, -dw / 2, -dh / 2, dw, dh);
      ctx.restore();

      // 图片水印
      if (wmBitmap) {
        const wW = Math.max(40, Math.round(geom.outW * (Number(form.wmScale || 18) / 100)));
        const wH = Math.round(wmBitmap.height * (wW / wmBitmap.width));
        let wx = 16, wy = 16;
        if (form.wmPos === 'tr') { wx = geom.outW - wW - 16; wy = 16; }
        else if (form.wmPos === 'bl') { wx = 16; wy = geom.outH - wH - 16; }
        else if (form.wmPos === 'br') { wx = geom.outW - wW - 16; wy = geom.outH - wH - 16; }
        else if (form.wmPos === 'center') { wx = (geom.outW - wW) / 2; wy = (geom.outH - wH) / 2; }
        ctx.save();
        ctx.globalAlpha = Number(form.wmOpacity ?? 0.85);
        ctx.drawImage(wmBitmap, wx, wy, wW, wH);
        ctx.restore();
      }
      ctx.restore();

      const outVf = new VideoFrame(canvas, { timestamp: outTs, duration: outFrameDurUs });
      try {
        encoder.encode(outVf, { keyFrame: outIndex % keyInterval === 0 });
        outIndex += 1;
      } finally {
        outVf.close();
      }
    };

    let decodedCount = 0;
    let nextPct = 10;
    const tEnc = performance.now();
    pushLog(`[webcodecs] 抽流完成（共 ${aus.length} 帧${skipSec > 0 ? `，预卷跳过 ${skipSec.toFixed(2)}s` : ''}），开始显卡硬编（${directPass ? '零拷贝直通，跳过 Canvas' : 'Canvas 渲染路径'}）...`);

    const decoder = new VideoDecoder({
      output: (vf) => {
        try {
          drawFrame(vf);
          decodedCount += 1;
          const pct = Math.floor((decodedCount / aus.length) * 100);
          if (pct >= nextPct) {
            const shown = Math.min(100, Math.floor(pct / 10) * 10);
            nextPct = shown + 10;
            const sec = ((performance.now() - tEnc) / 1000).toFixed(1);
            pushLog(`[webcodecs] 硬编进度 ${shown}%（${decodedCount}/${aus.length} 帧 · 已输出 ${outIndex} 帧 · ${sec}s）`);
          }
        } finally {
          vf.close();
        }
      },
      error: (e) => { decError = e; },
    });
    decoder.configure({ codec: spsCodec, optimizeForLatency: false });

    try {
      for (let i = 0; i < aus.length; i++) {
        if (decError) throw decError;
        if (encError) throw encError;
        while (decoder.decodeQueueSize > 8 || encoder.encodeQueueSize > 8) {
          await new Promise((r) => setTimeout(r, 4));
          if (decError) throw decError;
          if (encError) throw encError;
        }
        const au = aus[i];
        decoder.decode(new EncodedVideoChunk({
          type: au.isKey ? 'key' : 'delta',
          timestamp: i * frameDurUs,
          duration: frameDurUs,
          data: au.data,
        }));
      }
      await decoder.flush();
      await encoder.flush();
    } finally {
      try { decoder.close(); } catch (e) {}
      try { encoder.close(); } catch (e) {}
      if (wmBitmap) try { wmBitmap.close(); } catch (e) {}
    }

    if (decError) throw decError;
    if (encError) throw encError;
    if (!encodedChunks.length) throw new Error('WebCodecs 未产生有效编码帧');

    const encBlob = isWebm
      ? new Blob([packIvf(encodedChunks, geom.outW, geom.outH, outFps)], { type: 'application/octet-stream' })
      : new Blob(encodedChunks, { type: 'application/octet-stream' });
    const encFile = new File([encBlob], isWebm ? 'enc.ivf' : 'enc.h264');

    // 3) ffmpeg.wasm 极速混流（-c:v copy + 音频处理/混音）
    const muxFiles = [encFile];
    const muxArgs = isWebm
      ? ['-hide_banner', '-y', '-threads', '1', '-f', 'ivf', '-i', '/input/input.bin']
      : ['-hide_banner', '-y', '-threads', '1', '-r', String(outFps), '-f', 'h264', '-i', '/input/input.bin'];
    const hasOrigAudio = !!(item.probe && item.probe.audio);
    const origAudioCodec = (hasOrigAudio && String(item.probe.audio.codec || '').toLowerCase()) || '';
    const needAudio = form.aMode !== 'mute' && (hasOrigAudio || bgmFile);

    let nextIdx = 2;
    let origAudioIdx = -1;
    let bgmIdx = -1;
    if (needAudio && (hasOrigAudio && !(bgmFile && form.bgmMode === 'replace'))) {
      if (startSec > 0) muxArgs.push('-ss', String(startSec));
      muxArgs.push('-i', `/input/f${nextIdx}.bin`);
      origAudioIdx = nextIdx - 1;
      muxFiles.push(item.file);
      nextIdx += 1;
    }
    if (needAudio && bgmFile) {
      muxArgs.push('-i', `/input/f${nextIdx}.bin`);
      bgmIdx = nextIdx - 1;
      muxFiles.push(bgmFile);
      nextIdx += 1;
    }

    const videoDurSec = outIndex / outFps;
    if (videoDurSec > 0) muxArgs.push('-t', videoDurSec.toFixed(3));

    const afs = [];
    if (form.aLoudnorm) afs.push('loudnorm=I=-16:TP=-1.5:LRA=11');
    if (Math.abs(form.aVolume - 1) > 0.01) afs.push(`volume=${Number(form.aVolume).toFixed(2)}`);
    afs.push(...buildAtempoChain(speed));
    if (form.fadeSec > 0 && !MISSING_FILTERS.has('afade')) {
      const f = Number(form.fadeSec);
      afs.push(`afade=t=in:st=0:d=${f}`);
      if (fadeOutDur > f * 2) afs.push(`afade=t=out:st=${(fadeOutDur - f).toFixed(2)}:d=${f}`);
    }

    muxArgs.push('-c:v', 'copy');
    if (!needAudio) {
      muxArgs.push('-an');
    } else if (bgmIdx >= 0) {
      if (form.bgmMode === 'replace' || origAudioIdx < 0) {
        muxArgs.push('-filter_complex', `[${bgmIdx}:a]volume=${form.bgmVolume}[aout]`, '-map', '0:v', '-map', '[aout]');
      } else {
        const origChain = afs.length ? `[${origAudioIdx}:a]${afs.join(',')}[oa]` : `[${origAudioIdx}:a]anull[oa]`;
        muxArgs.push('-filter_complex', `${origChain};[${bgmIdx}:a]volume=${form.bgmVolume}[ba];[oa][ba]amix=inputs=2:duration=first:normalize=0[aout]`,
          '-map', '0:v', '-map', '[aout]');
      }
      if (isWebm) muxArgs.push('-c:a', 'libopus', '-b:a', form.aBitrate || '128k', '-ar', '48000');
      else muxArgs.push('-c:a', 'aac', '-b:a', form.aBitrate);
    } else {
      muxArgs.push('-map', '0:v', '-map', `${origAudioIdx}:a?`);
      const canCopyAudio = form.aMode === 'copy' && !afs.length && startSec === 0
        && (!isWebm || origAudioCodec === 'opus' || origAudioCodec === 'vorbis');
      if (canCopyAudio) {
        muxArgs.push('-c:a', 'copy');
      } else {
        if (afs.length) muxArgs.push('-af', afs.join(','));
        if (isWebm) muxArgs.push('-c:a', 'libopus', '-b:a', form.aBitrate || '128k', '-ar', '48000');
        else if (form.aMode === 'mp3') muxArgs.push('-c:a', 'libmp3lame', '-b:a', form.aBitrate);
        else muxArgs.push('-c:a', 'aac', '-b:a', form.aBitrate);
      }
    }

    const outExt = String(outPath.split('.').pop() || '').toLowerCase();
    muxArgs.push('-avoid_negative_ts', 'make_zero');
    if (!outputHandle && (outExt === 'mp4' || outExt === 'mov')) muxArgs.push('-movflags', '+faststart');
    muxArgs.push(outPath);

    const muxRes = await runOnce({
      files: muxFiles,
      args: muxArgs,
      outputs: [outPath],
      streamOutputs: !!outputHandle,
      outputHandle,
      stallMs: 90000,
    });
    if (muxRes.exitCode !== 0 || !muxRes.outputs.length) {
      const detail = extractErrorLine(muxRes.logs);
      throw new Error(`${isWebm ? 'WebM' : 'MP4'} 混流失败` + (detail ? `：${detail}` : ''));
    }
    muxRes.elapsedMs = Math.round(performance.now() - tAll);
    pushLog(`[webcodecs] ${isWebm ? 'VP9 WebM 导出' : '硬编'}完成：${outIndex} 帧，总耗时 ${(muxRes.elapsedMs / 1000).toFixed(2)}s`);
    return muxRes;
  };

  window.MpWebCodecs = {
    isSupported,
    canAccelerate,
    transcodeH264,
    transcode: transcodeH264,
  };
})();
