/* 入口：路由、主题、外壳状态。页面组件由 page.*.js 自己注册进 window.myComponents。 */
(function () {
  'use strict';

  const { createApp, ref, computed, onMounted, onBeforeUnmount } = Vue;
  const { engineState, localBridge, queueState, abortCurrent, ping, theme, logHistory, dispatchFiles, detectMediaKind, toast, formatBytes } = window.MpCore;
  const { fsState, setSidebarOpen, init: initFs } = window.MpFs;
  const G = (window.myComponents = window.myComponents || {});

  const ROUTES = [
    { name: 'home', title: '工作台首页' },
    { name: 'video', title: '视频处理' },
    { name: 'audio', title: '音频处理' },
    { name: 'image', title: '图片处理' },
    { name: 'console', title: 'CLI 实验室' },
  ];
  const KEEP_ALIVE = ['HomePage', 'VideoPage', 'AudioPage', 'ImagePage', 'ConsolePage'];
  const NAMES = ROUTES.map((r) => r.name);

  const parse = () => {
    const raw = (location.hash || '').replace(/^#\/?/, '');
    const name = raw.split('?')[0].split('/')[0];
    if (name === 'commands') return 'console';
    return NAMES.includes(name) ? name : 'home';
  };

  const App = {
    setup() {
      const route = ref(parse());
      const dark = ref(theme.get() === 'dark');
      const logOpen = ref(false);
      const globalDragging = ref(false);
      let dragDepth = 0;

      const handleGlobalFiles = (fileList) => {
        const arr = Array.from(fileList || []).filter(Boolean);
        if (!arr.length) return;
        if (route.value === 'console') {
          dispatchFiles(arr, 'console');
          toast(`已导入 ${arr.length} 个文件到 CLI 实验室`, 'ok');
          return;
        }
        const res = dispatchFiles(arr);
        if (!res) return;
        const { counts, target } = res;
        const labels = { video: '视频', audio: '音频', image: '图片', console: '其他(CLI)' };
        const parts = Object.keys(counts)
          .filter((k) => counts[k] > 0)
          .map((k) => `${counts[k]} 个${labels[k]}`);
        if (parts.length > 1) {
          toast(`已按类型自动分流：${parts.join('，')}`, 'ok', 4200);
        } else {
          toast(`已导入 ${parts[0] || arr.length + ' 个文件'}`, 'ok');
        }
        if (!(counts[route.value] > 0) && target !== route.value) {
          go(target);
        }
      };

      const hasFiles = (dt) => dt && dt.types && Array.from(dt.types).includes('Files');
      const onDragEnter = (e) => {
        if (!hasFiles(e.dataTransfer)) return;
        dragDepth += 1;
        globalDragging.value = true;
      };
      const onDragOver = (e) => {
        if (!hasFiles(e.dataTransfer)) return;
        e.preventDefault();
        globalDragging.value = true;
      };
      const onDragLeave = () => {
        dragDepth = Math.max(0, dragDepth - 1);
        if (dragDepth === 0) globalDragging.value = false;
      };
      const onDrop = (e) => {
        dragDepth = 0;
        globalDragging.value = false;
        if (e.defaultPrevented) return; // 已由局部 mp-dropzone 处理
        if (!hasFiles(e.dataTransfer)) return;
        e.preventDefault();
        handleGlobalFiles(e.dataTransfer.files);
      };
      const onPaste = (e) => {
        const cd = e.clipboardData;
        if (!cd || !cd.files || !cd.files.length) return;
        e.preventDefault();
        handleGlobalFiles(cd.files);
      };

      const go = (name) => {
        if (!NAMES.includes(name)) name = 'home';
        if (name !== route.value) location.hash = '#/' + name;
      };

      const toggleTheme = () => {
        dark.value = theme.set(dark.value ? 'light' : 'dark');
      };

      const sync = () => {
        route.value = parse();
        window.scrollTo({ top: 0 });
      };

      const isoBadge = computed(() => {
        const ok = engineState.isolated && engineState.sab;
        return {
          ok,
          label: ok ? '跨域隔离 ✓' : '未隔离 ✗',
          title: `crossOriginIsolated=${engineState.isolated}, SharedArrayBuffer=${engineState.sab}, SW=${window.__coiHasController ? '已接管' : '未接管'}, 状态=${window.__coiStatus || ''}`,
        };
      });

      const engineBadge = computed(() => {
        if (localBridge.mode === 'local' && localBridge.connected) {
          return {
            cls: 'ok',
            label: '本地 · ffmpeg.exe',
            title: localBridge.ffmpeg ? `${localBridge.ffmpeg} (${localBridge.url})` : localBridge.url,
          };
        }
        if (engineState.status === 'ready') {
          const p = engineState.wasmPlain ? formatBytes(engineState.wasmPlain) : '';
          const w = engineState.wasmWire ? formatBytes(engineState.wasmWire) : '';
          const sizeTxt = (engineState.wasmGz && p && w && p !== w)
            ? `${p} (传输 ${w})`
            : p;
          return {
            cls: 'ok',
            label: `FFmpeg 6.1.2${sizeTxt ? ' · ' + sizeTxt : ''}`,
            title: `引擎本体 ${p || '-'} / 网络传输 ${w || '-'}`,
          };
        }
        if (engineState.status === 'loading') {
          return { cls: '', label: 'FFmpeg 加载中…', title: '正在下载并初始化 wasm 引擎' };
        }
        if (engineState.status === 'error') {
          return { cls: 'warn', label: 'FFmpeg 加载失败', title: engineState.error || '加载失败' };
        }
        return { cls: '', label: 'FFmpeg 待命', title: '等待初始化' };
      });

      onMounted(() => {
        window.addEventListener('hashchange', sync);
        window.addEventListener('popstate', sync);
        window.addEventListener('dragenter', onDragEnter);
        window.addEventListener('dragover', onDragOver);
        window.addEventListener('dragleave', onDragLeave);
        window.addEventListener('drop', onDrop);
        window.addEventListener('paste', onPaste);
        if (!location.hash) history.replaceState(null, '', '#/home');
        initFs();
        if (engineState.isolated && engineState.sab) {
          ping().catch(() => {});
        }
      });

      onBeforeUnmount(() => {
        window.removeEventListener('hashchange', sync);
        window.removeEventListener('popstate', sync);
        window.removeEventListener('dragenter', onDragEnter);
        window.removeEventListener('dragover', onDragOver);
        window.removeEventListener('dragleave', onDragLeave);
        window.removeEventListener('drop', onDrop);
        window.removeEventListener('paste', onPaste);
      });

      return {
        route,
        dark,
        logOpen,
        globalDragging,
        go,
        toggleTheme,
        routes: ROUTES,
        keepAlive: KEEP_ALIVE,
        engineState,
        queueState,
        abortCurrent,
        isoBadge,
        engineBadge,
        logHistory,
        fsState,
        setSidebarOpen,
        onExplorerFiles: handleGlobalFiles,
      };
    },
  };

  const app = createApp(App);
  Object.keys(G).forEach((name) => {
    const c = G[name];
    if (c && typeof c === 'object' && c.name) app.component(name, c);
  });
  app.mount('#app');
})();
