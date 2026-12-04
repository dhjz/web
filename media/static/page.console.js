/* CLI 实验室：自定义 FFmpeg 参数沙盒、多文件 MEMFS 虚拟路径、内置模板库、实时日志与产物自动收集。
   依赖 MpCore、MpUI，末尾自注册 window.myComponents.ConsolePage。 */
(function () {
  'use strict';

  const { ref, reactive, computed, watch, onMounted, onActivated, onBeforeUnmount } = Vue;
  const {
    detectMediaKind, sanitizeName, dedupFiles, baseNameOf, extOf, getMime,
    toast, enqueue, runOnce, probeFile, inspectOutputMeta,
    intake, consumeIntake, queueState,
  } = window.MpCore;
  const G = (window.myComponents = window.myComponents || {});

  const TEMPLATES = [
    {
      name: '探测媒体详细信息',
      args: '-hide_banner -i /input/input.bin',
    },
    {
      name: '视频转 H.264 MP4 (CRF 23)',
      args: '-hide_banner -y -i /input/input.bin -c:v libx264 -crf 23 -preset veryfast -pix_fmt yuv420p -c:a aac -b:a 128k /output/out.mp4',
    },
    {
      name: 'ASR 16k 单声道 WAV',
      args: '-hide_banner -y -i /input/input.bin -vn -ar 16000 -ac 1 -c:a pcm_s16le /output/asr_16k.wav',
    },
    {
      name: '响度测量 (ebur128)',
      args: '-hide_banner -i /input/input.bin -af ebur128=framelog=verbose -f null -',
    },
    {
      name: '音频拼接 (2 输入)',
      args: '-hide_banner -y -i /input/input.bin -i /input/f2.bin -filter_complex "[0:a][1:a]concat=n=2:v=0:a=1[out]" -map "[out]" -c:a libmp3lame -b:a 192k /output/joined.mp3',
    },
    {
      name: '音频混音 (2 输入)',
      args: '-hide_banner -y -i /input/input.bin -i /input/f2.bin -filter_complex "[0:a][1:a]amix=inputs=2:duration=longest:normalize=0[out]" -map "[out]" -c:a libmp3lame -b:a 192k /output/mixed.mp3',
    },
    {
      name: '视频抽取 4×2 缩略图雪碧图 (tile)',
      args: '-hide_banner -y -i /input/input.bin -vf "fps=1/2,scale=320:-1,tile=4x2" -frames:v 1 /output/sprite.png',
    },
    {
      name: '图片转 WebP 无损',
      args: '-hide_banner -y -i /input/input.bin -c:v libwebp -lossless 1 /output/out.webp',
    },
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
        else if (ch === '\\' && quote === '"' && i + 1 < str.length) cur += str[++i];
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

  const ConsolePage = {
    name: 'ConsolePage',
    setup() {
      const files = ref([]);
      const rawArgs = ref(TEMPLATES[1].args);
      const logs = ref([]);
      const outputs = ref([]);
      const previewItem = ref(null);
      const lastExit = ref(null);
      let seq = 0;

      const selectedFiles = computed(() => files.value.filter((it) => it.selected !== false));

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

      const checkIntake = () => {
        const incoming = consumeIntake('console');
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
        const tmp = arr[idx];
        arr[idx] = arr[ni];
        arr[ni] = tmp;
      };
      const removeFile = (idx) => {
        const r = files.value.splice(idx, 1)[0];
        if (r) { try { URL.revokeObjectURL(r.url); } catch (e) {} }
      };
      const clearFiles = () => {
        files.value.forEach((it) => { try { URL.revokeObjectURL(it.url); } catch (e) {} });
        files.value = [];
      };

      const parsedArgs = computed(() => splitShellArgs(rawArgs.value));
      const detectedOutputs = computed(() =>
        parsedArgs.value.filter((a) => a.startsWith('/output/') && a.length > 8)
      );

      const applyTemplate = (tpl) => {
        rawArgs.value = tpl.args;
      };

      const run = async () => {
        const list = selectedFiles.value;
        if (!list.length) return toast('请至少勾选一个输入文件', 'warn');
        const args = parsedArgs.value;
        if (!args.length) return toast('请输入 FFmpeg 参数', 'warn');
        logs.value = [];
        lastExit.value = null;

        // 替换占位名 out.<ext> 为首个输入文件名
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

      const useAsInput = (out) => {
        if (!out || !out.file) return;
        addFiles([out.file]);
        toast(`已将「${out.downloadName}」追加到 MEMFS 输入列表`, 'ok');
      };

      const logText = computed(() => logs.value.join('\n'));

      return {
        files, selectedFiles, rawArgs, logs, logText, outputs, previewItem, lastExit,
        TEMPLATES, detectedOutputs, queueState,
        addFiles, moveFile, removeFile, clearFiles, applyTemplate, run, useAsInput,
      };
    },
    template: `
      <div class="studio">
        <aside class="bin">
          <div class="card">
            <div class="card-hd"><span>📂 MEMFS 媒体箱</span></div>
            <mp-dropzone :compact="files.length > 0"
              title="拖入任意媒体文件"
              sub="第 1 个 → /input/input.bin，第 2 个起 → /input/f2.bin …"
              @files="addFiles">
            </mp-dropzone>
            <mp-filelist :items="files" @move="moveFile" @remove="removeFile" @clear="clearFiles"></mp-filelist>
            <div class="mp-presets">
              <button v-for="t in TEMPLATES" :key="t.name" type="button" class="chip" @click="applyTemplate(t)">
                {{ t.name }}
              </button>
            </div>
          </div>
        </aside>

        <section class="stage">
          <div class="card">
            <div class="card-hd">
              <span>⌨️ 命令实时日志</span>
              <span v-if="lastExit !== null" class="tag" :class="lastExit === 0 ? 'ok' : 'warn'">
                exitCode: {{ lastExit }}
              </span>
            </div>
            <pre class="mp-log-pre mp-log-tall">{{ logText || '点击右侧「执行命令」后在此实时显示 FFmpeg 输出…' }}</pre>
          </div>

          <mp-outputs :items="outputs" @preview="previewItem = $event"
            @use-input="useAsInput"
            @remove="outputs.splice($event, 1)"
            @clear="outputs.forEach(o => { try { URL.revokeObjectURL(o.url); } catch(e){} }); outputs = []">
          </mp-outputs>
        </section>

        <aside class="inspector">
          <div class="card">
            <div class="card-hd"><span>⚙️ 参数检查器</span></div>
            <mp-field label="FFmpeg 参数（不含开头的 ffmpeg）" hint="产物请写到 /output/xxx">
              <textarea v-model="rawArgs" rows="7" class="input mp-mono-ta" spellcheck="false"></textarea>
            </mp-field>
            <div v-if="detectedOutputs.length" class="mp-hint-ok">
              将自动收集产物：{{ detectedOutputs.join(', ') }}
            </div>
            <div class="mp-action-bar">
              <button type="button" class="btn btn-primary btn-block" :disabled="!selectedFiles.length || queueState.running" @click="run">
                {{ queueState.running ? '执行中…' : '执行命令' }}
              </button>
            </div>
          </div>
        </aside>

        <mp-modal :item="previewItem" @close="previewItem = null"></mp-modal>
      </div>`,
  };

  G.ConsolePage = ConsolePage;
})();
