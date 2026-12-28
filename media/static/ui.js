/* 通用 UI 组件库：全部采用两段式命名（MpXxx -> <mp-xxx>），自注册到 window.myComponents。
   注意：vue3.prod.js 不含 <teleport>，弹窗直接渲染在组件树内，靠 fixed 定位盖住视口。 */
(function () {
  'use strict';

  const { ref, computed, watch, onMounted, onBeforeUnmount, nextTick } = Vue;
  const {
    formatBytes, formatTime, formatTimeShort, createZipBlob,
    toasts, toast, logHistory, clearLogs, filterCleanLogs,
  } = window.MpCore;
  const {
    fsState, setSidebarOpen, setAutoSave, pickDirectory, restorePermission,
    disconnect, refreshTree, collectCheckedNodes, clearCheckedNodes, saveToOutputDir,
  } = window.MpFs;
  const G = (window.myComponents = window.myComponents || {});

  // ===== 1. MpToasts =====
  G.MpToasts = {
    name: 'MpToasts',
    setup() {
      return { toasts };
    },
    template: `
      <div class="mp-toasts" aria-live="polite">
        <div v-for="t in toasts" :key="t.id" class="mp-toast" :class="'is-' + t.type">
          {{ t.text }}
        </div>
      </div>`,
  };

  // ===== 2. MpSeg（分段单选） =====
  G.MpSeg = {
    name: 'MpSeg',
    props: {
      modelValue: { type: [String, Number], default: '' },
      options: { type: Array, default: () => [] },
    },
    emits: ['update:modelValue'],
    template: `
      <div class="mp-seg">
        <button v-for="opt in options" :key="opt.value" type="button"
          class="mp-seg-btn" :class="{ on: modelValue === opt.value }"
          :disabled="!!opt.disabled" :title="opt.title || ''"
          @click="!opt.disabled && $emit('update:modelValue', opt.value)">
          {{ opt.label }}
        </button>
      </div>`,
  };

  // ===== 3. MpField（表单字段容器） =====
  G.MpField = {
    name: 'MpField',
    props: {
      label: { type: String, default: '' },
      hint: { type: String, default: '' },
    },
    template: `
      <div class="mp-field">
        <div v-if="label || hint" class="mp-field-hd">
          <span class="mp-field-label">{{ label }}</span>
          <span v-if="hint" class="mp-field-hint">{{ hint }}</span>
        </div>
        <div class="mp-field-bd"><slot></slot></div>
      </div>`,
  };

  // ===== 3.5. MpGroup（可折叠参数分组，用于右侧检查器） =====
  G.MpGroup = {
    name: 'MpGroup',
    props: {
      title: { type: String, default: '' },
      badge: { type: String, default: '' },
      defaultOpen: { type: Boolean, default: false },
    },
    setup(props) {
      const open = ref(props.defaultOpen);
      return { open };
    },
    template: `
      <div class="mp-group" :class="{ open: open }">
        <button type="button" class="mp-group-hd" @click="open = !open">
          <span class="mp-group-title">
            <span class="mp-group-arrow">{{ open ? '▾' : '▸' }}</span>
            {{ title }}
          </span>
          <span v-if="badge" class="tag">{{ badge }}</span>
        </button>
        <div v-show="open" class="mp-group-bd">
          <slot></slot>
        </div>
      </div>`,
  };

  // ===== 4. MpDropzone（统一拖拽/点击选文件区） =====
  G.MpDropzone = {
    name: 'MpDropzone',
    props: {
      accept: { type: String, default: '*/*' },
      multiple: { type: Boolean, default: true },
      compact: { type: Boolean, default: false },
      title: { type: String, default: '拖拽音视频或图片到这里，或点击选择文件' },
      sub: { type: String, default: '支持多选与追加；纯浏览器本地 wasm 处理，文件不上传服务器' },
    },
    emits: ['files'],
    setup(props, { emit }) {
      const dragging = ref(false);
      const inputEl = ref(null);

      const pick = () => { if (inputEl.value) inputEl.value.click(); };
      const onChange = (e) => {
        const list = e.target && e.target.files;
        if (list && list.length) emit('files', Array.from(list));
        if (e.target) e.target.value = '';
      };
      const onDrop = (e) => {
        dragging.value = false;
        const list = e.dataTransfer && e.dataTransfer.files;
        if (list && list.length) emit('files', Array.from(list));
      };

      return { dragging, inputEl, pick, onChange, onDrop };
    },
    template: `
      <div class="mp-drop" :class="{ dragging: dragging, compact: compact }"
        @click="pick"
        @dragover.prevent="dragging = true"
        @dragleave.prevent="dragging = false"
        @drop.prevent="onDrop">
        <input ref="inputEl" type="file" :accept="accept" :multiple="multiple" class="sr-only" @change="onChange" />
        <div class="mp-drop-icon">📂</div>
        <div class="mp-drop-title">{{ title }}</div>
        <div v-if="sub" class="mp-drop-sub">{{ sub }}</div>
      </div>`,
  };

  // ===== 5. MpFilelist（多文件队列列表，支持勾选启用） =====
  G.MpFilelist = {
    name: 'MpFilelist',
    props: {
      items: { type: Array, default: () => [] },
    },
    emits: ['move', 'remove', 'clear'],
    setup(props) {
      const selectedCount = computed(() => (props.items || []).filter((it) => it.selected !== false).length);
      const allSelected = computed({
        get: () => props.items.length > 0 && selectedCount.value === props.items.length,
        set: (v) => { (props.items || []).forEach((it) => { it.selected = !!v; }); },
      });
      const formatHz = (hz) => {
        if (!hz) return '';
        if (hz >= 1000) return (hz % 1000 === 0 ? (hz / 1000) : (hz / 1000).toFixed(1)) + 'kHz';
        return hz + 'Hz';
      };
      return { formatBytes, formatTime, formatHz, selectedCount, allSelected };
    },
    template: `
      <div v-if="items.length" class="mp-filelist">
        <div class="mp-filelist-hd">
          <label class="mp-chk">
            <input type="checkbox" v-model="allSelected" />
            <span>已选 {{ selectedCount }}/{{ items.length }}</span>
          </label>
          <button type="button" class="btn-link warn" @click="$emit('clear')">清空</button>
        </div>
        <div v-for="(it, idx) in items" :key="it.id" class="mp-file-row" :class="{ muted: it.selected === false, 'has-sort': items.length > 1 }">
          <div class="mp-file-tl">
            <input type="checkbox" :checked="it.selected !== false" @change="it.selected = $event.target.checked" title="勾选参与处理" />
            <div class="mp-file-idx">{{ idx + 1 }}</div>
          </div>
          <div class="mp-file-ops">
            <button v-if="items.length > 1" type="button" class="icon-mini" :disabled="idx === 0" title="上移" @click="$emit('move', idx, -1)">↑</button>
            <button v-if="items.length > 1" type="button" class="icon-mini" :disabled="idx === items.length - 1" title="下移" @click="$emit('move', idx, 1)">↓</button>
            <button type="button" class="icon-mini warn" title="移除" @click="$emit('remove', idx)">×</button>
          </div>
          <div class="mp-file-main">
            <div class="mp-file-name" :title="it.file.name">{{ it.file.name }}</div>
            <div class="mp-file-meta">
              <code class="mp-vpath" :title="idx === 0 ? '/input/input.bin' : '/input/f' + (idx + 1) + '.bin'">{{ idx === 0 ? 'input.bin' : 'f' + (idx + 1) + '.bin' }}</code>
              <span>{{ formatBytes(it.file.size) }}</span>
              <span v-if="it.probing">探测中…</span>
              <span v-if="it.probe && it.probe.durationSec">{{ formatTime(it.probe.durationSec) }}</span>
              <span v-if="it.probe && it.probe.video">{{ it.probe.video.width }}×{{ it.probe.video.height }}{{ it.probe.video.fps ? ' · ' + it.probe.video.fps + 'fps' : '' }} · {{ it.probe.video.codec }}</span>
              <span v-if="it.probe && it.probe.audio">{{ it.probe.audio.codec }}{{ it.probe.audio.sampleRate ? ' · ' + formatHz(it.probe.audio.sampleRate) : '' }}</span>
            </div>
          </div>
        </div>
      </div>`,
  };

  // ===== 6. MpCmdbar（实时命令预览 + 复制） =====
  G.MpCmdbar = {
    name: 'MpCmdbar',
    props: {
      args: { type: Array, default: () => [] },
      inputs: { type: Array, default: () => [] }, // 仅用于预览/复制时将虚拟路径映射为真实文件名，不影响实际执行
    },
    setup(props) {
      const stampNow = () => {
        const d = new Date();
        const p = (n) => (n < 10 ? '0' + n : '' + n);
        return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
      };
      const displayArg = (raw, stamp) => {
        const s = String(raw);
        if (s === '/input/input.bin' && props.inputs && props.inputs[0]) {
          return { text: String(props.inputs[0]), quote: true };
        }
        const mIn = /^\/input\/f(\d+)\.bin$/.exec(s);
        if (mIn) {
          const idx = parseInt(mIn[1], 10) - 1;
          if (props.inputs && props.inputs[idx]) return { text: String(props.inputs[idx]), quote: true };
        }
        if (s.startsWith('/output/')) {
          const fname = s.slice('/output/'.length);
          const dot = fname.lastIndexOf('.');
          const outName = dot > 0 ? `${fname.slice(0, dot)}_${stamp}${fname.slice(dot)}` : `${fname}_${stamp}`;
          return { text: outName, quote: true };
        }
        return { text: s, quote: false };
      };
      const cmdText = computed(() => {
        const stamp = stampNow();
        const parts = (props.args || []).map((a) => {
          const { text: s, quote } = displayArg(a, stamp);
          return (quote || /[\s"'[\];|&<>()^%!]/.test(s)) ? `"${s.replace(/"/g, '\\"')}"` : s;
        });
        return 'ffmpeg ' + parts.join(' ');
      });
      const quoteIfNeeded = (s) => {
        const str = String(s);
        return /[\s"'[\];|&<>()^%!]/.test(str) ? `"${str.replace(/"/g, '\\"')}"` : str;
      };
      const sendToCli = () => {
        const wasmArgs = (props.args || []).map(quoteIfNeeded).join(' ');
        const localCmd = cmdText.value.replace(/^ffmpeg\s+/i, '');
        if (window.MpCore && window.MpCore.sendToConsole) {
          window.MpCore.sendToConsole({ wasmArgs, localCmd, label: '工作台命令' });
        }
        location.hash = '#/console';
      };
      const copy = async () => {
        try {
          await navigator.clipboard.writeText(cmdText.value);
          toast('命令已复制到剪贴板', 'ok');
        } catch (e) {
          toast('复制失败，请手动选中复制', 'warn');
        }
      };
      return { cmdText, copy, sendToCli };
    },
    template: `
      <div class="mp-cmdbar">
        <div class="mp-cmdbar-hd">
          <span>将要执行的命令</span>
          <span class="mp-cmdbar-acts">
            <button type="button" class="btn-link" @click="sendToCli">转到 CLI</button>
            <button type="button" class="btn-link" @click="copy">复制命令</button>
          </span>
        </div>
        <pre class="mp-cmdbar-code">{{ cmdText }}</pre>
      </div>`,
  };

  // ===== 7. MpOutputs（紧凑产物列表：多选全选 + 打包 ZIP + 播放/预览 + 下载 + 作为输入） =====
  G.MpOutputs = {
    name: 'MpOutputs',
    props: {
      items: { type: Array, default: () => [] },
    },
    emits: ['preview', 'clear', 'remove', 'use-input'],
    setup(props) {
      const zipping = ref(false);
      const selectedItems = computed(() => (props.items || []).filter((it) => it.selected !== false));
      const allSelected = computed({
        get: () => props.items.length > 0 && selectedItems.value.length === props.items.length,
        set: (v) => { (props.items || []).forEach((it) => { it.selected = !!v; }); },
      });

      const downloadSelected = () => {
        selectedItems.value.forEach((out, idx) => {
          setTimeout(() => {
            const a = document.createElement('a');
            a.href = out.url;
            a.download = out.downloadName || 'output';
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
          }, idx * 180);
        });
      };

      const exportZip = async () => {
        const list = selectedItems.value.filter((o) => o.file);
        if (!list.length) return toast('请先勾选要打包的产物', 'warn');
        zipping.value = true;
        try {
          const entries = [];
          for (const out of list) {
            const buf = await out.file.arrayBuffer();
            entries.push({ name: out.downloadName || 'output.bin', data: new Uint8Array(buf) });
          }
          const zipBlob = createZipBlob(entries);
          const url = URL.createObjectURL(zipBlob);
          const a = document.createElement('a');
          a.href = url;
          const d = new Date();
          const pad = (n) => (n < 10 ? '0' + n : '' + n);
          a.download = `outputs-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.zip`;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          setTimeout(() => URL.revokeObjectURL(url), 5000);
          toast(`已打包导出 ${entries.length} 个文件`, 'ok');
        } catch (e) {
          toast('ZIP 打包失败：' + ((e && e.message) || e), 'warn');
        } finally {
          zipping.value = false;
        }
      };

      const saving = ref(false);
      const saveOne = async (out) => {
        if (!out || !out.file) return;
        try {
          const p = await saveToOutputDir(out.file, out.downloadName);
          out.savedPath = p;
          toast(`已保存到 ${p}`, 'ok');
        } catch (e) {
          toast(e.message || '保存失败', 'warn');
        }
      };

      const saveSelectedToDir = async () => {
        const list = selectedItems.value.filter((o) => o.file);
        if (!list.length) return toast('请先勾选要保存的产物', 'warn');
        saving.value = true;
        let okCount = 0;
        try {
          for (const out of list) {
            const p = await saveToOutputDir(out.file, out.downloadName);
            out.savedPath = p;
            okCount++;
          }
          toast(`已保存 ${okCount} 个文件到工作目录 output/`, 'ok');
        } catch (e) {
          toast(e.message || '保存失败', 'warn');
        } finally {
          saving.value = false;
        }
      };

      watch(() => props.items && props.items[0] && props.items[0].id, async (newId) => {
        if (!newId || !fsState.autoSave || fsState.permission !== 'granted') return;
        const first = props.items[0];
        if (!first || !first.file || first.autoSavedTried) return;
        first.autoSavedTried = true;
        try {
          const p = await saveToOutputDir(first.file, first.downloadName);
          first.savedPath = p;
          toast(`已自动保存到 ${p}`, 'ok');
        } catch (e) {
          toast('自动保存失败：' + ((e && e.message) || e), 'warn');
        }
      });

      return {
        formatBytes, formatTime, selectedItems, allSelected, zipping, saving,
        fsState, downloadSelected, exportZip, saveOne, saveSelectedToDir,
      };
    },
    template: `
      <div v-if="items.length" class="card mp-outputs">
        <div class="card-hd">
          <div class="mp-row-gap">
            <label class="mp-chk">
              <input type="checkbox" v-model="allSelected" />
              <span>生成产物（{{ selectedItems.length }}/{{ items.length }}）</span>
            </label>
          </div>
          <div class="mp-row-gap" style="flex-wrap:wrap;">
            <button v-if="fsState.permission === 'granted' && selectedItems.length > 0" type="button" class="btn btn-sm" :disabled="saving" @click="saveSelectedToDir">
              {{ saving ? '写入中…' : '保存到目录 (' + selectedItems.length + ')' }}
            </button>
            <button v-if="selectedItems.length > 0" type="button" class="btn btn-sm" :disabled="zipping" @click="exportZip">
              {{ zipping ? '打包中…' : '打包 ZIP (' + selectedItems.length + ')' }}
            </button>
            <button v-if="selectedItems.length > 1" type="button" class="btn btn-sm" @click="downloadSelected">逐个下载</button>
            <button type="button" class="btn-link warn" @click="$emit('clear')">清空产物</button>
          </div>
        </div>
        <div class="mp-out-list">
          <div v-for="(out, idx) in items" :key="out.id" class="mp-out-row">
            <input type="checkbox" :checked="out.selected !== false" @change="out.selected = $event.target.checked" />
            <div class="mp-out-info">
              <div class="mp-out-name" :title="out.downloadName">{{ out.downloadName }}</div>
              <div class="mp-out-tags">
                <span class="tag">{{ formatBytes(out.size) }}</span>
                <span v-if="out.duration > 0" class="tag info" title="媒体时长">{{ formatTime(out.duration) }}</span>
                <span v-if="out.width > 0" class="tag">{{ out.width }}×{{ out.height }}</span>
                <span v-if="out.elapsedMs" class="tag ok" title="处理耗时">{{ (out.elapsedMs / 1000).toFixed(2) }}s</span>
                <span v-if="out.savedPath" class="tag ok" :title="out.savedPath">✓ 已存目录</span>
                <span v-if="out.unplayable" class="tag warn">浏览器放不出来</span>
                <span class="tag muted">{{ out.createdAt }}</span>
              </div>
            </div>
            <div class="mp-out-acts">
              <button v-if="fsState.permission === 'granted' && out.file" type="button" class="btn btn-sm" title="直接写入本地工作目录 output/" @click="saveOne(out)">存目录</button>
              <button v-if="out.file" type="button" class="btn btn-sm" title="将该产物作为输入继续处理" @click="$emit('use-input', out)">输入</button>
              <button type="button" class="btn btn-sm" @click="$emit('preview', out)">
                {{ out.kind === 'image' ? '预览' : '播放' }}
              </button>
              <a class="btn btn-sm btn-primary" :href="out.url" :download="out.downloadName">下载</a>
              <button type="button" class="icon-mini" title="移除" @click="$emit('remove', idx)">×</button>
            </div>
          </div>
        </div>
      </div>`,
  };

  // ===== 8. MpModal（媒体预览灯箱） =====
  G.MpModal = {
    name: 'MpModal',
    props: {
      item: { type: Object, default: null }, // { url, downloadName, kind, trimStart }
    },
    emits: ['close'],
    setup(props, { emit }) {
      const mediaEl = ref(null);
      const loadError = ref(false);
      const subText = ref('');

      watch(() => props.item, async (it) => {
        loadError.value = false;
        subText.value = '';
        if (it && it.kind === 'subtitle' && it.url) {
          try {
            const r = await fetch(it.url);
            subText.value = await r.text();
          } catch (e) { loadError.value = true; }
        }
      });

      const onKey = (e) => {
        if (e.key === 'Escape' && props.item) emit('close');
      };
      onMounted(() => window.addEventListener('keydown', onKey));
      onBeforeUnmount(() => window.removeEventListener('keydown', onKey));

      const playFromStart = () => {
        const el = mediaEl.value;
        if (!el || !props.item) return;
        el.currentTime = props.item.trimStart || 0;
        el.play().catch(() => {});
      };

      return { mediaEl, loadError, subText, playFromStart };
    },
    template: `
      <div v-if="item" class="mp-modal-mask" @click.self="$emit('close')">
        <div class="mp-modal">
          <div class="mp-modal-hd">
            <span class="mp-modal-title">{{ item.downloadName || '媒体预览' }}</span>
            <button type="button" class="icon-mini" @click="$emit('close')">×</button>
          </div>
          <div class="mp-modal-bd">
            <pre v-if="item.kind === 'subtitle' && !loadError" class="mp-log-pre" style="width:100%;max-height:65vh;">{{ subText || '加载字幕中…' }}</pre>
            <img v-if="item.kind === 'image' && !loadError" :src="item.url" class="mp-modal-img" @error="loadError = true" />
            <video v-if="item.kind !== 'image' && item.kind !== 'subtitle' && !loadError" ref="mediaEl" :src="item.url" controls autoplay class="mp-modal-video" @error="loadError = true"></video>
            <div v-if="loadError" class="mp-modal-err">
              当前浏览器无法直接解码此封装/编码格式，但不影响下载后使用本地播放器打开。
            </div>
          </div>
          <div class="mp-modal-ft">
            <button v-if="item.kind !== 'image' && item.kind !== 'subtitle' && item.trimStart > 0" type="button" class="btn btn-sm" @click="playFromStart">
              ▶ 从起点播
            </button>
            <a v-if="item.url" class="btn btn-sm btn-primary" :href="item.url" :download="item.downloadName || 'output'">下载</a>
            <button type="button" class="btn btn-sm" @click="$emit('close')">关闭</button>
          </div>
        </div>
      </div>`,
  };

  // ===== 9. MpWaveform（音频波形 + 区间裁剪 + 试听） =====
  G.MpWaveform = {
    name: 'MpWaveform',
    props: {
      file: { type: Object, default: null },
      url: { type: String, default: '' },
      duration: { type: Number, default: 0 },
      trimStart: { type: Number, default: 0 },
      trimEnd: { type: Number, default: 0 },
      deletedRanges: { type: Array, default: () => [] },
    },
    emits: ['update:trimStart', 'update:trimEnd', 'duration-detected'],
    setup(props, { emit }) {
      const canvasEl = ref(null);
      const wrapEl = ref(null);
      const audioEl = ref(null);
      const peaks = ref([]);
      const waveNote = ref('');
      const playing = ref(false);
      const loop = ref(false);
      const currentTime = ref(0);
      const realDuration = ref(props.duration || 0);

      watch(() => props.duration, (d) => {
        if (d > 0) realDuration.value = d;
      });

      const drawWave = () => {
        const cvs = canvasEl.value;
        if (!cvs) return;
        const dpr = window.devicePixelRatio || 1;
        const w = cvs.clientWidth || 600;
        const h = cvs.clientHeight || 88;
        cvs.width = w * dpr;
        cvs.height = h * dpr;
        const ctx = cvs.getContext('2d');
        ctx.scale(dpr, dpr);
        ctx.clearRect(0, 0, w, h);

        const arr = peaks.value;
        const dur = realDuration.value || 1;
        const sRatio = Math.max(0, Math.min(1, (props.trimStart || 0) / dur));
        const eRatio = Math.max(sRatio, Math.min(1, (props.trimEnd > 0 ? props.trimEnd : dur) / dur));

        const isDark = document.documentElement.classList.contains('dark');
        const activeColor = isDark ? '#7d94ff' : '#4f6ef7';
        const dimColor = isDark ? 'rgba(159,171,191,0.28)' : 'rgba(90,102,121,0.24)';
        const delList = Array.isArray(props.deletedRanges) ? props.deletedRanges : [];

        for (const dr of delList) {
          const x1 = Math.max(0, Math.min(1, dr.start / dur)) * w;
          const x2 = Math.max(0, Math.min(1, dr.end / dur)) * w;
          if (x2 > x1) {
            ctx.fillStyle = isDark ? 'rgba(226,86,77,0.26)' : 'rgba(226,86,77,0.20)';
            ctx.fillRect(x1, 0, x2 - x1, h);
          }
        }

        if (arr.length) {
          const barW = w / arr.length;
          for (let i = 0; i < arr.length; i++) {
            const r = i / arr.length;
            const tAt = r * dur;
            const isDel = delList.some((dr) => tAt >= dr.start && tAt <= dr.end);
            const amp = Math.max(0.06, arr[i]);
            const bh = amp * (h - 14);
            ctx.fillStyle = isDel ? 'rgba(226,86,77,0.42)' : ((r >= sRatio && r <= eRatio) ? activeColor : dimColor);
            ctx.fillRect(i * barW, (h - bh) / 2, Math.max(1, barW - 0.6), bh);
          }
        } else {
          ctx.fillStyle = dimColor;
          ctx.fillRect(0, h / 2 - 1, w, 2);
        }

        // 播放头
        if (dur > 0 && currentTime.value > 0) {
          const px = (currentTime.value / dur) * w;
          ctx.fillStyle = '#e2564d';
          ctx.fillRect(px - 1, 0, 2, h);
        }
      };

      const buildPeaks = async (file) => {
        peaks.value = [];
        waveNote.value = '';
        if (!file) return;
        if (file.size > 80 * 1024 * 1024) {
          waveNote.value = '文件超过 80MB，跳过波形绘制（裁剪条与试听仍可用）';
          nextTick(drawWave);
          return;
        }
        try {
          const AC = window.AudioContext || window.webkitAudioContext;
          if (!AC) return;
          const ctx = new AC();
          const buf = await file.arrayBuffer();
          const decoded = await ctx.decodeAudioData(buf);
          try { ctx.close(); } catch (e) {}
          if (decoded.duration > 0) {
            realDuration.value = decoded.duration;
            emit('duration-detected', decoded.duration);
          }
          const ch = decoded.getChannelData(0);
          const bins = 180;
          const step = Math.max(1, Math.floor(ch.length / bins));
          const out = [];
          let maxV = 0.01;
          for (let i = 0; i < bins; i++) {
            let pk = 0;
            const start = i * step;
            const end = Math.min(ch.length, start + step);
            for (let j = start; j < end; j += Math.max(1, Math.floor(step / 32))) {
              const v = Math.abs(ch[j]);
              if (v > pk) pk = v;
            }
            if (pk > maxV) maxV = pk;
            out.push(pk);
          }
          peaks.value = out.map((v) => v / maxV);
          nextTick(drawWave);
        } catch (e) {
          waveNote.value = '浏览器无法解码此音频波形（裁剪条仍可用）';
          nextTick(drawWave);
        }
      };

      watch(() => props.file, (f) => {
        playing.value = false;
        currentTime.value = 0;
        buildPeaks(f);
      }, { immediate: true });

      watch(() => [props.trimStart, props.trimEnd, currentTime.value, props.deletedRanges], () => nextTick(drawWave), { deep: true });

      // 拖拽逻辑：左柄 / 右柄 / 空白重选 / 单击重置
      const onPointerDown = (mode, ev) => {
        const el = wrapEl.value;
        const dur = realDuration.value;
        if (!el || !dur) return;
        ev.preventDefault();
        const rect = el.getBoundingClientRect();
        const toTime = (clientX) => {
          const r = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
          return Number((r * dur).toFixed(2));
        };
        const t0 = toTime(ev.clientX);
        const startX = ev.clientX;
        let moved = false;

        const onMove = (me) => {
          if (!moved && Math.abs(me.clientX - startX) <= 3) return;
          moved = true;
          const t = toTime(me.clientX);
          if (mode === 'start') {
            const end = props.trimEnd > 0 ? props.trimEnd : dur;
            emit('update:trimStart', Math.min(t, Math.max(0, end - 0.1)));
          } else if (mode === 'end') {
            emit('update:trimEnd', Math.max(t, (props.trimStart || 0) + 0.1));
          } else {
            const a = Math.min(t0, t);
            const b = Math.max(t0, t);
            emit('update:trimStart', a);
            emit('update:trimEnd', b);
          }
        };
        const onUp = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          if (!moved && mode === 'region') {
            seekTo(t0);
          }
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      };

      const togglePlay = () => {
        const el = audioEl.value;
        if (!el) return;
        if (playing.value) {
          el.pause();
          return;
        }
        const s = props.trimStart || 0;
        const e = props.trimEnd > 0 ? props.trimEnd : realDuration.value;
        if (el.currentTime < s || el.currentTime >= e - 0.05) {
          el.currentTime = s;
        }
        el.play().catch(() => {});
      };

      const seekTo = (t) => {
        const el = audioEl.value;
        if (!el) return;
        const maxT = realDuration.value || el.duration || 0;
        const nt = Math.max(0, Math.min(maxT || t, t));
        el.currentTime = nt;
        currentTime.value = nt;
      };

      const previewSelection = () => {
        const el = audioEl.value;
        if (!el) return;
        const s = Math.max(0, props.trimStart || 0);
        el.currentTime = s;
        currentTime.value = s;
        el.play().catch(() => {});
      };

      const onTimeUpdate = () => {
        const el = audioEl.value;
        if (!el) return;
        const delList = Array.isArray(props.deletedRanges) ? props.deletedRanges : [];
        for (const dr of delList) {
          if (el.currentTime >= dr.start && el.currentTime < dr.end - 0.04) {
            el.currentTime = dr.end;
            break;
          }
        }
        currentTime.value = el.currentTime;
        const s = props.trimStart || 0;
        const e = props.trimEnd > 0 ? props.trimEnd : realDuration.value;
        if (e > 0 && el.currentTime >= e) {
          if (loop.value) {
            el.currentTime = s;
            el.play().catch(() => {});
          } else {
            el.pause();
            el.currentTime = s;
          }
        }
      };

      const leftPct = computed(() => {
        const d = realDuration.value || 1;
        return Math.max(0, Math.min(100, ((props.trimStart || 0) / d) * 100));
      });
      const rightPct = computed(() => {
        const d = realDuration.value || 1;
        const end = props.trimEnd > 0 ? props.trimEnd : d;
        return Math.max(leftPct.value, Math.min(100, (end / d) * 100));
      });
      const selectedSpan = computed(() => {
        const end = props.trimEnd > 0 ? props.trimEnd : realDuration.value;
        return Math.max(0, end - (props.trimStart || 0));
      });

      return {
        canvasEl, wrapEl, audioEl, waveNote, playing, loop, currentTime, realDuration,
        leftPct, rightPct, selectedSpan, onPointerDown, togglePlay, seekTo, previewSelection, onTimeUpdate, formatTime,
      };
    },
    template: `
      <div class="mp-wave-box">
        <video ref="audioEl" :src="url" class="sr-only"
          @play="playing = true" @pause="playing = false" @ended="playing = false"
          @loadedmetadata="if ($event.target.duration && !realDuration) { realDuration = $event.target.duration; $emit('duration-detected', $event.target.duration); }"
          @timeupdate="onTimeUpdate"></video>
        <div ref="wrapEl" class="mp-wave-stage" @pointerdown="onPointerDown('region', $event)">
          <canvas ref="canvasEl" class="mp-wave-canvas"></canvas>
          <div class="mp-wave-sel" :style="{ left: leftPct + '%', width: (rightPct - leftPct) + '%' }">
            <div class="mp-wave-handle left" @pointerdown.stop="onPointerDown('start', $event)" title="拖动起点"></div>
            <div class="mp-wave-handle right" @pointerdown.stop="onPointerDown('end', $event)" title="拖动终点"></div>
          </div>
        </div>
        <div class="mp-wave-bar">
          <div class="mp-wave-controls">
            <button type="button" class="btn btn-sm" @click="togglePlay">
              {{ playing ? '⏸ 暂停' : '▶ 播放' }}
            </button>
            <button type="button" class="btn btn-sm" @click="seekTo(currentTime - 5)" title="快退 5s">‹ 5s</button>
            <button type="button" class="btn btn-sm" @click="seekTo(currentTime + 5)" title="快进 5s">5s ›</button>
            <label class="mp-chk"><input type="checkbox" v-model="loop" /> 循环</label>
          </div>
          <div class="mp-wave-time">
            <span>{{ formatTime(currentTime) }} / {{ formatTime(realDuration) }}</span>
          </div>
        </div>
        <div v-if="waveNote" class="mp-wave-note">{{ waveNote }}</div>
      </div>`,
  };

  // ===== 9.5. MpTimerange（视频时间轴区间拖动裁剪条，无波形柱状） =====
  G.MpTimerange = {
    name: 'MpTimerange',
    props: {
      duration: { type: Number, default: 0 },
      currentTime: { type: Number, default: 0 },
      trimStart: { type: Number, default: 0 },
      trimEnd: { type: Number, default: 0 },
      deletedRanges: { type: Array, default: () => [] },
    },
    emits: ['update:trimStart', 'update:trimEnd', 'seek'],
    setup(props, { emit }) {
      const trackEl = ref(null);

      const onPointerDown = (mode, ev) => {
        const el = trackEl.value;
        const dur = props.duration;
        if (!el || !dur) return;
        ev.preventDefault();
        const rect = el.getBoundingClientRect();
        const toTime = (clientX) => {
          const r = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
          return Number((r * dur).toFixed(2));
        };
        const t0 = toTime(ev.clientX);
        let moved = false;

        const onMove = (me) => {
          moved = true;
          const t = toTime(me.clientX);
          if (mode === 'start') {
            const end = props.trimEnd > 0 ? props.trimEnd : dur;
            emit('update:trimStart', Math.min(t, Math.max(0, end - 0.1)));
          } else if (mode === 'end') {
            emit('update:trimEnd', Math.max(t, (props.trimStart || 0) + 0.1));
          } else {
            emit('update:trimStart', Math.min(t0, t));
            emit('update:trimEnd', Math.max(t0, t));
          }
        };
        const onUp = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          if (!moved && mode === 'region') {
            emit('seek', t0);
          }
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      };

      const leftPct = computed(() => {
        const d = props.duration || 1;
        return Math.max(0, Math.min(100, ((props.trimStart || 0) / d) * 100));
      });
      const rightPct = computed(() => {
        const d = props.duration || 1;
        const end = props.trimEnd > 0 ? props.trimEnd : d;
        return Math.max(leftPct.value, Math.min(100, (end / d) * 100));
      });
      const playPct = computed(() => {
        const d = props.duration || 1;
        return Math.max(0, Math.min(100, ((props.currentTime || 0) / d) * 100));
      });

      return { trackEl, leftPct, rightPct, playPct, onPointerDown };
    },
    template: `
      <div ref="trackEl" class="mp-trange" @pointerdown="onPointerDown('region', $event)" title="拖动两端手柄或空白处框选裁剪区间，单击定位播放头">
        <div class="mp-trange-line"></div>
        <div class="mp-trange-sel" :style="{ left: leftPct + '%', width: (rightPct - leftPct) + '%' }">
          <div class="mp-wave-handle left" @pointerdown.stop="onPointerDown('start', $event)" title="拖动起点"></div>
          <div class="mp-wave-handle right" @pointerdown.stop="onPointerDown('end', $event)" title="拖动终点"></div>
        </div>
        <div v-if="duration > 0" class="mp-trange-play" :style="{ left: playPct + '%' }"></div>
      </div>`,
  };

  // ===== 10. MpCropper（图片区域框选器：拖空白重选 / 拖四角缩放 / 拖内部或蓝条搬走） =====
  G.MpCropper = {
    name: 'MpCropper',
    props: {
      src: { type: String, default: '' },
      crop: { type: Object, required: true }, // { x, y, w, h }
      ratio: { type: Number, default: 0 },    // 0 = 自由比例
    },
    emits: ['update:crop', 'natural-size'],
    setup(props, { emit }) {
      const stageEl = ref(null);
      const natW = ref(0);
      const natH = ref(0);

      const onImgLoad = (e) => {
        const img = e.target;
        natW.value = img.naturalWidth || 0;
        natH.value = img.naturalHeight || 0;
        emit('natural-size', { width: natW.value, height: natH.value });
      };

      const clampCrop = (c) => {
        const W = natW.value || 1;
        const H = natH.value || 1;
        let w = Math.max(16, Math.min(W, Math.round(c.w)));
        let h = Math.max(16, Math.min(H, Math.round(c.h)));
        let x = Math.max(0, Math.min(W - w, Math.round(c.x)));
        let y = Math.max(0, Math.min(H - h, Math.round(c.y)));
        return { x, y, w, h };
      };

      const startDrag = (mode, ev) => {
        const el = stageEl.value;
        if (!el || !natW.value || !natH.value) return;
        ev.preventDefault();
        const rect = el.getBoundingClientRect();
        const scaleX = natW.value / rect.width;
        const scaleY = natH.value / rect.height;
        const startX = (ev.clientX - rect.left) * scaleX;
        const startY = (ev.clientY - rect.top) * scaleY;
        const orig = { ...props.crop };

        const onMove = (me) => {
          const curX = Math.max(0, Math.min(natW.value, (me.clientX - rect.left) * scaleX));
          const curY = Math.max(0, Math.min(natH.value, (me.clientY - rect.top) * scaleY));
          const dx = curX - startX;
          const dy = curY - startY;

          if (mode === 'move') {
            emit('update:crop', clampCrop({
              x: orig.x + dx,
              y: orig.y + dy,
              w: orig.w,
              h: orig.h,
            }));
            return;
          }

          if (mode === 'draw') {
            let x = Math.min(startX, curX);
            let y = Math.min(startY, curY);
            let w = Math.max(16, Math.abs(curX - startX));
            let h = Math.max(16, Math.abs(curY - startY));
            if (props.ratio > 0) {
              h = w / props.ratio;
              if (y + h > natH.value) {
                h = natH.value - y;
                w = h * props.ratio;
              }
            }
            emit('update:crop', clampCrop({ x, y, w, h }));
            return;
          }

          // 四角缩放: nw | ne | sw | se
          let x = orig.x, y = orig.y, w = orig.w, h = orig.h;
          if (mode.includes('e')) w = Math.max(16, orig.w + dx);
          if (mode.includes('s')) h = Math.max(16, orig.h + dy);
          if (mode.includes('w')) {
            const nx = Math.min(orig.x + orig.w - 16, orig.x + dx);
            w = orig.w + (orig.x - nx);
            x = nx;
          }
          if (mode.includes('n')) {
            const ny = Math.min(orig.y + orig.h - 16, orig.y + dy);
            h = orig.h + (orig.y - ny);
            y = ny;
          }
          if (props.ratio > 0) {
            h = w / props.ratio;
          }
          emit('update:crop', clampCrop({ x, y, w, h }));
        };

        const onUp = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      };

      const boxStyle = computed(() => {
        if (!natW.value || !natH.value) return {};
        return {
          left: (props.crop.x / natW.value) * 100 + '%',
          top: (props.crop.y / natH.value) * 100 + '%',
          width: (props.crop.w / natW.value) * 100 + '%',
          height: (props.crop.h / natH.value) * 100 + '%',
        };
      });

      return { stageEl, natW, natH, onImgLoad, startDrag, boxStyle };
    },
    template: `
      <div class="mp-crop-wrap">
        <div ref="stageEl" class="mp-crop-stage" @pointerdown="startDrag('draw', $event)">
          <img :src="src" class="mp-crop-img" draggable="false" @load="onImgLoad" />
          <div v-if="natW > 0" class="mp-crop-box" :style="boxStyle" @pointerdown.stop="startDrag('move', $event)">
            <div class="mp-crop-corner nw" @pointerdown.stop="startDrag('nw', $event)"></div>
            <div class="mp-crop-corner ne" @pointerdown.stop="startDrag('ne', $event)"></div>
            <div class="mp-crop-corner sw" @pointerdown.stop="startDrag('sw', $event)"></div>
            <div class="mp-crop-corner se" @pointerdown.stop="startDrag('se', $event)"></div>
            <div class="mp-crop-badge" @pointerdown.stop="startDrag('move', $event)">
              ✥ {{ crop.w }}×{{ crop.h }}
            </div>
          </div>
        </div>
        <div class="mp-crop-tip">在图上按住拖 = 重新框选 · 拉四角 = 改尺寸 · 按住框内或蓝条 = 整块移动</div>
      </div>`,
  };

  // ===== 11. MpLogdrawer（全局 FFmpeg 日志抽屉） =====
  G.MpLogdrawer = {
    name: 'MpLogdrawer',
    props: {
      open: { type: Boolean, default: false },
    },
    emits: ['close'],
    setup() {
      const cleanMode = ref(true);
      const shownLines = computed(() => (cleanMode.value ? filterCleanLogs(logHistory) : logHistory));
      const logText = computed(() => shownLines.value.join('\n'));
      const copyLogs = async () => {
        try {
          await navigator.clipboard.writeText(logText.value);
          toast('日志已复制', 'ok');
        } catch (e) {
          toast('复制失败', 'warn');
        }
      };
      return { cleanMode, shownLines, logHistory, logText, clearLogs, copyLogs };
    },
    template: `
      <div v-if="open" class="mp-modal-mask" @click.self="$emit('close')">
        <div class="mp-modal mp-modal-lg">
          <div class="mp-modal-hd">
            <span class="mp-modal-title">
              FFmpeg 日志（{{ shownLines.length }}<span v-if="cleanMode && logHistory.length !== shownLines.length"> / 共 {{ logHistory.length }}</span> 行）
            </span>
            <div class="mp-row-gap">
              <label class="mp-chk" title="隐藏 Metadata、线程心跳与重复进度行"><input type="checkbox" v-model="cleanMode" /> 精简日志</label>
              <button type="button" class="btn btn-sm" @click="copyLogs">复制</button>
              <button type="button" class="btn btn-sm" @click="clearLogs">清空</button>
              <button type="button" class="icon-mini" @click="$emit('close')">×</button>
            </div>
          </div>
          <div class="mp-modal-bd">
            <pre class="mp-log-pre">{{ logText || '暂无日志' }}</pre>
          </div>
        </div>
      </div>`,
  };
  // ===== 12. MpTree（本地目录树节点） & MpExplorer（全局左侧本地目录工作区） =====
  G.MpTree = {
    name: 'MpTree',
    props: {
      nodes: { type: Array, default: () => [] },
      filterKind: { type: String, default: 'all' },
      search: { type: String, default: '' },
    },
    emits: ['open-file'],
    setup(props) {
      const iconFor = (k) => (k === 'video' ? '🎬' : k === 'audio' ? '🎵' : k === 'image' ? '🖼️' : '📄');
      const matches = (node) => {
        if (node.kind === 'file') {
          if (props.filterKind !== 'all' && node.mediaKind !== props.filterKind) return false;
          if (props.search && !node.name.toLowerCase().includes(props.search.toLowerCase())) return false;
          return true;
        }
        return (node.children || []).some(matches);
      };
      const dirFiles = (dir, out = []) => {
        for (const c of dir.children || []) {
          if (c.kind === 'file' && matches(c)) out.push(c);
          else if (c.kind === 'dir') dirFiles(c, out);
        }
        return out;
      };
      const isDirAllChecked = (dir) => {
        const list = dirFiles(dir);
        return list.length > 0 && list.every((f) => f.checked);
      };
      const isDirPartial = (dir) => {
        const list = dirFiles(dir);
        const cnt = list.filter((f) => f.checked).length;
        return cnt > 0 && cnt < list.length;
      };
      const toggleDir = (dir, checked) => {
        dirFiles(dir).forEach((f) => { f.checked = !!checked; });
      };
      return { iconFor, matches, isDirAllChecked, isDirPartial, toggleDir };
    },
    template: `
      <div class="mp-tree">
        <template v-for="n in nodes" :key="n.id">
          <div v-if="n.kind === 'dir' && matches(n)" class="mp-tree-dir">
            <div class="mp-tree-row is-dir">
              <input type="checkbox" :checked="isDirAllChecked(n)" :indeterminate="isDirPartial(n)"
                @change="toggleDir(n, $event.target.checked)" title="全选/取消勾选此文件夹" />
              <button type="button" class="mp-tree-filebtn" @click="n.expanded = !n.expanded">
                <span class="mp-tree-arrow">{{ n.expanded ? '▾' : '▸' }}</span>
                <span>📁</span>
                <span class="mp-tree-name">{{ n.name }}</span>
              </button>
            </div>
            <div v-show="n.expanded" class="mp-tree-children">
              <mp-tree :nodes="n.children" :filter-kind="filterKind" :search="search" @open-file="$emit('open-file', $event)"></mp-tree>
            </div>
          </div>
          <div v-if="n.kind === 'file' && matches(n)" class="mp-tree-row is-file">
            <input type="checkbox" v-model="n.checked" title="勾选批量加入媒体箱" />
            <button type="button" class="mp-tree-filebtn" :title="n.path + '（点击直接载入）'" @click="$emit('open-file', n)">
              <span>{{ iconFor(n.mediaKind) }}</span>
              <span class="mp-tree-name">{{ n.name }}</span>
            </button>
          </div>
        </template>
      </div>`,
  };

  G.MpExplorer = {
    name: 'MpExplorer',
    emits: ['load-files'],
    setup(props, { emit }) {
      const checkedNodes = computed(() => collectCheckedNodes(fsState.tree));

      const openSingle = async (node) => {
        try {
          const file = await node.handle.getFile();
          emit('load-files', [file]);
        } catch (e) {
          toast('读取文件失败：' + ((e && e.message) || e), 'warn');
        }
      };

      const loadChecked = async () => {
        const list = checkedNodes.value;
        if (!list.length) return;
        try {
          const files = [];
          for (const n of list) files.push(await n.handle.getFile());
          clearCheckedNodes(fsState.tree);
          emit('load-files', files);
        } catch (e) {
          toast('批量读取失败：' + ((e && e.message) || e), 'warn');
        }
      };

      return {
        fsState, setSidebarOpen, setAutoSave, pickDirectory, restorePermission,
        disconnect, refreshTree, checkedNodes, openSingle, loadChecked,
      };
    },
    template: `
      <aside v-if="fsState.sidebarOpen" class="mp-explorer">
        <div class="mp-exp-hd">
          <span class="mp-exp-title" :title="fsState.dirName || '本地工作目录'">
            📁 {{ fsState.dirName || '本地目录' }}
          </span>
          <div class="mp-row-gap">
            <button v-if="fsState.permission === 'granted'" type="button" class="icon-mini" title="刷新目录" @click="refreshTree">↻</button>
            <button v-if="fsState.permission !== 'none'" type="button" class="icon-mini" title="更换目录" @click="pickDirectory">📂</button>
            <button v-if="fsState.permission !== 'none'" type="button" class="icon-mini warn" title="移除/断开当前目录" @click="disconnect">🗑</button>
            <button type="button" class="icon-mini" title="收起侧边栏" @click="setSidebarOpen(false)">«</button>
          </div>
        </div>

        <div v-if="!fsState.supported" class="mp-exp-empty">
          当前浏览器不支持 File System Access API，请使用桌面版 Chrome 或 Edge。
        </div>

        <div v-if="fsState.supported && fsState.permission === 'none'" class="mp-exp-empty">
          <p>选择一个本地文件夹作为工作区，可直接浏览载入媒体，并将产物直接写回该目录。</p>
          <button type="button" class="btn btn-primary btn-block" @click="pickDirectory">选择本地目录</button>
        </div>

        <div v-if="fsState.supported && fsState.permission === 'prompt'" class="mp-exp-empty">
          <p>已记住工作目录 <b>{{ fsState.dirName }}</b>，刷新后需重新确认授权。</p>
          <button type="button" class="btn btn-primary btn-block" @click="restorePermission">恢复目录访问权限</button>
          <button type="button" class="btn-link warn" style="margin-top:8px;" @click="disconnect">断开目录</button>
        </div>

        <div v-if="fsState.supported && fsState.permission === 'granted'" class="mp-exp-body">
          <div class="mp-exp-filters">
            <div class="mp-seg" style="margin-bottom:6px;">
              <button v-for="k in [{v:'all',l:'全部'},{v:'video',l:'视频'},{v:'audio',l:'音频'},{v:'image',l:'图片'}]"
                :key="k.v" type="button" class="mp-seg-btn" :class="{ on: fsState.filterKind === k.v }"
                @click="fsState.filterKind = k.v">{{ k.l }}</button>
            </div>
            <input v-model="fsState.search" class="input" placeholder="搜索文件名…" />
          </div>

          <div v-if="checkedNodes.length" class="mp-exp-batch">
            <button type="button" class="btn btn-sm btn-primary btn-block" @click="loadChecked">
              加入媒体箱 ({{ checkedNodes.length }})
            </button>
          </div>

          <div class="mp-exp-scroll">
            <div v-if="fsState.loading" class="mp-exp-empty">正在扫描目录…</div>
            <mp-tree v-else :nodes="fsState.tree" :filter-kind="fsState.filterKind" :search="fsState.search" @open-file="openSingle"></mp-tree>
          </div>

          <div class="mp-exp-ft">
            <label class="mp-chk" title="产物生成后自动写入工作目录 output/ 子文件夹">
              <input type="checkbox" :checked="fsState.autoSave" @change="setAutoSave($event.target.checked)" />
              <span>自动保存到 output/</span>
            </label>
            <button type="button" class="btn-link warn" @click="disconnect">断开</button>
          </div>
        </div>
      </aside>`,
  };
})();
