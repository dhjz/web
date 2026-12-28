/* 图片工作台（三栏非编布局）：媒体箱 + 中央框选/拼图预览舞台与产物条 + 右侧折叠检查器。
   能力：可视化框选裁剪、全格式解码/转换(含 AVIF/JXL 解码与 libwebp)、色彩调节(eq)、边框(pad)、图片水印(overlay)、hstack/vstack 拼图、多图动图与批量。 */
(function () {
  'use strict';

  const { ref, reactive, computed, watch, onMounted, onActivated, onBeforeUnmount } = Vue;
  const {
    IMAGE_TARGETS, MISSING_FILTERS, detectMediaKind, sanitizeName, dedupFiles, baseNameOf, extOf, getMime,
    toast, enqueue, runBatch, runOnce, inspectOutputMeta, intake, consumeIntake, dispatchFiles, queueState, extractErrorLine,
  } = window.MpCore;
  const G = (window.myComponents = window.myComponents || {});

  const DEFAULTS = {
    mode: 'crop',          // crop | convert
    multiMode: 'collage',  // collage | anim | batch
    batchConcurrency: 1,
    targetExt: 'png',
    quality: 85,
    lossless: false,
    resizeMode: 'exact',   // exact | max
    resizeW: 0,
    resizeH: 0,
    maxW: 0,
    maxH: 0,
    rotate: '0',
    hflip: false,
    vflip: false,
    ratio: 0,
    // 色彩与边框
    brightness: 0,         // -0.5 ~ 0.5
    contrast: 1,           // 0.5 ~ 2.0
    saturation: 1,         // 0 ~ 2.5
    borderPx: 0,
    borderColor: 'white',
    // 水印
    wmPos: 'br',
    wmScale: 18,
    // 拼图
    collageDir: 'h',
    collageAlign: 'scale',
    collageBg: 'white',
    collageGap: 0,
    // 动图
    animExt: 'gif',
    animFps: 2,
    animWidth: 640,
  };

  window.MpStore.define('image', { label: '图片工作台', defaults: DEFAULTS });

  const ImagePage = {
    name: 'ImagePage',
    emits: ['go'],
    setup(props, { emit }) {
      const form = reactive(window.MpStore.init('image', DEFAULTS));
      watch(() => ({ ...form }), () => window.MpStore.set('image', form), { deep: true });

      const files = ref([]);
      const wmFile = ref(null);
      const outputs = ref([]);
      const previewItem = ref(null);
      let seq = 0;

      const crop = reactive({ x: 0, y: 0, w: 200, h: 200 });
      const hasEq = !MISSING_FILTERS.has('eq');
      const selectedFiles = computed(() => files.value.filter((it) => it.selected !== false));
      const firstItem = computed(() => selectedFiles.value[0] || files.value[0] || null);
      const isMulti = computed(() => selectedFiles.value.length > 1);

      const loadImageDim = (item) => {
        const img = new Image();
        img.onload = () => {
          item.natW = img.naturalWidth || 0;
          item.natH = img.naturalHeight || 0;
          if (item === files.value[0] && item.natW > 0) {
            crop.x = Math.round(item.natW * 0.1);
            crop.y = Math.round(item.natH * 0.1);
            crop.w = Math.max(16, Math.round(item.natW * 0.8));
            crop.h = Math.max(16, Math.round(item.natH * 0.8));
          }
        };
        img.src = item.url;
      };

      const addFiles = (list) => {
        const all = Array.from(list || []).filter(Boolean);
        if (!all.length) return;
        const matched = [];
        const others = [];
        for (const f of all) {
          if (detectMediaKind(f) === 'image') matched.push(f);
          else others.push(f);
        }
        if (others.length) {
          const res = dispatchFiles(others);
          if (!matched.length && files.value.length === 0 && res) {
            toast('检测到非图片文件，已自动转入对应工作台', 'info');
            emit('go', res.target);
            return;
          }
          toast(`已将 ${others.length} 个非图片文件自动分流到对应工作台`, 'info');
        }
        const { unique: arr, skipped } = dedupFiles(files.value, matched);
        if (skipped > 0) toast(`已自动跳过 ${skipped} 张重复图片`, 'info');
        if (!arr.length) return;
        for (const f of arr) {
          const item = reactive({
            id: ++seq,
            file: f,
            selected: true,
            url: URL.createObjectURL(f),
            natW: 0,
            natH: 0,
          });
          files.value.push(item);
          loadImageDim(item);
        }
      };

      const checkIntake = () => {
        const incoming = consumeIntake('image');
        if (incoming.length) addFiles(incoming);
      };
      onMounted(checkIntake);
      onActivated(checkIntake);
      watch(() => intake.seq, checkIntake);

      onBeforeUnmount(() => {
        files.value.forEach((it) => { try { URL.revokeObjectURL(it.url); } catch (e) {} });
        outputs.value.forEach((o) => { try { URL.revokeObjectURL(o.url); } catch (e) {} });
      });

      const moveFile = (idx, dir) => {
        const ni = idx + dir;
        if (ni < 0 || ni >= files.value.length) return;
        const arr = files.value;
        const tmp = arr[idx]; arr[idx] = arr[ni]; arr[ni] = tmp;
        if (idx === 0 || ni === 0) {
          const f0 = arr[0];
          if (f0 && f0.natW > 0) { crop.x = 0; crop.y = 0; crop.w = f0.natW; crop.h = f0.natH; }
        }
      };
      const removeFile = (idx) => {
        const r = files.value.splice(idx, 1)[0];
        if (r) { try { URL.revokeObjectURL(r.url); } catch (e) {} }
      };
      const clearFiles = () => {
        files.value.forEach((it) => { try { URL.revokeObjectURL(it.url); } catch (e) {} });
        files.value = [];
        wmFile.value = null;
      };

      const onNaturalSize = ({ width, height }) => {
        if (firstItem.value) { firstItem.value.natW = width; firstItem.value.natH = height; }
        if (width > 0 && height > 0) {
          crop.x = Math.round(width * 0.1); crop.y = Math.round(height * 0.1);
          crop.w = Math.max(16, Math.round(width * 0.8)); crop.h = Math.max(16, Math.round(height * 0.8));
        }
      };

      const isDecodeOnlySrc = computed(() => {
        if (!firstItem.value) return false;
        const ext = extOf(firstItem.value.file.name);
        return ext === 'avif' || ext === 'jxl';
      });

      const encodeParamsForExt = (ext) => {
        const args = [];
        if (ext === 'jpg' || ext === 'jpeg') {
          const q = Math.max(2, Math.min(31, Math.round(31 - (form.quality / 100) * 29)));
          args.push('-q:v', String(q));
        } else if (ext === 'webp') {
          args.push('-c:v', 'libwebp');
          if (form.lossless) args.push('-lossless', '1');
          else args.push('-quality', String(form.quality));
        } else if (ext === 'png' && form.lossless) {
          args.push('-pred', 'mixed', '-compression_level', '9');
        } else if (ext === 'apng') {
          args.push('-plays', '0');
        }
        return args;
      };

      const overlayCoords = (pos) => {
        if (pos === 'tl') return '16:16';
        if (pos === 'tr') return 'main_w-overlay_w-16:16';
        if (pos === 'bl') return '16:main_h-overlay_h-16';
        if (pos === 'center') return '(main_w-overlay_w)/2:(main_h-overlay_h)/2';
        return 'main_w-overlay_w-16:main_h-overlay_h-16';
      };

      const buildSingleArgs = (item, outPath, ext, applyCrop) => {
        const args = ['-hide_banner', '-y', '-threads', '1', '-i', '/input/input.bin'];
        if (wmFile.value) args.push('-threads', '1', '-i', '/input/f2.bin');

        const vfs = [];
        if (applyCrop && crop.w > 0 && crop.h > 0) {
          vfs.push(`crop=${crop.w}:${crop.h}:${crop.x}:${crop.y}`);
        }
        if (form.rotate === '90') vfs.push('transpose=1');
        else if (form.rotate === '180') vfs.push('transpose=2,transpose=2');
        else if (form.rotate === '270') vfs.push('transpose=2');
        if (form.hflip) vfs.push('hflip');
        if (form.vflip) vfs.push('vflip');
        if (form.resizeMode === 'max' && (form.maxW > 0 || form.maxH > 0)) {
          if (form.maxW > 0 && form.maxH > 0) {
            vfs.push(`scale='min(iw,${form.maxW})':'min(ih,${form.maxH})':force_original_aspect_ratio=decrease:flags=lanczos`);
          } else if (form.maxW > 0) {
            vfs.push(`scale='min(iw,${form.maxW})':-1:flags=lanczos`);
          } else {
            vfs.push(`scale=-1:'min(ih,${form.maxH})':flags=lanczos`);
          }
        } else if (form.resizeMode !== 'max' && (form.resizeW > 0 || form.resizeH > 0)) {
          vfs.push(`scale=${form.resizeW > 0 ? form.resizeW : -1}:${form.resizeH > 0 ? form.resizeH : -1}:flags=lanczos`);
        }
        if (hasEq && (Math.abs(form.brightness) > 0.001 || Math.abs(form.contrast - 1) > 0.01 || Math.abs(form.saturation - 1) > 0.01)) {
          vfs.push(`eq=brightness=${form.brightness}:contrast=${form.contrast}:saturation=${form.saturation}`);
        }
        if (form.borderPx > 0) {
          const b = Math.round(form.borderPx);
          vfs.push(`pad=iw+${b * 2}:ih+${b * 2}:${b}:${b}:${form.borderColor}`);
        }
        if (ext === 'ico') {
          vfs.push(`scale='min(iw,256)':'min(ih,256)':force_original_aspect_ratio=decrease:flags=lanczos`);
        }

        if (wmFile.value) {
          const baseW = (item && item.natW) ? item.natW : 800;
          const wmW = Math.max(24, Math.round(baseW * (form.wmScale / 100)));
          const baseChain = vfs.length ? `[0:v]${vfs.join(',')}[base]` : `[0:v]null[base]`;
          args.push('-filter_complex', `${baseChain};[1:v]scale=${wmW}:-1[wm];[base][wm]overlay=${overlayCoords(form.wmPos)}[out]`, '-map', '[out]');
        } else if (vfs.length) {
          args.push('-vf', vfs.join(','));
        }

        args.push('-threads', '1', '-filter_threads', '1', ...encodeParamsForExt(ext), outPath);
        return args;
      };

      const collagePreviewSize = computed(() => {
        if (!isMulti.value || form.multiMode !== 'collage') return null;
        const dims = selectedFiles.value.map((it) => ({ w: it.natW || 0, h: it.natH || 0 }));
        if (dims.some((d) => !d.w || !d.h)) return null;
        const gap = Math.max(0, Number(form.collageGap) || 0);
        const n = dims.length;
        if (form.collageDir === 'h') {
          const targetH = Math.max(...dims.map((d) => d.h));
          const totalW = dims.reduce((acc, d) => acc + (form.collageAlign === 'scale' ? Math.round((d.w * targetH) / d.h) : d.w), 0) + gap * (n - 1);
          return { w: totalW, h: targetH };
        }
        const targetW = Math.max(...dims.map((d) => d.w));
        const totalH = dims.reduce((acc, d) => acc + (form.collageAlign === 'scale' ? Math.round((d.h * targetW) / d.w) : d.h), 0) + gap * (n - 1);
        return { w: targetW, h: totalH };
      });

      const buildCollageArgs = (outPath) => {
        const args = ['-hide_banner', '-y'];
        const list = selectedFiles.value;
        list.forEach((_, idx) => args.push('-threads', '1', '-i', idx === 0 ? '/input/input.bin' : `/input/f${idx + 1}.bin`));
        const n = list.length;
        const gap = Math.max(0, Number(form.collageGap) || 0);
        const bgColor = form.collageBg === 'transparent' ? '0x00000000' : (form.collageBg === 'black' ? 'black' : 'white');
        const chains = [], labels = [];
        const dims = list.map((it) => ({ w: it.natW || 0, h: it.natH || 0 }));
        const maxH = Math.max(...dims.map((d) => d.h), 1);
        const maxW = Math.max(...dims.map((d) => d.w), 1);

        for (let i = 0; i < n; i++) {
          const ops = ['format=rgba'];
          if (form.collageAlign === 'scale') ops.push(form.collageDir === 'h' ? `scale=-1:${maxH}:flags=lanczos` : `scale=${maxW}:-1:flags=lanczos`);
          else if (form.collageAlign === 'stretch') ops.push(`scale=${maxW}:${maxH}:flags=lanczos`);
          if (gap > 0) {
            const half = Math.ceil(gap / 2);
            ops.push(form.collageDir === 'h' ? `pad=iw+${gap}:ih:${half}:0:${bgColor}` : `pad=iw:ih+${gap}:0:${half}:${bgColor}`);
          }
          chains.push(`[${i}:v]${ops.join(',')}[v${i}]`);
          labels.push(`[v${i}]`);
        }

        const stackOp = form.collageDir === 'h' ? `hstack=inputs=${n}` : `vstack=inputs=${n}`;
        if (gap > 0) {
          const half = Math.ceil(gap / 2);
          const cropOp = form.collageDir === 'h' ? `crop=iw-${gap}:ih:${half}:0` : `crop=iw:ih-${gap}:0:${half}`;
          chains.push(`${labels.join('')}${stackOp}[st];[st]${cropOp}[out]`);
        } else {
          chains.push(`${labels.join('')}${stackOp}[out]`);
        }
        args.push('-filter_complex', chains.join(';'), '-map', '[out]', '-threads', '1', '-filter_threads', '1', ...encodeParamsForExt(extOf(outPath)), outPath);
        return args;
      };

      const buildAnimArgs = (outPath) => {
        const args = ['-hide_banner', '-y', '-framerate', String(form.animFps)];
        const list = selectedFiles.value;
        list.forEach((_, idx) => args.push('-i', idx === 0 ? '/input/input.bin' : `/input/f${idx + 1}.bin`));
        const n = list.length;
        const w = Math.max(64, Number(form.animWidth) || 640);
        const chains = [], labels = [];
        for (let i = 0; i < n; i++) {
          chains.push(`[${i}:v]scale=${w}:${w}:force_original_aspect_ratio=decrease,pad=${w}:${w}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1[v${i}]`);
          labels.push(`[v${i}]`);
        }
        chains.push(`${labels.join('')}concat=n=${n}:v=1:a=0,fps=${form.animFps}[out]`);
        args.push('-filter_complex', chains.join(';'), '-map', '[out]');
        if (form.animExt === 'webp') args.push('-c:v', 'libwebp', '-loop', '0', '-quality', String(form.quality));
        else if (form.animExt === 'apng') args.push('-plays', '0');
        args.push(outPath);
        return args;
      };

      const resolveBatchExt = (item) => {
        if (form.targetExt !== 'source') return form.targetExt;
        const srcExt = item ? extOf(item.file.name) : 'png';
        const normExt = srcExt === 'jpeg' ? 'jpg' : srcExt;
        if (normExt === 'avif' || normExt === 'jxl') return 'png';
        return IMAGE_TARGETS.some((t) => t.ext === normExt) ? normExt : 'png';
      };

      const activeExt = computed(() => {
        if (isMulti.value) {
          if (form.multiMode === 'collage') {
            const baseExt = form.targetExt === 'source' ? 'png' : form.targetExt;
            return (form.collageBg === 'transparent' && baseExt === 'jpg') ? 'png' : baseExt;
          }
          if (form.multiMode === 'anim') return form.animExt;
          return resolveBatchExt(firstItem.value);
        }
        return form.targetExt === 'source' ? resolveBatchExt(firstItem.value) : form.targetExt;
      });

      const previewArgs = computed(() => {
        const base = firstItem.value ? sanitizeName(baseNameOf(firstItem.value.file.name)) : 'output';
        const ext = activeExt.value;
        if (isMulti.value) {
          if (form.multiMode === 'collage') return buildCollageArgs(`/output/${base}-collage.${ext}`);
          if (form.multiMode === 'anim') return buildAnimArgs(`/output/${base}-anim.${ext}`);
          return buildSingleArgs(firstItem.value, `/output/${base}.${ext}`, ext, false);
        }
        return buildSingleArgs(firstItem.value, `/output/${base}.${ext}`, ext, form.mode === 'crop');
      });

      const pushOutput = async (rawOut, downloadName, elapsedMs) => {
        const ext = extOf(downloadName);
        const mime = getMime(ext);
        const blob = rawOut.file || new Blob([rawOut.data], { type: mime });
        const file = new File([blob], downloadName, { type: mime });
        const url = URL.createObjectURL(file);
        const meta = await inspectOutputMeta(url, 'image');
        outputs.value.unshift({
          id: ++seq, url, file, selected: true, downloadName, kind: 'image', size: rawOut.size,
          duration: 0, width: meta.width || 0, height: meta.height || 0,
          unplayable: !meta.playable, elapsedMs, createdAt: new Date().toLocaleTimeString(),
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
        if (!list.length) return toast('请至少勾选一个图片文件', 'warn');
        const ext = activeExt.value;

        if (isMulti.value && (form.multiMode === 'collage' || form.multiMode === 'anim')) {
          const base = baseNameOf(list[0].file.name);
          const suffix = form.multiMode === 'collage' ? '-collage' : '-anim';
          const safeOut = `/output/${sanitizeName(base)}${suffix}.${ext}`;
          const args = form.multiMode === 'collage' ? buildCollageArgs(safeOut) : buildAnimArgs(safeOut);
          try {
            const res = await enqueue(`${form.multiMode === 'collage' ? '拼图' : '合成动图'} (${list.length} 张)`, () =>
              runOnce({ files: list.map((it) => it.file), args, outputs: [safeOut], stallMs: 120000 })
            );
            if (res.exitCode !== 0 || !res.outputs.length) {
              const reason = extractErrorLine(res.logs);
              return toast('生成失败' + (reason ? `：${reason}` : '，请查看日志'), 'warn', 5000);
            }
            await pushOutput(res.outputs[0], `${base}${suffix}.${ext}`, res.elapsedMs);
            toast('生成完成', 'ok');
          } catch (e) { toast(e.message || '处理出错', 'warn'); }
          return;
        }

        const targets = isMulti.value ? list : [list[0]];
        const concurrency = isMulti.value ? (Number(form.batchConcurrency) || 1) : 1;
        let okCount = 0;
        let failCount = 0;

        const processOne = async (it, i) => {
          const itemExt = isMulti.value ? resolveBatchExt(it) : ext;
          const base = baseNameOf(it.file.name);
          const safeOut = `/output/${sanitizeName(base)}.${itemExt}`;
          const args = buildSingleArgs(it, safeOut, itemExt, !isMulti.value && form.mode === 'crop');
          const inFiles = wmFile.value ? [it.file, wmFile.value] : [it.file];
          try {
            const res = await runOnce({ files: inFiles, args, outputs: [safeOut] });
            if (res.exitCode !== 0 || !res.outputs.length) {
              failCount += 1;
              const reason = extractErrorLine(res.logs) || `exitCode=${res.exitCode}`;
              toast(`${it.file.name} 失败：${reason}`, 'warn', 5000);
              return;
            }
            await pushOutput(res.outputs[0], `${base}.${itemExt}`, res.elapsedMs);
            okCount += 1;
          } catch (e) {
            failCount += 1;
            toast(`${it.file.name}: ${e.message}`, 'warn', 5000);
          }
        };

        if (targets.length > 1) {
          await runBatch(targets, processOne, {
            concurrency,
            label: '图片批处理',
            itemLabel: (it, idx, total) => `处理图片 ${idx + 1}/${total}: ${it.file.name}`,
          });
        } else {
          await enqueue(`处理图片 1/1: ${targets[0].file.name}`, () => processOne(targets[0], 0));
        }
        if (okCount > 0 && failCount === 0) toast(targets.length > 1 ? `图片处理完成（${okCount}/${targets.length}）` : '图片处理完成', 'ok');
        else if (okCount > 0 && failCount > 0) toast(`处理完成：成功 ${okCount} 个，失败 ${failCount} 个`, 'warn', 4500);
      };

      const resetParams = () => {
        Object.assign(form, window.MpStore.reset('image'));
        wmFile.value = null;
        toast('已恢复图片工作台默认参数', 'info');
      };

      return {
        form, files, selectedFiles, wmFile, outputs, previewItem, firstItem, isMulti, crop,
        IMAGE_TARGETS, hasEq, isDecodeOnlySrc, collagePreviewSize, activeExt, previewArgs, queueState,
        addFiles, moveFile, removeFile, clearFiles, onNaturalSize,
        run, useAsInput, resetParams,
      };
    },
    template: `
      <div class="studio">
        <aside class="bin">
          <div class="card">
            <div class="card-hd"><span>📂 媒体箱</span></div>
            <mp-dropzone accept="image/*,.png,.jpg,.jpeg,.webp,.gif,.apng,.avif,.jxl,.bmp,.tiff,.tga,.qoi,.ico" :compact="files.length > 0"
              title="拖入或选择图片" sub="PNG / JPG / WebP / GIF / APNG / AVIF / JXL"
              @files="addFiles">
            </mp-dropzone>
            <mp-filelist :items="files" @move="moveFile" @remove="removeFile" @clear="clearFiles"></mp-filelist>
            <div v-if="isDecodeOnlySrc && !isMulti" class="mp-hint-warn">
              AVIF / JPEG XL 仅支持解码，输出请选择 PNG / WebP / JPG。
            </div>
          </div>
        </aside>

        <section class="stage">
          <div v-if="firstItem && !isMulti && form.mode === 'crop'" class="card">
            <div class="card-hd">
              <span>🖼️ 框选裁剪：{{ firstItem.file.name }}</span>
              <span v-if="firstItem.natW" class="tag">{{ firstItem.natW }}×{{ firstItem.natH }}</span>
            </div>
            <mp-cropper :src="firstItem.url" :crop="crop" :ratio="form.ratio"
              @update:crop="Object.assign(crop, $event)"
              @natural-size="onNaturalSize">
            </mp-cropper>
          </div>

          <div v-if="firstItem && (isMulti || form.mode !== 'crop')" class="card">
            <div class="card-hd"><span>🖼️ 图片预览（{{ files.length }} 张）</span></div>
            <div class="mp-img-grid">
              <div v-for="(it, idx) in files" :key="it.id" class="mp-img-thumb">
                <img :src="it.url" />
                <div class="mp-img-cap">#{{ idx + 1 }} {{ it.natW ? it.natW + '×' + it.natH : '' }}</div>
              </div>
            </div>
          </div>

          <div v-if="!firstItem" class="card mp-empty-stage">
            <div class="mp-empty-icon">🖼️</div>
            <div class="mp-empty-title">从左侧媒体箱选择或拖入图片</div>
            <div class="mp-empty-sub">支持拖拽框选裁剪、AVIF/JXL/WebP 解码转换、色彩微调、边框水印与多图拼图。</div>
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
              <mp-field label="多图模式">
                <mp-seg v-model="form.multiMode" :options="[
                  { value: 'collage', label: '拼图' },
                  { value: 'anim', label: '合成动图' },
                  { value: 'batch', label: '批量转换' },
                ]"></mp-seg>
              </mp-field>
              <mp-field v-if="form.multiMode === 'batch'" label="同时处理数">
                <mp-seg v-model="form.batchConcurrency" :options="[
                  { value: 1, label: '1 (逐个)' },
                  { value: 2, label: '2' },
                  { value: 3, label: '3' },
                  { value: 4, label: '4' },
                  { value: 6, label: '6' },
                ]"></mp-seg>
              </mp-field>
            </div>

            <div v-if="!isMulti">
              <mp-field label="处理模式">
                <mp-seg v-model="form.mode" :options="[
                  { value: 'crop', label: '区域框选裁剪' },
                  { value: 'convert', label: '转换 / 缩放 / 旋转' },
                ]"></mp-seg>
              </mp-field>
            </div>

            <mp-group v-if="!isMulti && form.mode === 'crop'" title="框选坐标与比例" :default-open="true">
              <mp-field label="宽高比锁定">
                <mp-seg v-model="form.ratio" :options="[
                  { value: 0, label: '自由' },
                  { value: 1, label: '1:1' },
                  { value: 16/9, label: '16:9' },
                  { value: 4/3, label: '4:3' },
                  { value: 3/2, label: '3:2' },
                ]"></mp-seg>
              </mp-field>
              <div class="mp-row-4">
                <mp-field label="X"><input v-model.number="crop.x" type="number" min="0" class="input" /></mp-field>
                <mp-field label="Y"><input v-model.number="crop.y" type="number" min="0" class="input" /></mp-field>
                <mp-field label="W"><input v-model.number="crop.w" type="number" min="16" class="input" /></mp-field>
                <mp-field label="H"><input v-model.number="crop.h" type="number" min="16" class="input" /></mp-field>
              </div>
            </mp-group>

            <mp-group v-if="!isMulti || form.multiMode === 'batch'" title="尺寸缩放与旋转" :default-open="!isMulti && form.mode === 'convert' || (isMulti && form.multiMode === 'batch')">
              <mp-field label="缩放方式">
                <mp-seg v-model="form.resizeMode" :options="[
                  { value: 'exact', label: '指定宽高' },
                  { value: 'max', label: '限制最大宽高 (不放大)' },
                ]"></mp-seg>
              </mp-field>
              <div v-if="form.resizeMode !== 'max'" class="mp-row-2">
                <mp-field label="宽度 (0=自适应)"><input v-model.number="form.resizeW" type="number" min="0" class="input" /></mp-field>
                <mp-field label="高度 (0=自适应)"><input v-model.number="form.resizeH" type="number" min="0" class="input" /></mp-field>
              </div>
              <div v-if="form.resizeMode === 'max'" class="mp-row-2">
                <mp-field label="最大宽度 (0=不限)"><input v-model.number="form.maxW" type="number" min="0" class="input" /></mp-field>
                <mp-field label="最大高度 (0=不限)"><input v-model.number="form.maxH" type="number" min="0" class="input" /></mp-field>
              </div>
              <mp-field label="旋转与翻转">
                <div class="mp-row-gap">
                  <select v-model="form.rotate" class="input">
                    <option value="0">不旋转</option>
                    <option value="90">顺时针 90°</option>
                    <option value="180">180°</option>
                    <option value="270">逆时针 90°</option>
                  </select>
                  <label class="mp-chk"><input type="checkbox" v-model="form.hflip" /> 水平</label>
                  <label class="mp-chk"><input type="checkbox" v-model="form.vflip" /> 垂直</label>
                </div>
              </mp-field>
            </mp-group>

            <mp-group v-if="isMulti && form.multiMode === 'collage'" title="拼图布局 (hstack / vstack)" :default-open="true">
              <mp-field label="拼接方向">
                <mp-seg v-model="form.collageDir" :options="[
                  { value: 'h', label: '横向拼接 ↔' },
                  { value: 'v', label: '纵向拼接 ↕' },
                ]"></mp-seg>
              </mp-field>
              <div class="mp-row-2">
                <mp-field label="尺寸对齐">
                  <select v-model="form.collageAlign" class="input">
                    <option value="scale">等比缩放对齐</option>
                    <option value="stretch">拉伸铺满</option>
                    <option value="none">不对齐</option>
                  </select>
                </mp-field>
                <mp-field label="间距底色">
                  <select v-model="form.collageBg" class="input">
                    <option value="white">白底</option>
                    <option value="black">黑底</option>
                    <option value="transparent">透明</option>
                  </select>
                </mp-field>
              </div>
              <mp-field label="图片间距 (px)"><input v-model.number="form.collageGap" type="number" min="0" max="200" step="2" class="input" /></mp-field>
              <div v-if="collagePreviewSize" class="mp-hint-ok">预计尺寸：{{ collagePreviewSize.w }} × {{ collagePreviewSize.h }} px</div>
            </mp-group>

            <mp-group v-if="isMulti && form.multiMode === 'anim'" title="合成动图设置" :default-open="true">
              <mp-field label="动图格式">
                <mp-seg v-model="form.animExt" :options="[
                  { value: 'gif', label: 'GIF' },
                  { value: 'webp', label: 'WebP' },
                  { value: 'apng', label: 'APNG' },
                ]"></mp-seg>
              </mp-field>
              <div class="mp-row-2">
                <mp-field label="帧率 (FPS)"><input v-model.number="form.animFps" type="number" min="1" max="30" class="input" /></mp-field>
                <mp-field label="画布宽度"><input v-model.number="form.animWidth" type="number" min="64" max="1920" step="32" class="input" /></mp-field>
              </div>
            </mp-group>

            <mp-group v-if="!isMulti || form.multiMode === 'batch'" title="色彩微调、边框与水印" :badge="wmFile ? '含水印' : ''">
              <div class="mp-row-3">
                <mp-field label="亮度" :hint="hasEq ? '' : '未编入'"><input v-model.number="form.brightness" type="number" min="-0.5" max="0.5" step="0.05" class="input" :disabled="!hasEq" /></mp-field>
                <mp-field label="对比度" :hint="hasEq ? '' : '未编入'"><input v-model.number="form.contrast" type="number" min="0.5" max="2" step="0.1" class="input" :disabled="!hasEq" /></mp-field>
                <mp-field label="饱和度" :hint="hasEq ? '' : '未编入'"><input v-model.number="form.saturation" type="number" min="0" max="2.5" step="0.1" class="input" :disabled="!hasEq" /></mp-field>
              </div>
              <div v-if="!hasEq && (Math.abs(form.brightness) > 0.001 || Math.abs(form.contrast - 1) > 0.01 || Math.abs(form.saturation - 1) > 0.01)" class="mp-hint-warn">
                当前 wasm 未编入 eq 滤镜，亮度/对比度/饱和度已自动跳过
              </div>
              <div class="mp-row-2">
                <mp-field label="边框像素 (px)"><input v-model.number="form.borderPx" type="number" min="0" max="200" step="4" class="input" /></mp-field>
                <mp-field label="边框颜色">
                  <select v-model="form.borderColor" class="input">
                    <option value="white">白色</option>
                    <option value="black">黑色</option>
                    <option value="gray">灰色</option>
                  </select>
                </mp-field>
              </div>
              <mp-field label="叠加水印图片 (支持批量)">
                <div class="mp-row-gap">
                  <input type="file" accept="image/*" class="input" @change="wmFile = $event.target.files[0] || null" />
                  <button v-if="wmFile" type="button" class="btn btn-sm" @click="wmFile = null">清除</button>
                </div>
              </mp-field>
              <div v-if="wmFile" class="mp-row-2">
                <mp-field label="水印位置">
                  <select v-model="form.wmPos" class="input">
                    <option value="br">右下</option>
                    <option value="bl">左下</option>
                    <option value="tr">右上</option>
                    <option value="tl">左上</option>
                    <option value="center">居中</option>
                  </select>
                </mp-field>
                <mp-field label="水印宽度(%)"><input v-model.number="form.wmScale" type="number" min="5" max="80" class="input" /></mp-field>
              </div>
            </mp-group>

            <mp-group v-if="!isMulti || form.multiMode !== 'anim'" title="输出格式与压缩" :default-open="true">
              <div class="mp-row-2">
                <mp-field label="格式">
                  <select v-model="form.targetExt" class="input">
                    <option v-if="!isMulti || form.multiMode === 'batch'" value="source">保持原格式</option>
                    <option v-for="t in IMAGE_TARGETS" :key="t.ext" :value="t.ext">{{ t.label }}</option>
                  </select>
                </mp-field>
                <mp-field v-if="activeExt === 'jpg' || (activeExt === 'webp' && !form.lossless)" label="画质 (10-100)">
                  <input v-model.number="form.quality" type="number" min="10" max="100" class="input" />
                </mp-field>
              </div>
              <label v-if="activeExt === 'png' || activeExt === 'webp'" class="mp-chk" style="margin-bottom:6px;">
                <input type="checkbox" v-model="form.lossless" /> 无损极致压缩（PNG / WebP）
              </label>
              <div v-if="activeExt === 'ico'" class="mp-hint-ok" style="margin-bottom:6px;">
                ICO 图标规范限制最大 256×256，超出时将自动等比缩小
              </div>
            </mp-group>

            <mp-cmdbar v-if="files.length" :args="previewArgs" :inputs="(isMulti || !wmFile) ? selectedFiles.map(it => it.file.name) : [firstItem.file.name, wmFile.name]"></mp-cmdbar>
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

  G.ImagePage = ImagePage;
})();
