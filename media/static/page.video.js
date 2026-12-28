/* 视频工作台（三栏非编布局）：媒体箱 + 中央预览舞台与产物条 + 右侧折叠检查器。
   能力：剪辑/libx264压制/-c copy秒剪/纯转封装+软字幕/画幅比例(crop/pad/模糊背景)/图片水印(overlay)/旋转倍速/GIF动图/提音截图/拼接与批量。 */
(function () {
  'use strict';

  const { ref, reactive, computed, watch, onMounted, onActivated, onDeactivated, onBeforeUnmount } = Vue;
  const {
    VIDEO_CONTAINERS, MISSING_FILTERS, containerAcceptsVideo, audioCopyTargetForCodec, buildAtempoChain,
    detectMediaKind, sanitizeName, dedupFiles, baseNameOf, extOf, getMime,
    formatTime, formatDuration, toast, enqueue, runOnce, probeFile,
    inspectOutputMeta, intake, consumeIntake, dispatchFiles, queueState, extractErrorLine, estimateVideoBitrate,
  } = window.MpCore;
  const G = (window.myComponents = window.myComponents || {});

  const DEFAULTS = {
    mode: 'trim',          // trim | remux | gif | extract
    multiMode: 'concat',   // concat | batch
    concatScaleRef: 'first', // first | max | min | custom
    concatCopy: false,     // 同参数视频走 ffconcat -c copy 极速合并
    targetExt: 'mp4',
    copyStream: false,
    streamToDisk: false,
    vCodec: 'libx264',
    hwAccel: true,
    rateMode: 'match',     // match(保持原画质) | crf | size
    crf: 23,
    targetMB: 10,
    preset: 'veryfast',
    scaleMode: 'preset',   // preset | exact | max
    scaleH: '0',
    scaleW: 0,
    scaleCustomH: 0,
    maxW: 0,
    maxH: 0,
    fps: '0',
    // 画幅与裁剪
    aspectMode: 'none',    // none | pad-16-9 | pad-9-16 | pad-1-1 | blur-9-16 | crop-16-9 | crop-9-16 | crop-1-1
    padColor: 'black',
    customCrop: '',        // w:h:x:y
    // 画面变换与调色
    rotate: '0',
    hflip: false,
    vflip: false,
    speed: 1,
    brightness: 0,
    contrast: 1,
    saturation: 1,
    fadeSec: 0,
    // 水印 / 画中画
    wmPos: 'br',           // tl | tr | bl | br | center
    wmScale: 18,           // % of video width
    wmOpacity: 1,
    // 音轨与配乐
    aMode: 'copy',         // 默认保持原音轨
    aBitrate: '128k',
    aVolume: 1,
    aLoudnorm: false,
    bgmMode: 'replace',    // replace | mix
    bgmVolume: 0.6,
    // 动图
    gifExt: 'gif',
    gifFps: 12,
    gifWidth: 480,
    // 提取
    extractType: 'audio',  // audio | frame | subtitle
    extractAudioExt: 'copy',
    extractFrameExt: 'png',
    extractSubExt: 'copy', // srt | ass | vtt | copy
    subTrackIdx: 0,
    extraArgs: '',
  };

  window.MpStore.define('video', { label: '视频工作台', defaults: DEFAULTS });

  const VideoPage = {
    name: 'VideoPage',
    emits: ['go'],
    setup(props, { emit }) {
      const form = reactive(window.MpStore.init('video', DEFAULTS));
      watch(() => ({ ...form }), () => window.MpStore.set('video', form), { deep: true });

      const savePickerSupported = typeof window.showSaveFilePicker === 'function';
      const openPickerSupported = typeof window.showOpenFilePicker === 'function';
      const hwAccelSupported = !!(window.MpWebCodecs && window.MpWebCodecs.isSupported());
      const srcVideoKbps = computed(() => {
        const bps = estimateVideoBitrate(firstItem.value);
        return bps > 0 ? Math.round(bps / 1000) : 0;
      });
      const pickSaveHandle = async (suggestedName, ext) => {
        const opts = { suggestedName };
        if (ext) {
          opts.types = [{
            description: `${ext.toUpperCase()} 文件`,
            accept: { [getMime(ext) || 'application/octet-stream']: [`.${ext}`] },
          }];
        }
        return await window.showSaveFilePicker(opts);
      };

      const files = ref([]);
      const subFile = ref(null);
      const wmFile = ref(null);
      const bgmFile = ref(null);
      const outputs = ref([]);
      const previewItem = ref(null);
      const cropStageOn = ref(false);
      const cropFrameUrl = ref('');
      const vCrop = reactive({ x: 0, y: 0, w: 320, h: 240 });
      let seq = 0;

      const videoEl = ref(null);
      const duration = ref(0);
      const currentTime = ref(0);
      const playing = ref(false);
      const previewingSel = ref(false);
      const trimStart = ref(0);
      const trimEnd = ref(0);
      const batchStart = ref('');
      const batchEnd = ref('');

      const selectedFiles = computed(() => files.value.filter((it) => it.selected !== false));
      const firstItem = computed(() => selectedFiles.value[0] || files.value[0] || null);
      const isMulti = computed(() => selectedFiles.value.length > 1);

      const addFiles = async (list) => {
        const all = Array.from(list || []).filter(Boolean);
        if (!all.length) return;
        const matched = [];
        const others = [];
        for (const f of all) {
          if (detectMediaKind(f) === 'video') matched.push(f);
          else others.push(f);
        }
        if (others.length) {
          const res = dispatchFiles(others);
          if (!matched.length && files.value.length === 0 && res) {
            toast('检测到非视频文件，已自动转入对应工作台', 'info');
            emit('go', res.target);
            return;
          }
          toast(`已将 ${others.length} 个非视频文件自动分流到对应工作台`, 'info');
        }
        const { unique: arr, skipped } = dedupFiles(files.value, matched);
        if (skipped > 0) toast(`已自动跳过 ${skipped} 个重复视频`, 'info');
        if (!arr.length) return;
        const hadFirst = files.value.length > 0;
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
          probeFile(f).then((p) => {
            item.probe = p;
            item.probing = false;
            if (item === files.value[0] && p && p.durationSec > 0) {
              duration.value = p.durationSec;
              if (!trimEnd.value || trimEnd.value > p.durationSec) trimEnd.value = Number(p.durationSec.toFixed(2));
            }
          });
        }
        if (!hadFirst && files.value[0]) {
          trimStart.value = 0;
          trimEnd.value = 0;
          currentTime.value = 0;
          duration.value = 0;
          const srcExt = extOf(files.value[0].file.name);
          if (VIDEO_CONTAINERS.some((c) => c.ext === srcExt)) form.targetExt = srcExt;
        }
      };

      const onVideoKeydown = (e) => {
        if (!firstItem.value || previewItem.value) return;
        const tag = e.target && e.target.tagName ? e.target.tagName.toLowerCase() : '';
        if (tag === 'input' || tag === 'textarea' || tag === 'select' || (e.target && e.target.isContentEditable)) return;
        if (e.ctrlKey || e.metaKey || e.altKey) return;

        if (e.code === 'Space') {
          e.preventDefault();
          togglePlay();
        } else if (e.code === 'ArrowLeft') {
          e.preventDefault();
          seekTo(currentTime.value - (e.shiftKey ? 1 : 5));
        } else if (e.code === 'ArrowRight') {
          e.preventDefault();
          seekTo(currentTime.value + (e.shiftKey ? 1 : 5));
        } else if ((e.key === 'i' || e.key === 'I') && !isMulti.value) {
          e.preventDefault();
          setStartHere();
          toast(`已设起点 ${trimStart.value}s`, 'info', 1400);
        } else if ((e.key === 'o' || e.key === 'O') && !isMulti.value) {
          e.preventDefault();
          setEndHere();
          toast(`已设终点 ${trimEnd.value}s`, 'info', 1400);
        } else if ((e.key === 'p' || e.key === 'P') && !isMulti.value) {
          e.preventDefault();
          previewSelection();
        } else if ((e.key === 'r' || e.key === 'R') && !isMulti.value) {
          e.preventDefault();
          resetTrim();
        }
      };

      const bindKeys = () => window.addEventListener('keydown', onVideoKeydown);
      const unbindKeys = () => window.removeEventListener('keydown', onVideoKeydown);

      const checkIntake = () => {
        const incoming = consumeIntake('video');
        if (incoming.length) addFiles(incoming);
      };
      onMounted(() => { checkIntake(); bindKeys(); });
      onActivated(() => { checkIntake(); bindKeys(); });
      onDeactivated(unbindKeys);
      watch(() => intake.seq, checkIntake);

      onBeforeUnmount(() => {
        unbindKeys();
        files.value.forEach((it) => { try { URL.revokeObjectURL(it.url); } catch (e) {} });
        outputs.value.forEach((o) => { try { URL.revokeObjectURL(o.url); } catch (e) {} });
      });

      const moveFile = (idx, dir) => {
        const ni = idx + dir;
        if (ni < 0 || ni >= files.value.length) return;
        const arr = files.value;
        const tmp = arr[idx]; arr[idx] = arr[ni]; arr[ni] = tmp;
        if (idx === 0 || ni === 0) {
          trimStart.value = 0;
          trimEnd.value = (arr[0].probe && arr[0].probe.durationSec) || 0;
          duration.value = trimEnd.value;
        }
      };
      const removeFile = (idx) => {
        const r = files.value.splice(idx, 1)[0];
        if (r) { try { URL.revokeObjectURL(r.url); } catch (e) {} }
        if (idx === 0) {
          trimStart.value = 0;
          trimEnd.value = (files.value[0] && files.value[0].probe && files.value[0].probe.durationSec) || 0;
          duration.value = trimEnd.value;
        }
      };
      const clearFiles = () => {
        files.value.forEach((it) => { try { URL.revokeObjectURL(it.url); } catch (e) {} });
        files.value = [];
        subFile.value = null;
        wmFile.value = null;
        bgmFile.value = null;
        cropStageOn.value = false;
        cropFrameUrl.value = '';
        duration.value = 0; trimStart.value = 0; trimEnd.value = 0;
      };

      const toggleVideoCrop = () => {
        if (cropStageOn.value) {
          cropStageOn.value = false;
          return;
        }
        const el = videoEl.value;
        if (!el || !el.videoWidth) return toast('请等待视频加载完成', 'warn');
        el.pause();
        const cvs = document.createElement('canvas');
        cvs.width = el.videoWidth;
        cvs.height = el.videoHeight;
        cvs.getContext('2d').drawImage(el, 0, 0, cvs.width, cvs.height);
        cropFrameUrl.value = cvs.toDataURL('image/jpeg', 0.88);
        vCrop.x = Math.round(el.videoWidth * 0.1);
        vCrop.y = Math.round(el.videoHeight * 0.1);
        vCrop.w = Math.max(16, Math.round(el.videoWidth * 0.8));
        vCrop.h = Math.max(16, Math.round(el.videoHeight * 0.8));
        form.customCrop = `${vCrop.w}:${vCrop.h}:${vCrop.x}:${vCrop.y}`;
        cropStageOn.value = true;
      };
      const onVCropUpdate = (c) => {
        Object.assign(vCrop, c);
        const ew = Math.max(2, Math.round(c.w / 2) * 2);
        const eh = Math.max(2, Math.round(c.h / 2) * 2);
        form.customCrop = `${ew}:${eh}:${c.x}:${c.y}`;
      };
      const clearVideoCrop = () => {
        form.customCrop = '';
        cropStageOn.value = false;
        toast('已取消画面裁剪', 'info');
      };

      const hasEq = !MISSING_FILTERS.has('eq');
      const hasFade = !MISSING_FILTERS.has('fade');
      const hasAfade = !MISSING_FILTERS.has('afade');
      const hasColorMixer = !MISSING_FILTERS.has('colorchannelmixer');

      const srcAudioCodec = computed(() => (firstItem.value && firstItem.value.probe && firstItem.value.probe.audio && firstItem.value.probe.audio.codec) || '');
      const audioTracksList = computed(() => {
        const p = firstItem.value && firstItem.value.probe;
        if (!p) return [];
        if (Array.isArray(p.audioTracks) && p.audioTracks.length) return p.audioTracks;
        return p.audio ? [{ ...p.audio, idx: 0, lang: p.audio.lang || 'und', isDefault: true, title: '' }] : [];
      });
      const subtitleTrackObjs = computed(() => {
        const p = firstItem.value && firstItem.value.probe;
        if (!p) return [];
        return Array.isArray(p.subtitleTracks) ? p.subtitleTracks : [];
      });
      const isMkvSource = computed(() => !!(firstItem.value && extOf(firstItem.value.file.name) === 'mkv'));

      const trackCfg = reactive({
        forId: 0,
        defaultAudio: -1,
        defaultSub: -1,
        keepAudio: [],
        keepSubs: [],
      });
      const mkvPatching = ref(false);

      const syncTrackCfg = () => {
        const it = firstItem.value;
        if (!it || !it.probe) {
          if (!it) {
            trackCfg.forId = 0;
            trackCfg.defaultAudio = -1;
            trackCfg.defaultSub = -1;
            trackCfg.keepAudio = [];
            trackCfg.keepSubs = [];
          }
          return;
        }
        if (trackCfg.forId === it.id && (trackCfg.keepAudio.length || trackCfg.keepSubs.length || (!audioTracksList.value.length && !subtitleTrackObjs.value.length))) {
          return;
        }
        const aList = audioTracksList.value;
        const sList = subtitleTrackObjs.value;
        trackCfg.forId = it.id;
        trackCfg.keepAudio = aList.map((t) => t.idx);
        trackCfg.keepSubs = sList.map((t) => t.idx);
        const defA = aList.find((t) => t.isDefault);
        trackCfg.defaultAudio = defA ? defA.idx : (aList.length ? aList[0].idx : -1);
        const defS = sList.find((t) => t.isDefault);
        trackCfg.defaultSub = defS ? defS.idx : -1;
      };
      watch(() => [firstItem.value && firstItem.value.id, firstItem.value && firstItem.value.probe], syncTrackCfg, { immediate: true });

      const toggleKeepTrack = (kind, idx, checked) => {
        const arrKey = kind === 'audio' ? 'keepAudio' : 'keepSubs';
        const defKey = kind === 'audio' ? 'defaultAudio' : 'defaultSub';
        const cur = trackCfg[arrKey];
        if (checked) {
          if (!cur.includes(idx)) {
            cur.push(idx);
            cur.sort((a, b) => a - b);
          }
        } else {
          const pos = cur.indexOf(idx);
          if (pos >= 0) cur.splice(pos, 1);
          if (trackCfg[defKey] === idx) {
            trackCfg[defKey] = kind === 'audio' ? (cur.length ? cur[0] : -1) : -1;
          }
        }
      };

      const hasTrackChanges = computed(() => {
        const aList = audioTracksList.value;
        const sList = subtitleTrackObjs.value;
        if (aList.length && trackCfg.keepAudio.length !== aList.length) return true;
        if (sList.length && trackCfg.keepSubs.length !== sList.length) return true;
        const origDefA = aList.find((t) => t.isDefault);
        const origAIdx = origDefA ? origDefA.idx : (aList.length ? aList[0].idx : -1);
        if (aList.length && trackCfg.defaultAudio !== origAIdx) return true;
        const origDefS = sList.find((t) => t.isDefault);
        const origSIdx = origDefS ? origDefS.idx : -1;
        if (sList.length && trackCfg.defaultSub !== origSIdx) return true;
        return false;
      });

      const canMkvInPlace = computed(() => (
        openPickerSupported
        && !!window.MpMkvPatch
        && !isMulti.value
        && form.mode === 'remux'
        && isMkvSource.value
        && form.targetExt === 'mkv'
        && !subFile.value
        && trackCfg.keepAudio.length === audioTracksList.value.length
        && trackCfg.keepSubs.length === subtitleTrackObjs.value.length
        && (audioTracksList.value.length > 0 || subtitleTrackObjs.value.length > 0)
      ));

      const formatTrackLabel = (t) => {
        const parts = [`#${t.idx}`];
        if (t.lang && t.lang !== 'und') parts.push(t.lang);
        if (t.codec) parts.push(t.codec);
        if (t.channelLayout) parts.push(t.channelLayout);
        if (t.title) parts.push(t.title);
        return parts.join(' · ');
      };

      const patchMkvInPlace = async () => {
        const it = firstItem.value;
        if (!it || !window.MpMkvPatch) return;
        if (!openPickerSupported) return toast('当前浏览器不支持 File System Access API，请使用桌面 Chrome / Edge', 'warn');
        let handle = null;
        try {
          const picked = await window.showOpenFilePicker({
            multiple: false,
            types: [{ description: 'MKV 视频文件', accept: { 'video/x-matroska': ['.mkv'] } }],
          });
          handle = picked && picked[0];
        } catch (e) {
          if (e && e.name === 'AbortError') return;
          return toast('打开文件失败：' + (e.message || e), 'warn');
        }
        if (!handle) return;
        mkvPatching.value = true;
        const t0 = performance.now();
        try {
          const f = await handle.getFile();
          if (f.name !== it.file.name || f.size !== it.file.size) {
            return toast(`选中的文件「${f.name}」与当前视频不一致，请重新选择「${it.file.name}」`, 'warn', 5000);
          }
          const parsed = await window.MpMkvPatch.inspectMkv(f);
          const plan = window.MpMkvPatch.planDefaultPatch(parsed, {
            defaultAudio: audioTracksList.value.length ? trackCfg.defaultAudio : null,
            defaultSub: subtitleTrackObjs.value.length ? trackCfg.defaultSub : null,
          });
          if (!plan.ok) {
            return toast(plan.reason, 'warn', 6000);
          }
          if (!plan.changes.length) {
            return toast('默认音轨 / 字幕已是当前设置，无需写入', 'info');
          }
          const res = await window.MpMkvPatch.applyDefaultPatch(handle, parsed, {
            defaultAudio: audioTracksList.value.length ? trackCfg.defaultAudio : null,
            defaultSub: subtitleTrackObjs.value.length ? trackCfg.defaultSub : null,
          });
          // 同步更新页面显示状态
          audioTracksList.value.forEach((t) => { t.isDefault = t.idx === trackCfg.defaultAudio; });
          subtitleTrackObjs.value.forEach((t) => { t.isDefault = t.idx === trackCfg.defaultSub; });
          const ms = Math.round(performance.now() - t0);
          toast(`⚡ 已原地修改 ${res.changed} 处默认轨标记（${ms}ms${res.crcUpdated ? ` · 更新 ${res.crcUpdated} 处 CRC-32` : ''}）`, 'ok', 4500);
        } catch (e) {
          toast('原地修改失败：' + ((e && e.message) || e) + '（可改用下方「开始处理 + 直接落盘」）', 'warn', 6000);
        } finally {
          mkvPatching.value = false;
        }
      };
      const extractCopyExt = computed(() => {
        const c = srcAudioCodec.value;
        return (c && audioCopyTargetForCodec(c, '')) || 'mka';
      });
      const srcVideoCodec = computed(() => (firstItem.value && firstItem.value.probe && firstItem.value.probe.video && firstItem.value.probe.video.codec) || '');
      const validContainers = computed(() => {
        if (form.mode === 'remux' || (form.mode === 'trim' && form.copyStream)) {
          return VIDEO_CONTAINERS.filter((c) => containerAcceptsVideo(c.ext, srcVideoCodec.value));
        }
        // 重编码模式下 ffmpeg.wasm 无 VP9 编码器；支持 WebCodecs 时开放 WebM (VP9 + Opus)
        return hwAccelSupported ? VIDEO_CONTAINERS : VIDEO_CONTAINERS.filter((c) => c.ext !== 'webm');
      });
      watch(validContainers, (list) => {
        if (list.length && !list.some((c) => c.ext === form.targetExt)) form.targetExt = list[0].ext;
      });

      const seekTo = (t) => {
        const el = videoEl.value;
        if (!el) return;
        const clamped = Math.max(0, Math.min(duration.value || el.duration || 0, t));
        el.currentTime = clamped;
        currentTime.value = clamped;
      };
      const togglePlay = () => {
        const el = videoEl.value;
        if (!el) return;
        previewingSel.value = false;
        if (el.paused) el.play().catch(() => {}); else el.pause();
      };
      const previewSelection = () => {
        const el = videoEl.value;
        if (!el) return;
        const s = Math.max(0, Number(trimStart.value) || 0);
        el.currentTime = s;
        currentTime.value = s;
        previewingSel.value = true;
        el.play().catch(() => {});
      };
      const onVideoTimeUpdate = (e) => {
        const el = e.target;
        currentTime.value = el.currentTime;
        if (previewingSel.value && trimEnd.value > trimStart.value && el.currentTime >= trimEnd.value) {
          el.pause();
          previewingSel.value = false;
        }
      };
      const setStartHere = () => {
        const t = Number(currentTime.value.toFixed(2));
        trimStart.value = t;
        if (trimEnd.value > 0 && trimEnd.value <= t) trimEnd.value = duration.value;
      };
      const setEndHere = () => {
        trimEnd.value = Math.max(trimStart.value + 0.1, Number(currentTime.value.toFixed(2)));
      };
      const resetTrim = () => {
        trimStart.value = 0;
        trimEnd.value = duration.value ? Number(duration.value.toFixed(2)) : 0;
      };
      const hasTrim = computed(() => {
        if (!duration.value) return trimStart.value > 0 || trimEnd.value > 0;
        return trimStart.value > 0.05 || (trimEnd.value > 0 && trimEnd.value < duration.value - 0.05);
      });

      const buildSimpleVfs = () => {
        const vfs = [];
        if (form.customCrop.trim()) {
          vfs.push(`crop=${form.customCrop.trim()}`);
        }
        if (form.rotate === '90') vfs.push('transpose=1');
        else if (form.rotate === '180') vfs.push('transpose=2,transpose=2');
        else if (form.rotate === '270') vfs.push('transpose=2');
        if (form.hflip) vfs.push('hflip');
        if (form.vflip) vfs.push('vflip');

        if (form.aspectMode === 'pad-16-9') vfs.push(`scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2:${form.padColor}`);
        else if (form.aspectMode === 'pad-9-16') vfs.push(`scale=720:1280:force_original_aspect_ratio=decrease,pad=720:1280:(ow-iw)/2:(oh-ih)/2:${form.padColor}`);
        else if (form.aspectMode === 'pad-1-1') vfs.push(`scale=720:720:force_original_aspect_ratio=decrease,pad=720:720:(ow-iw)/2:(oh-ih)/2:${form.padColor}`);
        else if (form.aspectMode === 'crop-16-9') vfs.push("crop='min(iw,ih*16/9)':'min(ih,iw*9/16)'");
        else if (form.aspectMode === 'crop-9-16') vfs.push("crop='min(iw,ih*9/16)':'min(ih,iw*16/9)'");
        else if (form.aspectMode === 'crop-1-1') vfs.push("crop='min(iw,ih)':'min(iw,ih)'");

        if (!form.aspectMode.startsWith('pad-')) {
          if (form.scaleMode === 'preset' && form.scaleH !== '0') {
            vfs.push(`scale=-2:${form.scaleH}`);
          } else if (form.scaleMode === 'exact' && (form.scaleW > 0 || form.scaleCustomH > 0)) {
            const w = form.scaleW > 0 ? Math.round(form.scaleW / 2) * 2 : -2;
            const h = form.scaleCustomH > 0 ? Math.round(form.scaleCustomH / 2) * 2 : -2;
            vfs.push(`scale=${w}:${h}:flags=lanczos`);
          } else if (form.scaleMode === 'max' && (form.maxW > 0 || form.maxH > 0)) {
            if (form.maxW > 0 && form.maxH > 0) {
              vfs.push(`scale='min(iw,${form.maxW})':'min(ih,${form.maxH})':force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos`);
            } else if (form.maxW > 0) {
              vfs.push(`scale='min(iw,${form.maxW})':-2:flags=lanczos`);
            } else {
              vfs.push(`scale=-2:'min(ih,${form.maxH})':flags=lanczos`);
            }
          }
        }
        if (hasEq && (Math.abs(form.brightness) > 0.001 || Math.abs(form.contrast - 1) > 0.01 || Math.abs(form.saturation - 1) > 0.01)) {
          vfs.push(`eq=brightness=${form.brightness}:contrast=${form.contrast}:saturation=${form.saturation}`);
        }
        if (Math.abs(form.speed - 1) > 0.01) vfs.push(`setpts=${(1 / form.speed).toFixed(4)}*PTS`);
        return vfs;
      };

      const overlayCoords = (pos) => {
        if (pos === 'tl') return '20:20';
        if (pos === 'tr') return 'main_w-overlay_w-20:20';
        if (pos === 'bl') return '20:main_h-overlay_h-20';
        if (pos === 'center') return '(main_w-overlay_w)/2:(main_h-overlay_h)/2';
        return 'main_w-overlay_w-20:main_h-overlay_h-20';
      };

      const buildSingleArgs = (item, outPath, bStart, bEnd) => {
        const args = ['-hide_banner', '-y'];
        const sVal = bStart !== undefined ? bStart : trimStart.value;
        const eVal = bEnd !== undefined ? bEnd : trimEnd.value;
        const durLimit = item && item.probe && item.probe.durationSec ? item.probe.durationSec : duration.value;
        const effectiveStart = Math.max(0, Number(sVal) || 0);
        const effectiveEnd = (eVal > 0 && (!durLimit || eVal < durLimit - 0.02)) ? Number(eVal) : 0;
        const span = effectiveEnd > effectiveStart ? Number((effectiveEnd - effectiveStart).toFixed(3)) : 0;

        if (form.mode === 'extract' && form.extractType === 'frame') {
          args.push('-threads', '1', '-ss', String(Number(currentTime.value.toFixed(3)) || effectiveStart));
          args.push('-i', '/input/input.bin', '-frames:v', '1', '-q:v', '2', outPath);
          return args;
        }

        if (form.mode === 'extract' && form.extractType === 'subtitle') {
          args.push('-threads', '1', '-i', '/input/input.bin');
          if (effectiveStart > 0) args.push('-ss', String(effectiveStart));
          if (span > 0) args.push('-t', String(span));
          args.push('-vn', '-an', '-map', `0:s:${form.subTrackIdx || 0}`);
          if (form.extractSubExt === 'copy') args.push('-c:s', 'copy');
          else if (form.extractSubExt === 'vtt') args.push('-c:s', 'webvtt');
          else if (form.extractSubExt === 'ass') args.push('-c:s', 'ass');
          else args.push('-c:s', 'srt');
          args.push(outPath);
          return args;
        }

        if (form.mode === 'extract' && form.extractType === 'audio') {
          const ae = form.extractAudioExt;
          const outExtLocal = extOf(outPath);
          if (ae === 'copy') {
            if (effectiveStart > 0) args.push('-ss', String(effectiveStart));
            args.push('-threads', '1', '-i', '/input/input.bin');
            if (span > 0) args.push('-t', String(span));
            args.push('-vn', '-c:a', 'copy');
            if (outExtLocal === 'mka') args.push('-f', 'matroska');
            else if (outExtLocal === 'm4a') args.push('-movflags', '+faststart');
          } else {
            if (effectiveStart > 0) args.push('-ss', String(effectiveStart));
            args.push('-threads', '1', '-i', '/input/input.bin');
            if (span > 0) args.push('-t', String(span));
            args.push('-vn', '-threads', '1');
            if (ae === 'mp3') args.push('-c:a', 'libmp3lame', '-b:a', '192k');
            else if (ae === 'm4a') args.push('-c:a', 'aac', '-b:a', '192k');
            else if (ae === 'wav') args.push('-c:a', 'pcm_s16le');
            else if (ae === 'flac') args.push('-c:a', 'flac');
            else if (ae === 'opus') args.push('-c:a', 'libopus', '-b:a', '96k');
          }
          args.push(outPath);
          return args;
        }

        if (form.mode === 'gif') {
          if (effectiveStart > 0) args.push('-ss', String(effectiveStart));
          args.push('-threads', '1', '-i', '/input/input.bin');
          if (span > 0) args.push('-t', String(span));
          args.push('-vf', `fps=${form.gifFps},scale=${form.gifWidth}:-1:flags=lanczos`, '-threads', '1');
          if (form.gifExt === 'webp') args.push('-c:v', 'libwebp', '-loop', '0', '-quality', '78');
          else if (form.gifExt === 'apng') args.push('-plays', '0');
          args.push(outPath);
          return args;
        }

        if (form.mode === 'remux' || (form.mode === 'trim' && form.copyStream)) {
          if (form.mode === 'trim' && effectiveStart > 0) args.push('-noaccurate_seek', '-ss', String(effectiveStart));
          args.push('-threads', '1', '-i', '/input/input.bin');
          if (subFile.value && form.mode === 'remux') args.push('-i', '/input/f2.bin');
          if (form.mode === 'trim' && span > 0) args.push('-t', String(span));
          const useTrackMap = form.mode === 'remux' && !isMulti.value && (subFile.value || hasTrackChanges.value);
          if (useTrackMap) {
            args.push('-map', '0:v');
            const keptA = audioTracksList.value.length ? trackCfg.keepAudio : [];
            const keptS = subtitleTrackObjs.value.length ? trackCfg.keepSubs : [];
            if (audioTracksList.value.length) {
              keptA.forEach((idx) => args.push('-map', `0:a:${idx}`));
            } else {
              args.push('-map', '0:a?');
            }
            if (subtitleTrackObjs.value.length) {
              keptS.forEach((idx) => args.push('-map', `0:s:${idx}`));
            }
            if (subFile.value) args.push('-map', '1');
            args.push('-c', 'copy');
            if (subFile.value && (form.targetExt === 'mp4' || form.targetExt === 'mov')) args.push('-c:s', 'mov_text');
            if (keptA.length > 0) {
              args.push('-disposition:a', '0');
              const outAIdx = keptA.indexOf(trackCfg.defaultAudio);
              if (outAIdx >= 0) args.push(`-disposition:a:${outAIdx}`, 'default');
            }
            if (keptS.length > 0 || subFile.value) {
              args.push('-disposition:s', '0');
              const outSIdx = keptS.indexOf(trackCfg.defaultSub);
              if (outSIdx >= 0) args.push(`-disposition:s:${outSIdx}`, 'default');
            }
          } else {
            args.push('-c', 'copy');
          }
          if (form.mode === 'trim' && (effectiveStart > 0 || span > 0)) args.push('-avoid_negative_ts', 'make_zero');
          const willStream = form.streamToDisk && savePickerSupported && !isMulti.value;
          if (!willStream && (form.targetExt === 'mp4' || form.targetExt === 'mov')) args.push('-movflags', '+faststart');
          args.push(outPath);
          return args;
        }

        // 重编码路径（不强制锁 -threads，交由 FFmpeg 默认行为处理）
        const outSpan = (span > 0 && Math.abs(form.speed - 1) > 0.01)
          ? Number((span / form.speed).toFixed(3))
          : span;
        if (effectiveStart > 0) args.push('-ss', String(effectiveStart));
        args.push('-i', '/input/input.bin');
        let nextIdx = 1;
        const wmIdx = wmFile.value ? nextIdx++ : -1;
        const bgmIdx = bgmFile.value ? nextIdx++ : -1;
        if (wmFile.value) args.push('-i', `/input/f${wmIdx + 1}.bin`);
        if (bgmFile.value) args.push('-i', `/input/f${bgmIdx + 1}.bin`);
        if (outSpan > 0) args.push('-t', String(outSpan));

        const vfs = buildSimpleVfs();
        const fadeOutDur = outSpan || (durLimit ? durLimit / (form.speed || 1) : 0);
        if (form.fadeSec > 0 && hasFade) {
          const f = Number(form.fadeSec);
          vfs.push(`fade=t=in:st=0:d=${f}`);
          if (fadeOutDur > f * 2) vfs.push(`fade=t=out:st=${(fadeOutDur - f).toFixed(2)}:d=${f}`);
        }

        const fc = [];
        let vMap = '';
        if (wmFile.value) {
          const baseChain = vfs.length ? `[0:v]${vfs.join(',')}[base]` : `[0:v]null[base]`;
          const baseW = (item && item.probe && item.probe.video && item.probe.video.width) || 1280;
          const wmScaleW = Math.max(40, Math.round(baseW * (form.wmScale / 100)));
          const wmOp = (form.wmOpacity < 1 && hasColorMixer)
            ? `[${wmIdx}:v]scale=${wmScaleW}:-1,format=rgba,colorchannelmixer=aa=${form.wmOpacity}[wm]`
            : `[${wmIdx}:v]scale=${wmScaleW}:-1[wm]`;
          fc.push(baseChain, wmOp, `[base][wm]overlay=${overlayCoords(form.wmPos)}:shortest=1[vout]`);
          vMap = '[vout]';
        } else if (vfs.length) {
          args.push('-vf', vfs.join(','));
        }

        // 音频滤镜与配乐混音
        const afs = [];
        if (form.aLoudnorm) afs.push('loudnorm=I=-16:TP=-1.5:LRA=11');
        if (Math.abs(form.aVolume - 1) > 0.01) afs.push(`volume=${Number(form.aVolume).toFixed(2)}`);
        afs.push(...buildAtempoChain(form.speed));
        if (form.fadeSec > 0 && hasAfade) {
          const f = Number(form.fadeSec);
          afs.push(`afade=t=in:st=0:d=${f}`);
          if (fadeOutDur > f * 2) afs.push(`afade=t=out:st=${(fadeOutDur - f).toFixed(2)}:d=${f}`);
        }

        const srcHasAudio = !(item && item.probe && item.probe.video && !item.probe.audio);
        let aMap = '';
        if (bgmFile.value && form.aMode !== 'mute') {
          if (form.bgmMode === 'replace' || !srcHasAudio) {
            fc.push(`[${bgmIdx}:a]volume=${form.bgmVolume}[aout]`);
          } else {
            const origChain = afs.length ? `[0:a]${afs.join(',')}[oa]` : `[0:a]anull[oa]`;
            fc.push(origChain, `[${bgmIdx}:a]volume=${form.bgmVolume}[ba]`, `[oa][ba]amix=inputs=2:duration=first:normalize=0[aout]`);
          }
          aMap = '[aout]';
        }

        if (fc.length) {
          args.push('-filter_complex', fc.join(';'));
          args.push('-map', vMap || '0:v');
          if (form.aMode !== 'mute') args.push('-map', aMap || '0:a?');
        }

        if (form.fps !== '0') args.push('-r', form.fps);
        const isWebmOut = extOf(outPath) === 'webm';
        if (isWebmOut) {
          args.push('-c:v', 'libvpx-vp9', '-crf', String(form.rateMode === 'crf' ? form.crf : 28), '-b:v', '0', '-pix_fmt', 'yuv420p');
        } else if (form.vCodec === 'libx264') {
          if (form.rateMode === 'size' && form.targetMB > 0) {
            const durSec = fadeOutDur || 30;
            const totalKbps = Math.max(150, Math.floor((form.targetMB * 8192) / durSec));
            const aKbps = form.aMode === 'mute' ? 0 : (parseInt(form.aBitrate, 10) || 128);
            const vKbps = Math.max(100, totalKbps - aKbps);
            args.push('-c:v', 'libx264', '-b:v', `${vKbps}k`, '-maxrate', `${Math.round(vKbps * 1.5)}k`, '-bufsize', `${vKbps * 2}k`, '-preset', form.preset, '-pix_fmt', 'yuv420p');
          } else if (form.rateMode === 'match') {
            const srcBps = estimateVideoBitrate(item);
            if (srcBps > 0) {
              const vInfo = item && item.probe && item.probe.video;
              let scaleRatio = 1;
              if (vInfo && vInfo.height > 0 && form.scaleMode === 'preset' && form.scaleH !== '0') {
                const th = Number(form.scaleH);
                if (th > 0 && th < vInfo.height) scaleRatio = Math.pow(th / vInfo.height, 2);
              }
              const maxKbps = Math.max(150, Math.round((srcBps * scaleRatio * 1.15) / 1000));
              args.push('-c:v', 'libx264', '-crf', '20', '-maxrate', `${maxKbps}k`, '-bufsize', `${maxKbps * 2}k`, '-preset', form.preset, '-pix_fmt', 'yuv420p');
            } else {
              args.push('-c:v', 'libx264', '-crf', '20', '-preset', form.preset, '-pix_fmt', 'yuv420p');
            }
          } else {
            args.push('-c:v', 'libx264', '-crf', String(form.crf), '-preset', form.preset, '-pix_fmt', 'yuv420p');
          }
        } else {
          args.push('-c:v', form.vCodec, '-q:v', '4');
        }

        if (form.aMode === 'mute') {
          args.push('-an');
        } else if (!bgmFile.value && form.aMode === 'copy' && !afs.length && !isWebmOut) {
          args.push('-c:a', 'copy');
        } else {
          if (!bgmFile.value && afs.length) args.push('-af', afs.join(','));
          if (isWebmOut) args.push('-c:a', 'libopus', '-b:a', form.aBitrate || '128k', '-ar', '48000');
          else if (form.aMode === 'mp3') args.push('-c:a', 'libmp3lame', '-b:a', form.aBitrate);
          else args.push('-c:a', 'aac', '-b:a', form.aBitrate);
        }

        const willStream = form.streamToDisk && savePickerSupported && !isMulti.value;
        if (!willStream && (form.targetExt === 'mp4' || form.targetExt === 'mov')) args.push('-movflags', '+faststart');
        if (form.extraArgs.trim()) args.push(...form.extraArgs.trim().split(/\s+/));
        args.push(outPath);
        return args;
      };

      const canFastVideoConcat = computed(() => {
        if (!isMulti.value || form.multiMode !== 'concat') return { ok: false, reason: '' };
        const list = selectedFiles.value;
        if (list.some((it) => it.probing || !it.probe || !it.probe.video)) {
          return { ok: false, reason: '等待探测视频参数…' };
        }
        const v0 = list[0].probe.video;
        const a0 = list[0].probe.audio;
        for (let i = 1; i < list.length; i++) {
          const v = list[i].probe.video;
          const a = list[i].probe.audio;
          if (v.codec !== v0.codec || v.width !== v0.width || v.height !== v0.height) {
            return { ok: false, reason: `编码或分辨率不一致（${v0.width}×${v0.height} ${v0.codec} vs ${v.width}×${v.height} ${v.codec}），需走重编码合并` };
          }
          if (Boolean(a) !== Boolean(a0)) {
            return { ok: false, reason: '部分视频无音轨，需走重编码合并' };
          }
          if (a && a0 && (a.codec !== a0.codec || a.sampleRate !== a0.sampleRate || a.channels !== a0.channels)) {
            return { ok: false, reason: '音轨参数不一致，需走重编码合并' };
          }
        }
        const target = form.targetExt === 'source' ? resolveBatchExt(list[0]) : form.targetExt;
        if (!containerAcceptsVideo(target, v0.codec)) {
          return { ok: false, reason: `目标容器 .${target} 不兼容 ${v0.codec}` };
        }
        return { ok: true, reason: '' };
      });

      const buildConcatArgs = (outPath) => {
        const list = selectedFiles.value;
        const outExt = extOf(outPath);
        if (form.concatCopy && canFastVideoConcat.value.ok) {
          const args = ['-hide_banner', '-y', '-threads', '1', '-f', 'concat', '-safe', '0', '-i', '/input/input.bin', '-c', 'copy'];
          if (outExt === 'mp4' || outExt === 'mov') args.push('-movflags', '+faststart');
          args.push(outPath);
          return args;
        }
        const args = ['-hide_banner', '-y'];
        list.forEach((_, idx) => {
          args.push('-i', idx === 0 ? '/input/input.bin' : `/input/f${idx + 1}.bin`);
        });
        const n = list.length;
        const dims = list.map((it) => {
          const v = it && it.probe && it.probe.video;
          return { w: (v && v.width) || 0, h: (v && v.height) || 0 };
        }).filter((d) => d.w > 0 && d.h > 0);
        let tw = (dims[0] && dims[0].w) || 1280;
        let th = (dims[0] && dims[0].h) || 720;
        if (form.concatScaleRef === 'max' && dims.length) {
          tw = Math.max(...dims.map((d) => d.w));
          th = Math.max(...dims.map((d) => d.h));
        } else if (form.concatScaleRef === 'min' && dims.length) {
          tw = Math.min(...dims.map((d) => d.w));
          th = Math.min(...dims.map((d) => d.h));
        } else if (form.concatScaleRef === 'custom') {
          if (form.scaleMode === 'preset' && form.scaleH !== '0') {
            const sh = Number(form.scaleH);
            tw = Math.round((tw * sh) / th / 2) * 2;
            th = sh;
          } else if (form.scaleMode === 'exact' && (form.scaleW > 0 || form.scaleCustomH > 0)) {
            if (form.scaleW > 0 && form.scaleCustomH > 0) { tw = form.scaleW; th = form.scaleCustomH; }
            else if (form.scaleW > 0) { th = Math.round((th * form.scaleW) / tw); tw = form.scaleW; }
            else { tw = Math.round((tw * form.scaleCustomH) / th); th = form.scaleCustomH; }
          } else if (form.scaleMode === 'max' && (form.maxW > 0 || form.maxH > 0)) {
            if (form.maxW > 0 && tw > form.maxW) { th = Math.round((th * form.maxW) / tw); tw = form.maxW; }
            if (form.maxH > 0 && th > form.maxH) { tw = Math.round((tw * form.maxH) / th); th = form.maxH; }
          }
        }
        tw = Math.max(2, Math.round(tw / 2) * 2);
        th = Math.max(2, Math.round(th / 2) * 2);
        const fps0 = list[0] && list[0].probe && list[0].probe.video && list[0].probe.video.fps;
        const needFpsNorm = fps0 && list.some((it) => {
          const f = it.probe && it.probe.video && it.probe.video.fps;
          return f && Math.abs(f - fps0) > 0.5;
        });
        const vChains = list.map((_, i) =>
          `[${i}:v]scale=${tw}:${th}:force_original_aspect_ratio=decrease,pad=${tw}:${th}:(ow-iw)/2:(oh-ih)/2:black,setsar=1${needFpsNorm ? `,fps=${Math.round(fps0)}` : ''},format=yuv420p[v${i}]`
        );
        const allHasAudio = list.every((it) => it.probe && it.probe.audio);
        if (allHasAudio) {
          const a0 = list[0].probe.audio;
          const needANorm = list.some((it) => {
            const a = it.probe.audio;
            return a.sampleRate !== a0.sampleRate || a.channels !== a0.channels;
          });
          const aChains = [];
          const aLabels = [];
          if (needANorm) {
            const targetSr = a0.sampleRate || 48000;
            const targetLayout = list.some((it) => it.probe.audio.channels > 1) ? 'stereo' : 'mono';
            list.forEach((_, i) => {
              aChains.push(`[${i}:a]aresample=${targetSr},aformat=sample_rates=${targetSr}:channel_layouts=${targetLayout}[a${i}]`);
              aLabels.push(`[a${i}]`);
            });
          } else {
            list.forEach((_, i) => aLabels.push(`[${i}:a]`));
          }
          const ins = list.map((_, i) => `[v${i}]${aLabels[i]}`).join('');
          args.push('-filter_complex', `${vChains.join(';')}${aChains.length ? ';' + aChains.join(';') : ''};${ins}concat=n=${n}:v=1:a=1[v][a]`, '-map', '[v]', '-map', '[a]');
          args.push('-c:v', 'libx264', '-crf', String(form.crf), '-preset', form.preset, '-pix_fmt', 'yuv420p');
          args.push('-c:a', 'aac', '-b:a', form.aBitrate);
        } else {
          const ins = list.map((_, i) => `[v${i}]`).join('');
          args.push('-filter_complex', `${vChains.join(';')};${ins}concat=n=${n}:v=1:a=0[v]`, '-map', '[v]');
          args.push('-c:v', 'libx264', '-crf', String(form.crf), '-preset', form.preset, '-pix_fmt', 'yuv420p', '-an');
        }
        const willStreamConcat = form.streamToDisk && savePickerSupported;
        if (!willStreamConcat && (outExt === 'mp4' || outExt === 'mov')) args.push('-movflags', '+faststart');
        args.push(outPath);
        return args;
      };

      const resolveBatchExt = (item) => {
        if (form.targetExt !== 'source') return form.targetExt;
        const srcExt = item ? extOf(item.file.name) : 'mp4';
        return VIDEO_CONTAINERS.some((c) => c.ext === srcExt) ? srcExt : 'mp4';
      };

      const subtitleTracks = computed(() => (firstItem.value && firstItem.value.probe && firstItem.value.probe.subtitles) || []);
      const extractSubCopyExt = computed(() => {
        const track = subtitleTracks.value[form.subTrackIdx || 0] || '';
        const low = track.toLowerCase();
        if (low.includes('ass') || low.includes('ssa')) return 'ass';
        if (low.includes('webvtt') || low.includes('vtt')) return 'vtt';
        if (low.includes('subrip') || low.includes('srt')) return 'srt';
        return 'mks';
      });

      const outputExt = computed(() => {
        if (!isMulti.value) {
          if (form.mode === 'gif') return form.gifExt;
          if (form.mode === 'extract') {
            if (form.extractType === 'frame') return form.extractFrameExt;
            if (form.extractType === 'subtitle') {
              return form.extractSubExt === 'copy' ? extractSubCopyExt.value : form.extractSubExt;
            }
            return form.extractAudioExt === 'copy' ? extractCopyExt.value : form.extractAudioExt;
          }
          return form.targetExt === 'source' ? resolveBatchExt(firstItem.value) : form.targetExt;
        }
        return form.targetExt === 'source' ? resolveBatchExt(firstItem.value) : form.targetExt;
      });

      const previewArgs = computed(() => {
        const base = firstItem.value ? sanitizeName(baseNameOf(firstItem.value.file.name)) : 'output';
        const ext = outputExt.value;
        if (isMulti.value && form.multiMode === 'concat') return buildConcatArgs(`/output/${base}-merged.${ext}`);
        return buildSingleArgs(firstItem.value, `/output/${base}.${ext}`);
      });

      const previewInputs = computed(() => {
        if (isMulti.value) return selectedFiles.value.map((it) => it.file.name);
        const list = firstItem.value ? [firstItem.value.file.name] : [];
        if (form.mode === 'remux' && subFile.value) list.push(subFile.value.name);
        else if (form.mode === 'trim' && !form.copyStream) {
          if (wmFile.value) list.push(wmFile.value.name);
          if (bgmFile.value) list.push(bgmFile.value.name);
        }
        return list;
      });

      const pushOutput = async (rawOut, downloadName, kind, elapsedMs, usedTrimStart) => {
        const ext = extOf(downloadName);
        const mime = getMime(ext);
        const blob = rawOut.file || new Blob([rawOut.data], { type: mime });
        const file = new File([blob], downloadName, { type: mime });
        const url = URL.createObjectURL(file);
        const meta = await inspectOutputMeta(url, kind);
        let dur = meta.duration || 0, w = meta.width || 0, h = meta.height || 0;
        if (!dur && !w && kind !== 'image') {
          const p = await probeFile(file);
          if (p) { dur = p.durationSec || 0; if (p.video) { w = p.video.width || 0; h = p.video.height || 0; } }
        }
        outputs.value.unshift({
          id: ++seq, url, file, selected: true, downloadName, kind, size: rawOut.size,
          duration: dur, width: w, height: h, unplayable: !meta.playable,
          elapsedMs, trimStart: usedTrimStart || 0, createdAt: new Date().toLocaleTimeString(),
        });
      };

      const useAsInput = (out) => {
        if (!out || !out.file) return;
        const kind = detectMediaKind(out.file);
        if (kind === 'audio' || kind === 'image') {
          const res = dispatchFiles([out.file]);
          toast(`已将「${out.downloadName}」转入${kind === 'audio' ? '音频' : '图片'}工作台`, 'ok');
          if (res && res.target) emit('go', res.target);
          return;
        }
        clearFiles();
        addFiles([out.file]);
        toast(`已将「${out.downloadName}」载入为新输入`, 'ok');
      };

      const run = async () => {
        const list = selectedFiles.value;
        if (!list.length) return toast('请至少勾选一个视频文件', 'warn');
        const ext = outputExt.value;
        const outKind = (!isMulti.value && (form.mode === 'gif' || (form.mode === 'extract' && form.extractType === 'frame')))
          ? 'image'
          : (!isMulti.value && form.mode === 'extract' && form.extractType === 'audio')
            ? 'audio'
            : (!isMulti.value && form.mode === 'extract' && form.extractType === 'subtitle')
              ? 'subtitle'
              : 'video';

        if (isMulti.value && form.multiMode === 'concat') {
          const base = baseNameOf(list[0].file.name);
          const mergeExt = form.targetExt === 'source' ? resolveBatchExt(list[0]) : ext;
          const safeOut = `/output/${sanitizeName(base)}-merged.${mergeExt}`;
          let saveHandle = null;
          if (form.streamToDisk && savePickerSupported) {
            try {
              saveHandle = await pickSaveHandle(`${base}-merged.${mergeExt}`, mergeExt);
            } catch (e) {
              if (e && e.name === 'AbortError') return;
              return toast('无法打开保存文件对话框：' + (e.message || e), 'warn');
            }
          }
          const useFastCopy = form.concatCopy && canFastVideoConcat.value.ok;
          let runFiles = list.map((it) => it.file);
          if (useFastCopy) {
            const manifest = 'ffconcat version 1.0\n' + list.map((_, idx) => `file '/input/f${idx + 2}.bin'`).join('\n') + '\n';
            runFiles = [new File([manifest], 'concat.txt', { type: 'text/plain' }), ...runFiles];
          }
          try {
            const res = await enqueue(`${useFastCopy ? '极速合并' : '合并'} ${list.length} 个视频`, () =>
              runOnce({
                files: runFiles,
                args: buildConcatArgs(safeOut),
                outputs: [safeOut],
                streamOutputs: !!saveHandle,
                outputHandle: saveHandle,
                stallMs: 180000,
              })
            );
            if (res.exitCode !== 0 || !res.outputs.length) {
              const reason = extractErrorLine(res.logs);
              return toast('合并失败' + (reason ? `：${reason}` : '，请查看日志'), 'warn', 5000);
            }
            await pushOutput(res.outputs[0], `${base}-merged.${mergeExt}`, 'video', res.elapsedMs, 0);
            toast(saveHandle ? '已直接流式落盘到选定文件' : (useFastCopy ? '极速无损合并完成' : '视频合并完成'), 'ok');
          } catch (e) { toast(e.message || '合并出错', 'warn'); }
          return;
        }

        const targets = isMulti.value ? list : [list[0]];
        const bS = isMulti.value && batchStart.value !== '' ? Number(batchStart.value) : undefined;
        const bE = isMulti.value && batchEnd.value !== '' ? Number(batchEnd.value) : undefined;
        let okCount = 0;
        let failCount = 0;

        for (let i = 0; i < targets.length; i++) {
          const it = targets[i];
          const itemExt = isMulti.value ? resolveBatchExt(it) : ext;
          const base = baseNameOf(it.file.name);
          const safeOut = `/output/${sanitizeName(base)}.${itemExt}`;
          let saveHandle = null;
          if (!isMulti.value && form.streamToDisk && savePickerSupported) {
            try {
              saveHandle = await pickSaveHandle(`${base}.${itemExt}`, itemExt);
            } catch (e) {
              if (e && e.name === 'AbortError') return;
              return toast('无法打开保存文件对话框：' + (e.message || e), 'warn');
            }
          }
          const args = buildSingleArgs(it, safeOut, bS, bE);
          const inFiles = [it.file];
          if (!isMulti.value && subFile.value && form.mode === 'remux') inFiles.push(subFile.value);
          else if (!isMulti.value && form.mode === 'trim' && !form.copyStream) {
            if (wmFile.value) inFiles.push(wmFile.value);
            if (bgmFile.value) inFiles.push(bgmFile.value);
          }
          try {
            const wc = window.MpWebCodecs;
            let res = null;
            let lastWcErr = '';
            const needWcWebm = itemExt === 'webm' && form.mode === 'trim' && !form.copyStream;
            if (wc && wc.canAccelerate(it, form, itemExt, { subFile: isMulti.value ? null : subFile.value })) {
              try {
                res = await enqueue(`${needWcWebm ? 'WebM VP9' : '硬编'} ${i + 1}/${targets.length}: ${it.file.name}`, () =>
                  wc.transcodeH264({
                    item: it,
                    form,
                    trimStart: isMulti.value ? bS : trimStart.value,
                    trimEnd: isMulti.value ? bE : trimEnd.value,
                    wmFile: isMulti.value ? null : wmFile.value,
                    bgmFile: isMulti.value ? null : bgmFile.value,
                    outPath: safeOut,
                    outputHandle: saveHandle,
                  })
                );
              } catch (wcErr) {
                lastWcErr = (wcErr && wcErr.message) || String(wcErr);
                window.MpCore.pushLog('[webcodecs] 回退 ffmpeg.wasm：' + lastWcErr);
                res = null;
              }
            }
            if (!res && needWcWebm) {
              failCount += 1;
              toast(`${it.file.name} 导出 WebM 失败：${lastWcErr || '当前仅支持 H.264 输入通过 WebCodecs 导出 WebM'}`, 'warn', 5500);
              continue;
            }
            if (!res) {
              res = await enqueue(`处理 ${i + 1}/${targets.length}: ${it.file.name}`, () =>
                runOnce({
                  files: inFiles,
                  args,
                  outputs: [safeOut],
                  streamOutputs: !!saveHandle,
                  outputHandle: saveHandle,
                  stallMs: 180000,
                })
              );
            }
            if (res.exitCode !== 0 || !res.outputs.length) {
              failCount += 1;
              const reason = extractErrorLine(res.logs) || `exitCode=${res.exitCode}`;
              toast(`${it.file.name} 失败：${reason}`, 'warn', 5000);
              continue;
            }
            await pushOutput(res.outputs[0], `${base}.${itemExt}`, outKind, res.elapsedMs, trimStart.value);
            okCount += 1;
            if (saveHandle) toast(`已直接流式落盘：${saveHandle.name || base + '.' + itemExt}`, 'ok');
          } catch (e) {
            failCount += 1;
            toast(`${it.file.name}: ${e.message}`, 'warn', 5000);
          }
        }
        if (okCount > 0 && failCount === 0) toast(targets.length > 1 ? `处理完成（${okCount}/${targets.length}）` : '处理完成', 'ok');
        else if (okCount > 0 && failCount > 0) toast(`处理完成：成功 ${okCount} 个，失败 ${failCount} 个`, 'warn', 4500);
      };

      const applyPreset = (id) => {
        if (id === 'copy') { form.mode = 'trim'; form.copyStream = true; toast('已切换至 -c copy 无损秒剪', 'info'); }
        else if (id === '720p') { form.mode = 'trim'; form.copyStream = false; form.vCodec = 'libx264'; form.scaleH = '720'; form.crf = 24; toast('已套用 H.264 720p 压缩', 'info'); }
        else if (id === 'v916') { form.mode = 'trim'; form.copyStream = false; form.aspectMode = 'pad-9-16'; toast('已套用 9:16 竖屏填充', 'info'); }
        else if (id === 'mp3') { form.mode = 'extract'; form.extractType = 'audio'; form.extractAudioExt = 'mp3'; toast('已切换至提取 MP3', 'info'); }
        else if (id === 'gif') { form.mode = 'gif'; form.gifExt = 'gif'; toast('已切换至转 GIF 动图', 'info'); }
      };

      const resetParams = () => {
        Object.assign(form, window.MpStore.reset('video'));
        subFile.value = null; wmFile.value = null; bgmFile.value = null;
        cropStageOn.value = false;
        toast('已恢复视频工作台默认参数', 'info');
      };

      return {
        form, files, selectedFiles, subFile, wmFile, bgmFile, outputs, previewItem,
        firstItem, isMulti, validContainers, canFastVideoConcat, savePickerSupported,
        cropStageOn, cropFrameUrl, vCrop, toggleVideoCrop, onVCropUpdate, clearVideoCrop,
        videoEl, duration, currentTime, playing, trimStart, trimEnd, hasTrim,
        batchStart, batchEnd, previewArgs, previewInputs, queueState,
        hasEq, hasFade, hasAfade, hasColorMixer, hwAccelSupported, srcVideoKbps,
        audioTracksList, subtitleTrackObjs, trackCfg, mkvPatching, canMkvInPlace, isMkvSource,
        openPickerSupported, hasTrackChanges, toggleKeepTrack, formatTrackLabel, patchMkvInPlace,
        addFiles, moveFile, removeFile, clearFiles,
        seekTo, togglePlay, previewSelection, onVideoTimeUpdate, setStartHere, setEndHere, resetTrim,
        run, useAsInput, applyPreset, resetParams, formatTime, formatDuration, srcAudioCodec, extractCopyExt, subtitleTracks, extractSubCopyExt,
      };
    },
    template: `
      <div class="studio">
        <!-- 左栏：媒体箱 -->
        <aside class="bin">
          <div class="card">
            <div class="card-hd"><span>📂 媒体箱</span></div>
            <mp-dropzone accept="video/*,.mkv,.flv,.ts,.mov,.avi,.wmv" :compact="files.length > 0"
              title="拖入或选择视频" sub="MP4 / MOV / MKV / WebM / AVI / FLV"
              @files="addFiles">
            </mp-dropzone>
            <mp-filelist :items="files" @move="moveFile" @remove="removeFile" @clear="clearFiles"></mp-filelist>
            <div class="mp-presets">
              <button type="button" class="chip" @click="applyPreset('copy')">-c copy 秒剪</button>
              <button type="button" class="chip" @click="applyPreset('720p')">720p 压缩</button>
              <button type="button" class="chip" @click="applyPreset('v916')">9:16 竖屏</button>
              <button type="button" class="chip" @click="applyPreset('mp3')">提取 MP3</button>
              <button type="button" class="chip" @click="applyPreset('gif')">转 GIF</button>
            </div>
          </div>
        </aside>

        <!-- 中栏：大预览舞台 + 底部产物条 -->
        <section class="stage">
          <div v-if="firstItem" class="card">
            <div class="card-hd">
              <span>🎬 预览舞台：{{ firstItem.file.name }}</span>
              <div class="mp-row-gap">
                <span v-if="firstItem.probe && firstItem.probe.video && firstItem.probe.video.fps" class="tag">
                  {{ firstItem.probe.video.width }}×{{ firstItem.probe.video.height }} · {{ firstItem.probe.video.fps }} fps
                </span>
                <button v-if="!isMulti && form.mode === 'trim' && !form.copyStream" type="button" class="btn btn-sm"
                  :class="{ 'btn-primary': cropStageOn }" @click="toggleVideoCrop">
                  {{ cropStageOn ? '✓ 完成框选' : '✂️ 框选画面' }}
                </button>
                <button v-if="!isMulti && form.mode === 'trim' && !form.copyStream && (cropStageOn || form.customCrop)"
                  type="button" class="btn btn-sm" @click="clearVideoCrop">
                  取消框选
                </button>
                <span v-if="hasTrim" class="tag ok">已选 {{ formatTime(trimStart) }} ~ {{ formatTime(trimEnd) }}（共 {{ formatDuration(Math.max(0, (trimEnd || duration) - trimStart)) }}）</span>
              </div>
            </div>
            <div v-show="!cropStageOn" class="mp-video-box">
              <video ref="videoEl" :src="firstItem.url" class="mp-video-el" playsinline
                @loadedmetadata="duration = $event.target.duration || duration; if (!trimEnd && duration) trimEnd = Number(duration.toFixed(2));"
                @timeupdate="onVideoTimeUpdate"
                @play="playing = true" @pause="playing = false; previewingSel = false" @ended="playing = false; previewingSel = false">
              </video>
            </div>
            <div v-if="cropStageOn && cropFrameUrl">
              <mp-cropper :src="cropFrameUrl" :crop="vCrop" @update:crop="onVCropUpdate"></mp-cropper>
            </div>
            <div class="mp-scrubber">
              <div class="mp-scrub-row">
                <button type="button" class="btn btn-sm" @click="togglePlay">{{ playing ? '⏸ 暂停' : '▶ 播放' }}</button>
                <button type="button" class="btn btn-sm" @click="seekTo(currentTime - 5)">‹ 5s</button>
                <button type="button" class="btn btn-sm" @click="seekTo(currentTime + 5)">5s ›</button>
                <span class="mp-time-txt">{{ formatTime(currentTime) }} / {{ formatTime(duration) }}</span>
              </div>
              <input type="range" class="mp-range" :min="0" :max="duration || 100" step="0.05"
                :value="currentTime" @input="seekTo(Number($event.target.value))" />
              <mp-timerange v-if="!isMulti"
                :duration="duration"
                :current-time="currentTime"
                v-model:trim-start="trimStart"
                v-model:trim-end="trimEnd"
                @seek="seekTo">
              </mp-timerange>
              <div v-if="!isMulti" class="mp-trim-inputs">
                <label>起点(s)<input v-model.number="trimStart" type="number" min="0" :max="duration || 99999" step="0.1" class="input input-sm" /></label>
                <button type="button" class="btn btn-sm" @click="setStartHere">设为起点</button>
                <label>终点(s)<input v-model.number="trimEnd" type="number" min="0" :max="duration || 99999" step="0.1" class="input input-sm" /></label>
                <button type="button" class="btn btn-sm" @click="setEndHere">设为终点</button>
                <button type="button" class="btn-link" @click="resetTrim">重置区间</button>
                <button type="button" class="btn btn-sm btn-primary" @click="previewSelection">▶ 预览选区</button>
              </div>
              <div class="mp-wave-note">快捷键：Space 播放/暂停 · ←/→ 快退/快进 5s（按住 Shift 为 1s）· I 设起点 · O 设终点 · P 预览选区 · R 重置</div>
            </div>
          </div>

          <div v-if="!firstItem" class="card mp-empty-stage">
            <div class="mp-empty-icon">🎬</div>
            <div class="mp-empty-title">从左侧媒体箱选择或拖入视频</div>
            <div class="mp-empty-sub">支持区间裁剪、H.264 压制、-c copy 无损转封装、画幅比例转换、图片水印叠加、提取音频与截图。</div>
          </div>

          <mp-outputs :items="outputs" @preview="previewItem = $event"
            @use-input="useAsInput"
            @remove="outputs.splice($event, 1)"
            @clear="outputs.forEach(o => { try { URL.revokeObjectURL(o.url); } catch(e){} }); outputs = []">
          </mp-outputs>
        </section>

        <!-- 右栏：检查器 -->
        <aside class="inspector">
          <div class="card">
            <div class="card-hd">
              <span>⚙️ 参数检查器</span>
              <button type="button" class="btn-link" @click="resetParams">重置</button>
            </div>

            <div v-if="isMulti">
              <mp-field label="多文件模式">
                <mp-seg v-model="form.multiMode" :options="[
                  { value: 'concat', label: '按顺序拼接' },
                  { value: 'batch', label: '逐个转换' },
                ]"></mp-seg>
              </mp-field>
              <div v-if="form.multiMode === 'concat'">
                <label class="mp-chk-pill" style="margin-bottom:8px;" :title="canFastVideoConcat.ok ? '编码与分辨率一致，直接 -c copy 拼接' : canFastVideoConcat.reason">
                  <input type="checkbox" v-model="form.concatCopy" :disabled="!canFastVideoConcat.ok" /> 极速保留原格式合并 (-c copy)
                </label>
                <div v-if="!canFastVideoConcat.ok && canFastVideoConcat.reason" class="mp-hint-warn" style="margin-bottom:8px;">
                  {{ canFastVideoConcat.reason }}
                </div>
                <mp-field v-if="!(form.concatCopy && canFastVideoConcat.ok)" label="拼接分辨率基准" hint="不同分辨率时自动等比对齐并补黑边">
                  <select v-model="form.concatScaleRef" class="input">
                    <option value="first">以第 1 个视频为准</option>
                    <option value="max">以最大宽高为准（保留高清）</option>
                    <option value="min">以最小宽高为准（编码更快）</option>
                    <option value="custom">按下方「分辨率缩放」设置</option>
                  </select>
                </mp-field>
              </div>
              <div v-if="form.multiMode === 'batch'" class="mp-row-2">
                <mp-field label="批量起点(s)"><input v-model="batchStart" type="number" min="0" step="0.1" class="input" placeholder="留空" /></mp-field>
                <mp-field label="批量终点(s)"><input v-model="batchEnd" type="number" min="0" step="0.1" class="input" placeholder="留空" /></mp-field>
              </div>
            </div>

            <div v-if="!isMulti">
              <mp-field label="处理模式">
                <mp-seg v-model="form.mode" :options="[
                  { value: 'trim', label: '剪辑/转码' },
                  { value: 'remux', label: '转封装' },
                  { value: 'gif', label: '转动图' },
                  { value: 'extract', label: '提音/截图/字幕' },
                ]"></mp-seg>
              </mp-field>
            </div>

            <mp-group v-if="isMulti || form.mode === 'trim' || form.mode === 'remux'" title="基础导出" :default-open="true">
              <mp-field label="目标容器">
                <div class="mp-row-gap">
                  <select v-model="form.targetExt" class="input">
                    <option v-if="isMulti" value="source">保持原格式</option>
                    <option v-for="c in validContainers" :key="c.ext" :value="c.ext">{{ c.label }}</option>
                  </select>
                  <label v-if="!isMulti && form.mode === 'trim'" class="mp-chk-pill" title="只搬字节，秒出产物">
                    <input type="checkbox" v-model="form.copyStream" /> -c copy
                  </label>
                  <label v-if="savePickerSupported && (!isMulti || form.multiMode === 'concat')" class="mp-chk-pill" title="开始处理时弹出系统保存框，边编码边流式写入磁盘，不占内存（适合大文件）">
                    <input type="checkbox" v-model="form.streamToDisk" /> 直接落盘
                  </label>
                </div>
                <div v-if="!isMulti && form.mode === 'trim' && form.copyStream" class="mp-hint-ok">
                  ⚡ 当前为不重编码模式（仅裁剪/转封装）；取消勾选 <code>-c copy</code> 可展开画质压制、画面框选、水印画中画与配乐混音
                </div>
                <div v-else-if="!isMulti && form.mode === 'trim' && !form.copyStream && form.targetExt === 'webm'" class="mp-hint-ok">
                  ⚡ 导出 WebM 将走 <strong>WebCodecs VP9 → IVF → Opus</strong> 混流（零 wasm 增量，目前支持 H.264 输入）
                </div>
              </mp-field>
              <mp-field v-if="!isMulti && form.mode === 'remux'" label="软字幕封装 (.srt/.ass/.vtt)">
                <div class="mp-row-gap">
                  <input type="file" accept=".srt,.ass,.ssa,.vtt" class="input" @change="subFile = $event.target.files[0] || null" />
                  <button v-if="subFile" type="button" class="btn btn-sm" @click="subFile = null">清除</button>
                </div>
              </mp-field>
            </mp-group>

            <mp-group v-if="!isMulti && form.mode === 'remux' && (audioTracksList.length || subtitleTrackObjs.length)"
              title="默认音轨 / 默认字幕管理" :default-open="true"
              :badge="hasTrackChanges ? '已修改' : (audioTracksList.length + '音 ' + subtitleTrackObjs.length + '字')">
              <div v-if="audioTracksList.length">
                <div class="mp-field-label" style="margin-bottom:4px;">音轨（勾选保留，单选设为默认）</div>
                <div class="mp-track-box">
                  <div v-for="t in audioTracksList" :key="'a' + t.idx" class="mp-track-row"
                    :class="{ 'is-drop': !trackCfg.keepAudio.includes(t.idx) }">
                    <input type="checkbox" :checked="trackCfg.keepAudio.includes(t.idx)"
                      title="勾选保留该音轨" @change="toggleKeepTrack('audio', t.idx, $event.target.checked)" />
                    <span class="mp-track-main" :title="t.raw">{{ formatTrackLabel(t) }}</span>
                    <span v-if="t.isDefault" class="tag ok">原默认</span>
                    <label class="mp-track-def">
                      <input type="radio" name="mp-def-audio" :checked="trackCfg.defaultAudio === t.idx"
                        :disabled="!trackCfg.keepAudio.includes(t.idx)"
                        @change="trackCfg.defaultAudio = t.idx" /> 默认
                    </label>
                  </div>
                </div>
              </div>
              <div v-if="subtitleTrackObjs.length" style="margin-top:8px;">
                <div class="mp-track-sub-hd">
                  <span class="mp-field-label">字幕轨（勾选保留，单选设为默认）</span>
                  <label class="mp-track-def">
                    <input type="radio" name="mp-def-sub" :checked="trackCfg.defaultSub === -1"
                      @change="trackCfg.defaultSub = -1" /> 无默认字幕
                  </label>
                </div>
                <div class="mp-track-box">
                  <div v-for="t in subtitleTrackObjs" :key="'s' + t.idx" class="mp-track-row"
                    :class="{ 'is-drop': !trackCfg.keepSubs.includes(t.idx) }">
                    <input type="checkbox" :checked="trackCfg.keepSubs.includes(t.idx)"
                      title="勾选保留该字幕轨" @change="toggleKeepTrack('sub', t.idx, $event.target.checked)" />
                    <span class="mp-track-main" :title="t.raw">{{ formatTrackLabel(t) }}</span>
                    <span v-if="t.isDefault" class="tag ok">原默认</span>
                    <span v-if="t.isForced" class="tag">forced</span>
                    <label class="mp-track-def">
                      <input type="radio" name="mp-def-sub" :checked="trackCfg.defaultSub === t.idx"
                        :disabled="!trackCfg.keepSubs.includes(t.idx)"
                        @change="trackCfg.defaultSub = t.idx" /> 默认
                    </label>
                  </div>
                </div>
              </div>
              <div v-if="canMkvInPlace" style="margin-top:10px;">
                <button type="button" class="btn btn-sm btn-block" :disabled="mkvPatching || queueState.running" @click="patchMkvInPlace">
                  {{ mkvPatching ? '正在原地修改…' : '⚡ MKV 原地改默认轨（免重封装 · 仅改 FlagDefault）' }}
                </button>
                <div class="mp-wave-note" style="margin-top:4px;">
                  需再次选中同一 MKV 授予写入权限；不改动视频/音频数据，若原轨道缺 FlagDefault 字节会自动提示改走下方「直接落盘」。
                </div>
              </div>
              <div v-else-if="isMkvSource && !subFile && form.targetExt === 'mkv'" class="mp-wave-note" style="margin-top:6px;">
                当前已勾选删轨或浏览器不支持写入句柄；请勾选上方「直接落盘」后点「开始处理」（纯 -c copy 不重编码，4MiB 流式缓冲）。
              </div>
            </mp-group>

            <mp-group v-if="form.mode !== 'remux' && !(form.mode === 'trim' && form.copyStream) && !(isMulti && form.multiMode === 'concat' && form.concatCopy && canFastVideoConcat.ok) && (isMulti || form.mode === 'trim')"
              title="编码与画质" :badge="form.vCodec">
              <div class="mp-row-2">
                <mp-field label="视频编码">
                  <select v-model="form.vCodec" class="input">
                    <option value="libx264">H.264 (libx264)</option>
                    <option value="mpeg4">MPEG-4</option>
                    <option value="mpeg2video">MPEG-2</option>
                  </select>
                </mp-field>
                <mp-field v-if="form.vCodec === 'libx264'" label="码率控制">
                  <select v-model="form.rateMode" class="input">
                    <option value="match">保持原画质（匹配源码率）</option>
                    <option value="crf">CRF 恒定画质</option>
                    <option value="size">目标体积 (MB)</option>
                  </select>
                </mp-field>
              </div>
              <div v-if="form.vCodec === 'libx264'" class="mp-row-2">
                <mp-field v-if="form.rateMode === 'crf'" label="CRF (14-35)">
                  <input v-model.number="form.crf" type="number" min="14" max="35" class="input" />
                </mp-field>
                <mp-field v-else-if="form.rateMode === 'size'" label="目标大小 (MB)">
                  <input v-model.number="form.targetMB" type="number" min="1" max="500" class="input" />
                </mp-field>
                <mp-field v-else label="源码率参考">
                  <input :value="srcVideoKbps ? ('≈ ' + srcVideoKbps + ' kbps') : '探测中 / 未知'" class="input" disabled />
                </mp-field>
                <mp-field label="编码速度 Preset">
                  <select v-model="form.preset" class="input">
                    <option value="ultrafast">ultrafast</option>
                    <option value="veryfast">veryfast</option>
                    <option value="fast">fast</option>
                    <option value="medium">medium</option>
                  </select>
                </mp-field>
              </div>
              <div v-if="form.vCodec === 'libx264' && form.rateMode === 'match'" class="mp-hint-ok" style="margin-bottom:6px;">
                {{ srcVideoKbps ? ('软编用 CRF 20 + maxrate≈' + Math.max(150, Math.round(srcVideoKbps * 1.15)) + 'kbps，硬编按 ≈' + Math.max(150, Math.round(srcVideoKbps * 1.1)) + 'kbps 优先 quality/VBR 压制，避免体积虚胖') : '未获取到源码率，将按 CRF 20 / 2.2Mbps(1080p) 智能压制' }}
              </div>
              <label v-if="hwAccelSupported && form.vCodec === 'libx264'" class="mp-chk" style="margin-bottom:6px;">
                <input type="checkbox" v-model="form.hwAccel" /> 优先显卡硬编 (WebCodecs，取消则强制 libx264 软编真 CRF)
              </label>
              <div class="mp-row-2">
                <mp-field label="帧率 FPS">
                  <select v-model="form.fps" class="input">
                    <option value="0">保持原帧率</option>
                    <option value="60">60 fps</option>
                    <option value="30">30 fps</option>
                    <option value="24">24 fps</option>
                    <option value="15">15 fps</option>
                  </select>
                </mp-field>
                <mp-field label="淡入淡出 (秒)" :hint="(hasFade && hasAfade) ? '' : '当前 wasm 未编入'">
                  <input v-model.number="form.fadeSec" type="number" min="0" max="10" step="0.5" class="input" :disabled="!hasFade && !hasAfade" />
                </mp-field>
              </div>
              <div v-if="!hasFade && form.fadeSec > 0" class="mp-hint-warn" style="margin-bottom:6px;">
                当前 wasm 未编入 fade/afade 滤镜，淡入淡出已自动跳过
              </div>
              <div class="mp-row-2">
                <mp-field label="音轨处理">
                  <select v-model="form.aMode" class="input">
                    <option value="aac">AAC 重编码</option>
                    <option value="mp3">MP3 重编码</option>
                    <option value="copy">原样复制</option>
                    <option value="mute">静音 (-an)</option>
                  </select>
                </mp-field>
                <mp-field v-if="form.aMode === 'aac' || form.aMode === 'mp3'" label="音频码率">
                  <select v-model="form.aBitrate" class="input">
                    <option value="96k">96k</option>
                    <option value="128k">128k</option>
                    <option value="192k">192k</option>
                    <option value="320k">320k</option>
                  </select>
                </mp-field>
              </div>
              <mp-field label="分辨率缩放">
                <mp-seg v-model="form.scaleMode" :options="[
                  { value: 'preset', label: '预设高度' },
                  { value: 'exact', label: '指定宽高' },
                  { value: 'max', label: '最大宽高 (不放大)' },
                ]"></mp-seg>
              </mp-field>
              <mp-field v-if="form.scaleMode === 'preset'" label="预设分辨率">
                <select v-model="form.scaleH" class="input">
                  <option value="0">保持原尺寸</option>
                  <option value="1080">1080p (-2:1080)</option>
                  <option value="720">720p (-2:720)</option>
                  <option value="480">480p (-2:480)</option>
                  <option value="360">360p (-2:360)</option>
                </select>
              </mp-field>
              <div v-if="form.scaleMode === 'exact'" class="mp-row-2">
                <mp-field label="宽度 (0=自适应)"><input v-model.number="form.scaleW" type="number" min="0" step="2" class="input" /></mp-field>
                <mp-field label="高度 (0=自适应)"><input v-model.number="form.scaleCustomH" type="number" min="0" step="2" class="input" /></mp-field>
              </div>
              <div v-if="form.scaleMode === 'max'" class="mp-row-2">
                <mp-field label="最大宽度 (0=不限)"><input v-model.number="form.maxW" type="number" min="0" step="2" class="input" /></mp-field>
                <mp-field label="最大高度 (0=不限)"><input v-model.number="form.maxH" type="number" min="0" step="2" class="input" /></mp-field>
              </div>
            </mp-group>

            <mp-group v-if="!isMulti && form.mode === 'trim' && !form.copyStream" title="画面裁剪、画幅与变换">
              <mp-field label="画幅比例 (Pad/Crop)">
                <select v-model="form.aspectMode" class="input">
                  <option value="none">保持原画幅</option>
                  <option value="pad-16-9">填充至 16:9 横屏</option>
                  <option value="pad-9-16">填充至 9:16 竖屏</option>
                  <option value="pad-1-1">填充至 1:1 方形</option>
                  <option value="crop-16-9">居中裁成 16:9</option>
                  <option value="crop-9-16">居中裁成 9:16</option>
                  <option value="crop-1-1">居中裁成 1:1</option>
                </select>
              </mp-field>
              <mp-field label="自定义裁剪 (w:h:x:y)" hint="留空不裁剪">
                <div class="mp-row-gap">
                  <input v-model="form.customCrop" class="input" placeholder="如 640:480:100:50" />
                  <button v-if="form.customCrop" type="button" class="btn btn-sm" @click="clearVideoCrop">清除</button>
                </div>
              </mp-field>
              <div class="mp-row-2">
                <mp-field label="旋转">
                  <select v-model="form.rotate" class="input">
                    <option value="0">0°</option>
                    <option value="90">顺时针 90°</option>
                    <option value="180">180°</option>
                    <option value="270">逆时针 90°</option>
                  </select>
                </mp-field>
                <mp-field label="倍速">
                  <select v-model.number="form.speed" class="input">
                    <option :value="0.5">0.5x</option>
                    <option :value="0.75">0.75x</option>
                    <option :value="1">1.0x</option>
                    <option :value="1.25">1.25x</option>
                    <option :value="1.5">1.5x</option>
                    <option :value="2">2.0x</option>
                  </select>
                </mp-field>
              </div>
              <div class="mp-row-gap" style="margin-bottom:8px;">
                <label class="mp-chk"><input type="checkbox" v-model="form.hflip" /> 水平镜像</label>
                <label class="mp-chk"><input type="checkbox" v-model="form.vflip" /> 上下翻转</label>
              </div>
              <div class="mp-row-3">
                <mp-field label="亮度" :hint="hasEq ? '' : '未编入'"><input v-model.number="form.brightness" type="number" min="-0.5" max="0.5" step="0.05" class="input" :disabled="!hasEq" /></mp-field>
                <mp-field label="对比度" :hint="hasEq ? '' : '未编入'"><input v-model.number="form.contrast" type="number" min="0.5" max="2" step="0.1" class="input" :disabled="!hasEq" /></mp-field>
                <mp-field label="饱和度" :hint="hasEq ? '' : '未编入'"><input v-model.number="form.saturation" type="number" min="0" max="2.5" step="0.1" class="input" :disabled="!hasEq" /></mp-field>
              </div>
              <div v-if="!hasEq && (Math.abs(form.brightness) > 0.001 || Math.abs(form.contrast - 1) > 0.01 || Math.abs(form.saturation - 1) > 0.01)" class="mp-hint-warn">
                当前 wasm 未编入 eq 滤镜，亮度/对比度/饱和度已自动跳过
              </div>
            </mp-group>

            <mp-group v-if="!isMulti && form.mode === 'trim' && !form.copyStream" title="水印 / 画中画与配乐混音" :badge="(wmFile || bgmFile) ? '已添加' : ''">
              <mp-field label="叠加水印或画中画视频 (图片/视频)">
                <div class="mp-row-gap">
                  <input type="file" accept="image/*,video/*" class="input" @change="wmFile = $event.target.files[0] || null" />
                  <button v-if="wmFile" type="button" class="btn btn-sm" @click="wmFile = null">清除</button>
                </div>
              </mp-field>
              <div v-if="wmFile" class="mp-row-3">
                <mp-field label="位置">
                  <select v-model="form.wmPos" class="input">
                    <option value="br">右下</option>
                    <option value="bl">左下</option>
                    <option value="tr">右上</option>
                    <option value="tl">左上</option>
                    <option value="center">居中</option>
                  </select>
                </mp-field>
                <mp-field label="宽度(%)"><input v-model.number="form.wmScale" type="number" min="5" max="80" class="input" /></mp-field>
                <mp-field label="透明度" :hint="hasColorMixer ? '' : '未编入'"><input v-model.number="form.wmOpacity" type="number" min="0.1" max="1" step="0.1" class="input" :disabled="!hasColorMixer" /></mp-field>
              </div>
              <div v-if="wmFile && !hasColorMixer && form.wmOpacity < 1" class="mp-hint-warn" style="margin-bottom:6px;">
                当前 wasm 未编入 colorchannelmixer，水印将按不透明叠加（PNG 自带透明通道不受影响）
              </div>
              <mp-field label="背景配乐 / 替换音轨 (音频)">
                <div class="mp-row-gap">
                  <input type="file" accept="audio/*" class="input" @change="bgmFile = $event.target.files[0] || null" />
                  <button v-if="bgmFile" type="button" class="btn btn-sm" @click="bgmFile = null">清除</button>
                </div>
              </mp-field>
              <div v-if="bgmFile" class="mp-row-2">
                <mp-field label="配乐方式">
                  <select v-model="form.bgmMode" class="input">
                    <option value="replace">替换原音轨</option>
                    <option value="mix">与原声混音 (amix)</option>
                  </select>
                </mp-field>
                <mp-field label="配乐音量"><input v-model.number="form.bgmVolume" type="number" min="0.1" max="3" step="0.1" class="input" /></mp-field>
              </div>
              <div class="mp-row-2" style="margin-top:4px;">
                <mp-field label="原声音量"><input v-model.number="form.aVolume" type="number" min="0.1" max="5" step="0.1" class="input" /></mp-field>
                <mp-field label="响度拉齐"><label class="mp-chk" style="margin-top:6px;"><input type="checkbox" v-model="form.aLoudnorm" /> loudnorm</label></mp-field>
              </div>
            </mp-group>

            <mp-group v-if="!isMulti && form.mode === 'gif'" title="动图导出设置" :default-open="true">
              <mp-field label="格式">
                <mp-seg v-model="form.gifExt" :options="[
                  { value: 'gif', label: 'GIF' },
                  { value: 'webp', label: 'WebP' },
                  { value: 'apng', label: 'APNG' },
                ]"></mp-seg>
              </mp-field>
              <div class="mp-row-2">
                <mp-field label="帧率 (FPS)"><input v-model.number="form.gifFps" type="number" min="1" max="30" class="input" /></mp-field>
                <mp-field label="宽度 (px)"><input v-model.number="form.gifWidth" type="number" min="120" max="1920" step="20" class="input" /></mp-field>
              </div>
            </mp-group>

            <mp-group v-if="!isMulti && form.mode === 'extract'" title="提取音轨 / 截图 / 字幕" :default-open="true">
              <mp-field label="类型">
                <mp-seg v-model="form.extractType" :options="[
                  { value: 'audio', label: '提取音轨' },
                  { value: 'frame', label: '截取当前帧' },
                  { value: 'subtitle', label: '提取字幕' },
                ]"></mp-seg>
              </mp-field>
              <mp-field v-if="form.extractType === 'audio'" label="输出音频">
                <select v-model="form.extractAudioExt" class="input">
                  <option value="copy">极速原音轨提取 (-c:a copy · .{{ extractCopyExt }})</option>
                  <option value="mp3">MP3 (192k 重编码)</option>
                  <option value="m4a">M4A / AAC (重编码)</option>
                  <option value="wav">WAV 无损</option>
                  <option value="flac">FLAC 无损</option>
                  <option value="opus">Opus (重编码)</option>
                </select>
                <div v-if="form.extractAudioExt === 'copy' && srcAudioCodec" class="mp-hint-ok">
                  ⚡ 源音轨编码 {{ srcAudioCodec }}，将直接封装为 .{{ extractCopyExt }}（零重编码）
                </div>
              </mp-field>
              <mp-field v-if="form.extractType === 'frame'" label="截图格式">
                <select v-model="form.extractFrameExt" class="input">
                  <option value="png">PNG 无损</option>
                  <option value="jpg">JPEG</option>
                  <option value="webp">WebP</option>
                </select>
              </mp-field>
              <div v-if="form.extractType === 'subtitle'">
                <div v-if="firstItem && !firstItem.probing && !subtitleTracks.length" class="mp-hint-warn" style="margin-bottom:8px;">
                  未在当前视频中探测到内嵌软字幕轨道（硬字幕/烧录字幕无法提取）
                </div>
                <mp-field v-if="subtitleTracks.length > 1" label="选择字幕轨道">
                  <select v-model.number="form.subTrackIdx" class="input">
                    <option v-for="(st, idx) in subtitleTracks" :key="idx" :value="idx">轨道 #{{ idx }}: {{ st }}</option>
                  </select>
                </mp-field>
                <mp-field label="输出字幕格式">
                  <select v-model="form.extractSubExt" class="input">
                    <option value="srt">SRT (.srt)</option>
                    <option value="ass">ASS (.ass)</option>
                    <option value="vtt">WebVTT (.vtt)</option>
                    <option value="copy">原样提取 (-c:s copy · .{{ extractSubCopyExt }})</option>
                  </select>
                </mp-field>
              </div>
            </mp-group>

            <mp-group v-if="form.mode !== 'remux' && !form.copyStream" title="高级附加参数">
              <mp-field label="附加 CLI 参数" hint="空格分隔">
                <input v-model="form.extraArgs" class="input" placeholder="如 -tune film" />
              </mp-field>
            </mp-group>

            <mp-cmdbar v-if="files.length" :args="previewArgs" :inputs="previewInputs"></mp-cmdbar>
            <div class="mp-action-bar">
              <button type="button" class="btn btn-primary btn-block" :disabled="!selectedFiles.length || queueState.running" @click="run">
                {{ queueState.running ? '处理中…' : '开始处理' }}
              </button>
            </div>
          </div>
        </aside>

        <mp-modal :item="previewItem" @close="previewItem = null"></mp-modal>
      </div>`,
  };

  G.VideoPage = VideoPage;
})();
