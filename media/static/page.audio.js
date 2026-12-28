/* 音频工作台（三栏非编布局）：媒体箱 + 中央波形裁剪与产物条 + 右侧折叠检查器。
   能力：波形拖拽裁剪试听、全格式互转、-c copy 无损秒剪、MP3 秒合并、amix 混音、响度/去静音/倍速/淡入淡出/带通/声道提取。 */
(function () {
  'use strict';

  const { ref, reactive, computed, watch, onMounted, onActivated, onDeactivated, onBeforeUnmount } = Vue;
  const {
    AUDIO_TARGETS, OPUS_SAMPLE_RATES, MISSING_FILTERS, audioCopyTargetForCodec, COPY_TRIM_UNSAFE, buildAtempoChain,
    detectMediaKind, sanitizeName, dedupFiles, baseNameOf, extOf, getMime,
    formatTime, formatDuration, toast, enqueue, runBatch, runOnce, probeFile,
    inspectOutputMeta, intake, consumeIntake, dispatchFiles, queueState, extractErrorLine,
  } = window.MpCore;
  const G = (window.myComponents = window.myComponents || {});

  const DEFAULTS = {
    multiMode: 'concat', // concat | mix | batch
    batchConcurrency: 1,
    targetExt: 'mp3',
    copyStream: false,
    sampleRate: '0',
    channels: '0',
    channelExtract: 'none', // none | left | right
    bitrate: '192k',
    volume: 1,
    speed: 1,
    loudnorm: false,
    silenceRemove: false,
    highpass: false,
    compressor: false,
    reverse: false,
    fadeSec: 0,
    extraArgs: '',
  };

  window.MpStore.define('audio', { label: '音频工作台', defaults: DEFAULTS });

  const AudioPage = {
    name: 'AudioPage',
    emits: ['go'],
    setup(props, { emit }) {
      const form = reactive(window.MpStore.init('audio', DEFAULTS));
      watch(() => ({ ...form }), () => window.MpStore.set('audio', form), { deep: true });

      const files = ref([]);
      const outputs = ref([]);
      const previewItem = ref(null);
      let seq = 0;

      const duration = ref(0);
      const trimStart = ref(0);
      const trimEnd = ref(0);
      const batchStart = ref('');
      const batchEnd = ref('');
      const waveRef = ref(null);
      const deletedRanges = ref([]);
      const deletedHistory = ref([]);
      let savedTargetBeforeCopy = form.targetExt;

      const mergeRanges = (list) => {
        const sorted = list
          .map((r) => ({ start: Math.max(0, Number(r.start) || 0), end: Math.max(0, Number(r.end) || 0) }))
          .filter((r) => r.end > r.start + 0.02)
          .sort((a, b) => a.start - b.start);
        const out = [];
        for (const r of sorted) {
          if (!out.length || r.start > out[out.length - 1].end + 0.02) out.push({ ...r });
          else out[out.length - 1].end = Math.max(out[out.length - 1].end, r.end);
        }
        return out;
      };

      const keepSegments = computed(() => {
        const dur = duration.value || 0;
        if (dur <= 0 || !deletedRanges.value.length) return dur > 0 ? [{ start: 0, end: dur }] : [];
        const segs = [];
        let cursor = 0;
        for (const dr of deletedRanges.value) {
          const s = Math.max(0, Math.min(dur, dr.start));
          const e = Math.max(s, Math.min(dur, dr.end));
          if (s > cursor + 0.04) segs.push({ start: Number(cursor.toFixed(2)), end: Number(s.toFixed(2)) });
          cursor = Math.max(cursor, e);
        }
        if (dur > cursor + 0.04) segs.push({ start: Number(cursor.toFixed(2)), end: Number(dur.toFixed(2)) });
        return segs;
      });

      const deletedTotalSec = computed(() =>
        deletedRanges.value.reduce((sum, r) => sum + Math.max(0, r.end - r.start), 0)
      );
      const keptTotalSec = computed(() =>
        keepSegments.value.reduce((sum, s) => sum + Math.max(0, s.end - s.start), 0)
      );
      const exportSegments = computed(() => {
        const dur = duration.value || 0;
        const s0 = Math.max(0, Number(trimStart.value) || 0);
        const e0 = Number(trimEnd.value) > 0 ? Math.min(dur || Number(trimEnd.value), Number(trimEnd.value)) : dur;
        if (e0 <= s0 + 0.04) return [];
        const out = [];
        for (const seg of keepSegments.value) {
          const a = Math.max(s0, seg.start);
          const b = Math.min(e0, seg.end);
          if (b > a + 0.04) out.push({ start: Number(a.toFixed(2)), end: Number(b.toFixed(2)) });
        }
        return out;
      });

      const deleteSelection = () => {
        const dur = duration.value || 0;
        const a = Math.max(0, Number(trimStart.value) || 0);
        const b = Number(trimEnd.value) > 0 ? Math.min(dur || Infinity, Number(trimEnd.value)) : dur;
        if (b <= a + 0.05) return toast('请先在波形上框选要删除的片段', 'warn');
        if (dur > 0 && a <= 0.05 && b >= dur - 0.05) return toast('不能删除整段音频', 'warn');
        deletedHistory.value.push(deletedRanges.value.map((r) => ({ ...r })));
        deletedRanges.value = mergeRanges([...deletedRanges.value, { start: a, end: b }]);
        trimStart.value = 0;
        trimEnd.value = dur ? Number(dur.toFixed(2)) : 0;
        toast(`已标记删除 ${a.toFixed(2)}s ~ ${b.toFixed(2)}s（支持 Ctrl+Z 撤销）`, 'info', 1800);
      };

      const undoDelete = () => {
        if (!deletedHistory.value.length) return;
        deletedRanges.value = deletedHistory.value.pop();
        toast('已撤销上一次删除', 'info', 1400);
      };

      const setStartHere = () => {
        const cur = waveRef.value ? waveRef.value.currentTime : 0;
        const t = Number((cur || 0).toFixed(2));
        trimStart.value = t;
        if (trimEnd.value > 0 && trimEnd.value <= t) trimEnd.value = duration.value ? Number(duration.value.toFixed(2)) : 0;
      };
      const setEndHere = () => {
        const cur = waveRef.value ? waveRef.value.currentTime : 0;
        trimEnd.value = Math.max(trimStart.value + 0.1, Number((cur || 0).toFixed(2)));
      };
      const resetSelection = () => {
        trimStart.value = 0;
        trimEnd.value = duration.value ? Number(duration.value.toFixed(2)) : 0;
      };
      const resetAll = () => {
        resetSelection();
        deletedRanges.value = [];
        deletedHistory.value = [];
      };
      const previewSelection = () => {
        if (waveRef.value && waveRef.value.previewSelection) waveRef.value.previewSelection();
      };

      const selectedFiles = computed(() => files.value.filter((it) => it.selected !== false));
      const firstItem = computed(() => selectedFiles.value[0] || files.value[0] || null);
      const isMulti = computed(() => selectedFiles.value.length > 1);

      const addFiles = async (list) => {
        const all = Array.from(list || []).filter(Boolean);
        if (!all.length) return;
        const matched = [];
        const others = [];
        for (const f of all) {
          if (detectMediaKind(f) === 'audio') matched.push(f);
          else others.push(f);
        }
        if (others.length) {
          const res = dispatchFiles(others);
          if (!matched.length && files.value.length === 0 && res) {
            toast('检测到非音频文件，已自动转入对应工作台', 'info');
            emit('go', res.target);
            return;
          }
          toast(`已将 ${others.length} 个非音频文件自动分流到对应工作台`, 'info');
        }
        const { unique: arr, skipped } = dedupFiles(files.value, matched);
        if (skipped > 0) toast(`已自动跳过 ${skipped} 个重复音频`, 'info');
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
        if (!hadFirst) { trimStart.value = 0; trimEnd.value = 0; duration.value = 0; }
      };

      const onAudioKeydown = (e) => {
        if (!firstItem.value || previewItem.value) return;
        const tag = e.target && e.target.tagName ? e.target.tagName.toLowerCase() : '';
        if (tag === 'input' || tag === 'textarea' || tag === 'select' || (e.target && e.target.isContentEditable)) return;
        if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'z' && !isMulti.value) {
          e.preventDefault();
          undoDelete();
          return;
        }
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        const wf = waveRef.value;
        if (!wf) return;

        if (e.code === 'Space') {
          e.preventDefault();
          wf.togglePlay();
        } else if (e.code === 'ArrowLeft') {
          e.preventDefault();
          wf.seekTo((wf.currentTime || 0) - (e.shiftKey ? 1 : 5));
        } else if (e.code === 'ArrowRight') {
          e.preventDefault();
          wf.seekTo((wf.currentTime || 0) + (e.shiftKey ? 1 : 5));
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
          resetSelection();
        } else if ((e.code === 'Delete' || e.code === 'Backspace') && !isMulti.value) {
          e.preventDefault();
          deleteSelection();
        }
      };

      const bindKeys = () => window.addEventListener('keydown', onAudioKeydown);
      const unbindKeys = () => window.removeEventListener('keydown', onAudioKeydown);

      const checkIntake = () => {
        const incoming = consumeIntake('audio');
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
          deletedRanges.value = [];
          deletedHistory.value = [];
        }
      };
      const clearFiles = () => {
        files.value.forEach((it) => { try { URL.revokeObjectURL(it.url); } catch (e) {} });
        files.value = [];
        duration.value = 0; trimStart.value = 0; trimEnd.value = 0;
        deletedRanges.value = [];
        deletedHistory.value = [];
      };

      const hasTrimSingle = computed(() => {
        if (!duration.value) return trimStart.value > 0 || trimEnd.value > 0;
        return trimStart.value > 0.05 || (trimEnd.value > 0 && trimEnd.value < duration.value - 0.05);
      });
      const hasTrimBatch = computed(() => batchStart.value !== '' || batchEnd.value !== '');

      const copyCheck = computed(() => {
        if (!firstItem.value) return { ok: true, reason: '' };
        if (!isMulti.value && deletedRanges.value.length > 0) {
          return { ok: false, reason: '已删除片段需重新拼接编码，不可用 -c copy' };
        }
        if (isMulti.value && form.multiMode === 'mix') {
          return { ok: false, reason: '混音叠加必须重编码，不可用 -c copy' };
        }
        if (isMulti.value && form.multiMode === 'concat') {
          const allMp3 = selectedFiles.value.every((it) => it.probe && it.probe.audio && it.probe.audio.codec === 'mp3');
          if (!allMp3) return { ok: false, reason: '多文件拼接仅当全部为 MP3 时支持 -c copy 秒合并' };
          return { ok: true, target: 'mp3', joinMp3: true };
        }
        const targets = isMulti.value ? selectedFiles.value : [firstItem.value];
        const trimming = isMulti.value ? hasTrimBatch.value : hasTrimSingle.value;
        for (let i = 0; i < targets.length; i++) {
          const it = targets[i];
          const codec = it.probe && it.probe.audio && it.probe.audio.codec;
          const srcExt = extOf(it.file.name);
          const mapped = codec ? audioCopyTargetForCodec(codec, srcExt) : (AUDIO_TARGETS.some((t) => t.ext === srcExt) ? srcExt : null);
          if (!mapped) return { ok: false, reason: `第 ${i + 1} 个文件 (${it.file.name}) 的编码 ${codec || srcExt} 不支持 -c copy` };
          if (trimming && COPY_TRIM_UNSAFE[mapped]) return { ok: false, reason: `第 ${i + 1} 个文件 (${mapped.toUpperCase()}) 不支持 -c copy 裁剪：${COPY_TRIM_UNSAFE[mapped]}` };
        }
        const firstCodec = firstItem.value.probe && firstItem.value.probe.audio && firstItem.value.probe.audio.codec;
        const firstMapped = firstCodec ? audioCopyTargetForCodec(firstCodec, extOf(firstItem.value.file.name)) : form.targetExt;
        return { ok: true, target: firstMapped || form.targetExt };
      });

      watch(() => form.copyStream, (on) => {
        if (on) {
          savedTargetBeforeCopy = form.targetExt;
          if (copyCheck.value.ok && copyCheck.value.target) form.targetExt = copyCheck.value.target;
        } else {
          form.targetExt = savedTargetBeforeCopy || 'mp3';
        }
      });
      watch(copyCheck, (chk) => {
        if (form.copyStream && chk.ok && chk.target && !isMulti.value) form.targetExt = chk.target;
      });

      const hasAfade = !MISSING_FILTERS.has('afade');
      const isOpusTarget = computed(() => form.targetExt === 'opus' || form.targetExt === 'webm');
      const isInvalidOpusRate = (ext, sr) =>
        (ext === 'opus' || ext === 'webm') && sr !== '0' && !OPUS_SAMPLE_RATES.includes(Number(sr));

      const channelExtractFilter = (item) => {
        if (form.channelExtract !== 'left' && form.channelExtract !== 'right') return '';
        const ch = item && item.probe && item.probe.audio && item.probe.audio.channels;
        if (ch === 1) return '';
        return `channelsplit=channels=${form.channelExtract === 'left' ? 'FL' : 'FR'}`;
      };

      const buildAudioFilters = (durForFade) => {
        const af = [];
        if (form.highpass) af.push('highpass=f=80', 'lowpass=f=12000');
        if (form.silenceRemove) af.push('silenceremove=start_periods=1:start_threshold=-45dB:stop_periods=-1:stop_duration=0.4:stop_threshold=-45dB');
        if (form.loudnorm) af.push('loudnorm=I=-16:TP=-1.5:LRA=11');
        if (form.compressor) af.push('acompressor');
        if (form.reverse) af.push('areverse');
        if (Math.abs(form.volume - 1) > 0.01) af.push(`volume=${Number(form.volume).toFixed(2)}`);
        af.push(...buildAtempoChain(form.speed));
        if (form.fadeSec > 0 && hasAfade) {
          const f = Number(form.fadeSec);
          af.push(`afade=t=in:st=0:d=${f}`);
          if (durForFade > f * 2) af.push(`afade=t=out:st=${(durForFade - f).toFixed(2)}:d=${f}`);
        }
        return af;
      };

      const encodeArgsForExt = (ext) => {
        const t = AUDIO_TARGETS.find((x) => x.ext === ext) || AUDIO_TARGETS[0];
        const args = ['-c:a', t.codec];
        if (t.lossy) args.push('-b:a', form.bitrate);
        if (form.sampleRate !== '0') {
          const sr = isInvalidOpusRate(ext, form.sampleRate) ? '48000' : form.sampleRate;
          args.push('-ar', sr);
        }
        if (form.channels !== '0' && form.channelExtract === 'none') args.push('-ac', form.channels);
        return args;
      };

      const buildSingleArgs = (item, outPath, bStart, bEnd, forceExt) => {
        const ext = forceExt || form.targetExt;
        const args = ['-hide_banner', '-y'];
        const durLimit = item && item.probe && item.probe.durationSec ? item.probe.durationSec : duration.value;

        // 若有波形「删除选区」编辑历史：只导出当前选区与保留片段的交集，并用 atrim + concat 拼接
        if (bStart === undefined && bEnd === undefined && !isMulti.value && deletedRanges.value.length > 0 && exportSegments.value.length > 0) {
          const segs = exportSegments.value;
          const keptDur = segs.reduce((sum, s) => sum + (s.end - s.start), 0);
          const fadeDur = keptDur > 0 ? keptDur / (form.speed || 1) : 0;
          const af = buildAudioFilters(fadeDur);
          const fc = [];
          const labels = [];
          segs.forEach((seg, idx) => {
            fc.push(`[0:a]atrim=start=${seg.start}:end=${seg.end}[s${idx}]`);
            labels.push(`[s${idx}]`);
          });
          let curLabel = '[s0]';
          if (segs.length > 1) {
            fc.push(`${labels.join('')}concat=n=${segs.length}:v=0:a=1[aconcat]`);
            curLabel = '[aconcat]';
          }
          const chf = channelExtractFilter(item);
          if (chf) {
            fc.push(`${curLabel}${chf}[ach]`);
            curLabel = '[ach]';
          }
          if (af.length) {
            fc.push(`${curLabel}${af.join(',')}[aout]`);
            curLabel = '[aout]';
          }
          args.push('-threads', '1', '-i', '/input/input.bin', '-filter_complex', fc.join(';'), '-map', curLabel);
          args.push('-threads', '1', '-filter_threads', '1', '-vn', ...encodeArgsForExt(ext));
          if (form.extraArgs.trim()) args.push(...form.extraArgs.trim().split(/\s+/));
          args.push(outPath);
          return args;
        }

        const sVal = bStart !== undefined ? bStart : trimStart.value;
        const eVal = bEnd !== undefined ? bEnd : trimEnd.value;
        const start = Math.max(0, Number(sVal) || 0);
        const end = (eVal > 0 && (!durLimit || eVal < durLimit - 0.02)) ? Number(eVal) : 0;
        const span = end > start ? Number((end - start).toFixed(3)) : 0;

        const isCopy = form.copyStream && copyCheck.value.ok;
        const outSpan = (span > 0 && !isCopy && Math.abs(form.speed - 1) > 0.01)
          ? Number((span / form.speed).toFixed(3))
          : span;

        if (start > 0) args.push('-ss', String(start));
        args.push('-threads', '1', '-i', '/input/input.bin');
        if (outSpan > 0) args.push('-t', String(outSpan));

        if (isCopy) {
          args.push('-vn', '-c:a', 'copy', outPath);
          return args;
        }
        const fadeDur = outSpan || (durLimit ? durLimit / (form.speed || 1) : 0);
        const chf = channelExtractFilter(item);
        const af = buildAudioFilters(fadeDur);
        if (chf) {
          const fc = [`[0:a]${chf}[ach]`];
          let curLabel = '[ach]';
          if (af.length) {
            fc.push(`[ach]${af.join(',')}[aout]`);
            curLabel = '[aout]';
          }
          args.push('-filter_complex', fc.join(';'), '-map', curLabel);
        } else if (af.length) {
          args.push('-af', af.join(','));
        }
        args.push('-threads', '1', '-filter_threads', '1', '-vn', ...encodeArgsForExt(ext));
        if (form.extraArgs.trim()) args.push(...form.extraArgs.trim().split(/\s+/));
        args.push(outPath);
        return args;
      };

      const canFastMp3Join = computed(() => {
        if (!isMulti.value || form.multiMode !== 'concat' || form.targetExt !== 'mp3') return false;
        const list = selectedFiles.value;
        if (!list.every((it) => it.probe && it.probe.audio && it.probe.audio.codec === 'mp3')) return false;
        const s0 = list[0].probe.audio;
        return list.every((it) => it.probe.audio.sampleRate === s0.sampleRate && it.probe.audio.channels === s0.channels);
      });

      const buildMultiArgs = (outPath) => {
        if (canFastMp3Join.value && form.copyStream) {
          return ['-hide_banner', '-y', '-threads', '1', '-i', '/input/joined.bin', '-vn', '-c:a', 'copy', outPath];
        }
        const args = ['-hide_banner', '-y'];
        const list = selectedFiles.value;
        list.forEach((_, idx) => args.push('-threads', '1', '-i', idx === 0 ? '/input/input.bin' : `/input/f${idx + 1}.bin`));
        const n = list.length;
        const a0 = list[0] && list[0].probe && list[0].probe.audio;
        const needNorm = form.multiMode === 'concat' && a0 && list.some((it) => {
          const a = it.probe && it.probe.audio;
          return !a || a.sampleRate !== a0.sampleRate || a.channels !== a0.channels;
        });
        const fc = [];
        const inLabels = [];
        if (needNorm) {
          const targetSr = a0.sampleRate || 48000;
          const targetLayout = list.some((it) => it.probe && it.probe.audio && it.probe.audio.channels > 1) ? 'stereo' : 'mono';
          list.forEach((_, i) => {
            fc.push(`[${i}:a]aresample=${targetSr},aformat=sample_rates=${targetSr}:channel_layouts=${targetLayout}[an${i}]`);
            inLabels.push(`[an${i}]`);
          });
        } else {
          list.forEach((_, i) => inLabels.push(`[${i}:a]`));
        }
        const op = form.multiMode === 'mix' ? `amix=inputs=${n}:duration=longest:normalize=0` : `concat=n=${n}:v=0:a=1`;
        fc.push(`${inLabels.join('')}${op}[cat]`);
        let curLabel = '[cat]';
        const chf = channelExtractFilter(list[0]);
        if (chf) {
          fc.push(`${curLabel}${chf}[ach]`);
          curLabel = '[ach]';
        }
        const af = buildAudioFilters(0);
        if (af.length) {
          fc.push(`${curLabel}${af.join(',')}[out]`);
          curLabel = '[out]';
        }
        args.push('-filter_complex', fc.join(';'), '-map', curLabel);
        const outExt = form.targetExt === 'source' ? 'mp3' : form.targetExt;
        args.push('-threads', '1', '-filter_threads', '1', ...encodeArgsForExt(outExt));
        if (form.extraArgs.trim()) args.push(...form.extraArgs.trim().split(/\s+/));
        args.push(outPath);
        return args;
      };

      const resolveBatchExt = (item) => {
        if (form.targetExt !== 'source') return form.targetExt;
        const c = item && item.probe && item.probe.audio && item.probe.audio.codec;
        const srcExt = item ? extOf(item.file.name) : 'mp3';
        return (c && audioCopyTargetForCodec(c, srcExt)) || (AUDIO_TARGETS.some((t) => t.ext === srcExt) ? srcExt : 'mp3');
      };

      const previewArgs = computed(() => {
        const base = firstItem.value ? sanitizeName(baseNameOf(firstItem.value.file.name)) : 'output';
        if (isMulti.value && form.multiMode !== 'batch') {
          const ext = form.targetExt === 'source' ? 'mp3' : form.targetExt;
          return buildMultiArgs(`/output/${base}-merged.${ext}`);
        }
        const ext = resolveBatchExt(firstItem.value);
        return buildSingleArgs(firstItem.value, `/output/${base}.${ext}`, undefined, undefined, ext);
      });

      const pushOutput = async (rawOut, downloadName, elapsedMs, usedTrimStart) => {
        const ext = extOf(downloadName);
        const mime = getMime(ext);
        const blob = rawOut.file || new Blob([rawOut.data], { type: mime });
        const file = new File([blob], downloadName, { type: mime });
        const url = URL.createObjectURL(file);
        const meta = await inspectOutputMeta(url, 'audio');
        let dur = meta.duration || 0;
        if (!dur) {
          const p = await probeFile(file);
          if (p) dur = p.durationSec || 0;
        }
        outputs.value.unshift({
          id: ++seq, url, file, selected: true, downloadName, kind: 'audio', size: rawOut.size,
          duration: dur, width: 0, height: 0, unplayable: !meta.playable,
          elapsedMs, trimStart: usedTrimStart || 0, createdAt: new Date().toLocaleTimeString(),
        });
      };

      const useAsInput = (out) => {
        if (!out || !out.file) return;
        clearFiles();
        addFiles([out.file]);
        toast(`已将「${out.downloadName}」载入为新输入`, 'ok');
      };

      const run = async () => {
        const list = selectedFiles.value;
        if (!list.length) return toast('请至少勾选一个音频文件', 'warn');
        if (form.copyStream && !copyCheck.value.ok) return toast(copyCheck.value.reason, 'warn');

        if (isMulti.value && form.multiMode !== 'batch') {
          const base = baseNameOf(list[0].file.name);
          const ext = form.targetExt === 'source' ? 'mp3' : form.targetExt;
          const safeOut = `/output/${sanitizeName(base)}-merged.${ext}`;
          const joinInputs = canFastMp3Join.value && form.copyStream;
          try {
            const res = await enqueue(`${form.multiMode === 'mix' ? '混音' : '拼接'} ${list.length} 个音频`, () =>
              runOnce({ files: list.map((it) => it.file), args: buildMultiArgs(safeOut), outputs: [safeOut], joinInputs, stallMs: 120000 })
            );
            if (res.exitCode !== 0 || !res.outputs.length) {
              const reason = extractErrorLine(res.logs);
              return toast('处理失败' + (reason ? `：${reason}` : '，请查看日志'), 'warn', 5000);
            }
            await pushOutput(res.outputs[0], `${base}-merged.${ext}`, res.elapsedMs, 0);
            toast(joinInputs ? 'MP3 秒合并完成' : '音频合并完成', 'ok');
          } catch (e) { toast(e.message || '处理出错', 'warn'); }
          return;
        }

        const targets = isMulti.value ? list : [list[0]];
        const bS = isMulti.value && batchStart.value !== '' ? Number(batchStart.value) : undefined;
        const bE = isMulti.value && batchEnd.value !== '' ? Number(batchEnd.value) : undefined;
        const concurrency = isMulti.value ? (Number(form.batchConcurrency) || 1) : 1;
        let okCount = 0;
        let failCount = 0;
        let lastErr = '';

        const processOne = async (it, i) => {
          const base = baseNameOf(it.file.name);
          let ext = isMulti.value ? resolveBatchExt(it) : (form.targetExt === 'source' ? resolveBatchExt(it) : form.targetExt);
          if (isMulti.value && form.copyStream) {
            const c = it.probe && it.probe.audio && it.probe.audio.codec;
            ext = (c && audioCopyTargetForCodec(c, extOf(it.file.name))) || extOf(it.file.name) || ext;
          }
          const safeOut = `/output/${sanitizeName(base)}.${ext}`;
          const args = buildSingleArgs(it, safeOut, bS, bE, ext);
          try {
            const res = await runOnce({ files: [it.file], args, outputs: [safeOut], fixDuration: !!form.copyStream });
            if (res.exitCode !== 0 || !res.outputs.length) {
              failCount += 1;
              lastErr = extractErrorLine(res.logs) || `exitCode=${res.exitCode}`;
              toast(`${it.file.name} 失败：${lastErr}`, 'warn', 5000);
              return;
            }
            await pushOutput(res.outputs[0], `${base}.${ext}`, res.elapsedMs, trimStart.value);
            okCount += 1;
          } catch (e) {
            failCount += 1;
            lastErr = e.message || String(e);
            toast(`${it.file.name}: ${lastErr}`, 'warn', 5000);
          }
        };

        if (targets.length > 1) {
          await runBatch(targets, processOne, {
            concurrency,
            label: '音频批处理',
            itemLabel: (it, idx, total) => `转换 ${idx + 1}/${total}: ${it.file.name}`,
          });
        } else {
          await enqueue(`转换 1/1: ${targets[0].file.name}`, () => processOne(targets[0], 0));
        }
        if (okCount > 0 && failCount === 0) toast(targets.length > 1 ? `音频处理完成（${okCount}/${targets.length}）` : '音频处理完成', 'ok');
        else if (okCount > 0 && failCount > 0) toast(`处理完成：成功 ${okCount} 个，失败 ${failCount} 个`, 'warn', 4500);
      };

      const applyPreset = (id) => {
        form.copyStream = false;
        if (id === 'asr') { form.targetExt = 'wav'; form.sampleRate = '16000'; form.channels = '1'; toast('已套用 ASR 16k 单声道 WAV', 'info'); }
        else if (id === 'mp3') { form.targetExt = 'mp3'; form.bitrate = '192k'; form.sampleRate = '0'; form.channels = '0'; toast('已套用 MP3 192k', 'info'); }
        else if (id === 'opus') { form.targetExt = 'opus'; form.bitrate = '64k'; toast('已套用 Opus 64k', 'info'); }
        else if (id === 'loudnorm') { form.loudnorm = !form.loudnorm; toast(form.loudnorm ? '已开启响度拉齐' : '已关闭响度拉齐', 'info'); }
        else if (id === 'silence') { form.silenceRemove = !form.silenceRemove; toast(form.silenceRemove ? '已开启去静音' : '已关闭去静音', 'info'); }
        else if (id === 'trim30') {
          if (isMulti.value) { form.multiMode = 'batch'; batchStart.value = '0'; batchEnd.value = '30'; }
          else { trimStart.value = 0; trimEnd.value = duration.value ? Math.min(30, duration.value) : 30; }
          toast('已设置裁剪前 30 秒', 'info');
        } else if (id === 'speed2') { form.speed = form.speed === 2 ? 1 : 2; toast(`倍速已设为 ${form.speed}x`, 'info'); }
      };

      const resetParams = () => {
        Object.assign(form, window.MpStore.reset('audio'));
        toast('已恢复音频工作台默认参数', 'info');
      };

      return {
        form, files, selectedFiles, outputs, previewItem, firstItem, isMulti,
        duration, trimStart, trimEnd, hasTrim: hasTrimSingle, batchStart, batchEnd, waveRef,
        deletedRanges, deletedHistory, deletedTotalSec, keptTotalSec,
        AUDIO_TARGETS, copyCheck, canFastMp3Join, previewArgs, queueState,
        hasAfade, isOpusTarget,
        addFiles, moveFile, removeFile, clearFiles,
        setStartHere, setEndHere, resetSelection, resetAll, previewSelection, deleteSelection, undoDelete,
        run, useAsInput, applyPreset, resetParams, formatTime, formatDuration,
      };
    },
    template: `
      <div class="studio">
        <aside class="bin">
          <div class="card">
            <div class="card-hd"><span>📂 媒体箱</span></div>
            <mp-dropzone accept="audio/*,.mp3,.wav,.m4a,.aac,.ogg,.opus,.flac,.wma,.amr,.aiff" :compact="files.length > 0"
              title="拖入或选择音频" sub="MP3 / WAV / M4A / FLAC / Opus / OGG / WMA / AMR"
              @files="addFiles">
            </mp-dropzone>
            <mp-filelist :items="files" @move="moveFile" @remove="removeFile" @clear="clearFiles"></mp-filelist>
            <div class="mp-presets">
              <button type="button" class="chip" @click="applyPreset('asr')">ASR 16k单声道</button>
              <button type="button" class="chip" @click="applyPreset('mp3')">MP3 192k</button>
              <button type="button" class="chip" @click="applyPreset('opus')">Opus 64k</button>
              <button type="button" class="chip" :class="{ on: form.loudnorm }" @click="applyPreset('loudnorm')">响度拉齐</button>
              <button type="button" class="chip" :class="{ on: form.silenceRemove }" @click="applyPreset('silence')">去静音</button>
              <button type="button" class="chip" @click="applyPreset('trim30')">前30秒</button>
              <button type="button" class="chip" :class="{ on: form.speed === 2 }" @click="applyPreset('speed2')">2倍速</button>
            </div>
          </div>
        </aside>

        <section class="stage">
          <div v-if="firstItem" class="card">
            <div class="card-hd">
              <span>🎵 波形裁剪与试听：{{ firstItem.file.name }}</span>
              <div class="mp-row-gap">
                <span v-if="isMulti" class="tag">仅预览第 1 个文件</span>
                <span v-if="!isMulti && deletedRanges.length" class="tag warn">已删 {{ deletedRanges.length }} 段（-{{ formatDuration(deletedTotalSec) }} · 剩余 {{ formatDuration(keptTotalSec) }}）</span>
                <span v-if="hasTrim" class="tag ok">已选 {{ formatTime(trimStart) }} ~ {{ formatTime(trimEnd) }}（共 {{ formatDuration(Math.max(0, (trimEnd || duration) - trimStart)) }}）</span>
              </div>
            </div>
            <mp-waveform
              ref="waveRef"
              :file="firstItem.file"
              :url="firstItem.url"
              :duration="duration"
              :deleted-ranges="isMulti ? [] : deletedRanges"
              v-model:trim-start="trimStart"
              v-model:trim-end="trimEnd"
              @duration-detected="if ($event > 0) { duration = $event; if (!trimEnd) trimEnd = Number($event.toFixed(2)); }">
            </mp-waveform>
            <div v-if="!isMulti" class="mp-trim-inputs" style="margin-top:10px;">
              <label>起点(s)<input v-model.number="trimStart" type="number" min="0" :max="duration || 99999" step="0.1" class="input input-sm" /></label>
              <button type="button" class="btn btn-sm" @click="setStartHere">设为起点</button>
              <label>终点(s)<input v-model.number="trimEnd" type="number" min="0" :max="duration || 99999" step="0.1" class="input input-sm" /></label>
              <button type="button" class="btn btn-sm" @click="setEndHere">设为终点</button>
              <button type="button" class="btn btn-sm" @click="deleteSelection" title="标记删除当前选中的噪音或静音片段（导出时自动拼接其余部分）">✂ 删除选区</button>
              <button v-if="deletedHistory.length" type="button" class="btn btn-sm" @click="undoDelete">↩ 撤销删除 ({{ deletedHistory.length }})</button>
              <button type="button" class="btn-link" @click="resetSelection">重置选区</button>
              <button v-if="deletedRanges.length" type="button" class="btn-link" @click="resetAll">重置全部</button>
              <button type="button" class="btn btn-sm btn-primary" @click="previewSelection">▶ 预览选区</button>
            </div>
            <div v-if="!isMulti" class="mp-wave-note">快捷键：Space 播放/暂停 · ←/→ 快退/快进 5s（按住 Shift 为 1s）· I 设起点 · O 设终点 · P 预览选区 · Del 删除选区 · Ctrl+Z 撤销 · R 重置选区</div>
          </div>

          <div v-if="!firstItem" class="card mp-empty-stage">
            <div class="mp-empty-icon">🎵</div>
            <div class="mp-empty-title">从左侧媒体箱选择或拖入音频</div>
            <div class="mp-empty-sub">支持波形拖拽裁剪、试听、MP3/AAC/Opus/FLAC/WAV 互转、MP3 秒合并与混音叠加。</div>
          </div>

          <mp-outputs :items="outputs" @preview="previewItem = $event"
            @use-input="useAsInput"
            @remove="outputs.splice($event, 1)"
            @clear="outputs.forEach(o => { try { URL.revokeObjectURL(o.url); } catch(e){} }); outputs = []">
          </mp-outputs>
        </section>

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
                  { value: 'mix', label: '混音叠加' },
                  { value: 'batch', label: '逐个转换' },
                ]"></mp-seg>
              </mp-field>
              <div v-if="form.multiMode === 'batch'" class="mp-row-2">
                <mp-field label="批量起点(s)"><input v-model="batchStart" type="number" min="0" step="0.1" class="input" placeholder="留空" /></mp-field>
                <mp-field label="批量终点(s)"><input v-model="batchEnd" type="number" min="0" step="0.1" class="input" placeholder="留空" /></mp-field>
              </div>
              <mp-field v-if="form.multiMode === 'batch'" label="同时处理数">
                <mp-seg v-model="form.batchConcurrency" :options="[
                  { value: 1, label: '1 (逐个)' },
                  { value: 2, label: '2' },
                  { value: 3, label: '3' },
                  { value: 4, label: '4' },
                  { value: 6, label: '6' },
                ]"></mp-seg>
              </mp-field>
              <div v-if="canFastMp3Join" class="mp-hint-ok">⚡ 同参数 MP3，勾选「-c copy」可走 0.06s 字节秒合并</div>
            </div>

            <mp-group title="基础导出" :default-open="true">
              <mp-field label="目标格式">
                <div class="mp-row-gap">
                  <select v-model="form.targetExt" class="input" :disabled="form.copyStream && copyCheck.ok">
                    <option v-if="isMulti && form.multiMode === 'batch'" value="source">保持原格式</option>
                    <option v-for="t in AUDIO_TARGETS" :key="t.ext" :value="t.ext">{{ t.label }}</option>
                  </select>
                  <label class="mp-chk-pill" :title="copyCheck.ok ? '只搬字节，极速完成' : copyCheck.reason">
                    <input type="checkbox" v-model="form.copyStream" :disabled="!copyCheck.ok" /> -c copy
                  </label>
                </div>
                <div v-if="!copyCheck.ok" class="mp-hint-warn">{{ copyCheck.reason }}</div>
              </mp-field>
            </mp-group>

            <mp-group v-if="!(form.copyStream && copyCheck.ok)" title="采样率、声道与码率">
              <div class="mp-row-3">
                <mp-field label="采样率">
                  <select v-model="form.sampleRate" class="input">
                    <option value="0">保持</option>
                    <option value="8000">8000 Hz</option>
                    <option value="16000">16000 Hz</option>
                    <option value="22050" :disabled="isOpusTarget">22050 Hz{{ isOpusTarget ? ' (Opus 不支持)' : '' }}</option>
                    <option value="44100" :disabled="isOpusTarget">44100 Hz{{ isOpusTarget ? ' (Opus 不支持)' : '' }}</option>
                    <option value="48000">48000 Hz</option>
                  </select>
                </mp-field>
                <mp-field label="声道">
                  <select v-model="form.channels" class="input">
                    <option value="0">保持</option>
                    <option value="1">单声道</option>
                    <option value="2">立体声</option>
                  </select>
                </mp-field>
                <mp-field label="码率">
                  <select v-model="form.bitrate" class="input">
                    <option value="64k">64k</option>
                    <option value="96k">96k</option>
                    <option value="128k">128k</option>
                    <option value="192k">192k</option>
                    <option value="256k">256k</option>
                    <option value="320k">320k</option>
                  </select>
                </mp-field>
              </div>
              <div v-if="isOpusTarget && (form.sampleRate === '22050' || form.sampleRate === '44100')" class="mp-hint-warn">
                Opus 仅支持 8k/16k/48kHz，导出时将自动重采样为 48000 Hz
              </div>
              <mp-field label="单声道提取 (channelsplit)">
                <mp-seg v-model="form.channelExtract" :options="[
                  { value: 'none', label: '保持原声道' },
                  { value: 'left', label: '仅左声道' },
                  { value: 'right', label: '仅右声道' },
                ]"></mp-seg>
              </mp-field>
            </mp-group>

            <mp-group v-if="!(form.copyStream && copyCheck.ok)" title="音频滤镜与效果">
              <div class="mp-row-3">
                <mp-field label="音量倍率"><input v-model.number="form.volume" type="number" min="0.1" max="5" step="0.1" class="input" /></mp-field>
                <mp-field label="倍速 (atempo)"><input v-model.number="form.speed" type="number" min="0.25" max="4" step="0.05" class="input" /></mp-field>
                <mp-field label="淡入淡出(s)" :hint="hasAfade ? '' : '当前 wasm 未编入'"><input v-model.number="form.fadeSec" type="number" min="0" max="10" step="0.5" class="input" :disabled="!hasAfade" /></mp-field>
              </div>
              <div v-if="!hasAfade && form.fadeSec > 0" class="mp-hint-warn">
                当前 wasm 未编入 afade 滤镜，淡入淡出已自动跳过
              </div>
              <div class="mp-row-gap" style="flex-wrap:wrap; margin:4px 0 8px;">
                <label class="mp-chk"><input type="checkbox" v-model="form.loudnorm" /> 响度拉齐</label>
                <label class="mp-chk"><input type="checkbox" v-model="form.silenceRemove" /> 去静音</label>
                <label class="mp-chk"><input type="checkbox" v-model="form.highpass" /> 人声带通 (80-12k)</label>
                <label class="mp-chk"><input type="checkbox" v-model="form.compressor" /> 动态压缩</label>
                <label class="mp-chk"><input type="checkbox" v-model="form.reverse" /> 倒放</label>
              </div>
            </mp-group>

            <mp-group v-if="!(form.copyStream && copyCheck.ok)" title="高级附加参数">
              <mp-field label="附加 CLI 参数" hint="空格分隔">
                <input v-model="form.extraArgs" class="input" placeholder="如 -compression_level 8" />
              </mp-field>
            </mp-group>

            <mp-cmdbar v-if="files.length" :args="previewArgs" :inputs="selectedFiles.map(it => it.file.name)"></mp-cmdbar>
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

  G.AudioPage = AudioPage;
})();
