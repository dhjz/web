/* 本地目录工作区（File System Access API + IndexedDB 持久化句柄与权限）。
   挂在 window.MpFs，支持目录树浏览、媒体过滤、记住目录与权限恢复、产物自动/手动写入 output/ 子目录。 */
(function () {
  'use strict';

  const { reactive } = Vue;
  const { detectMediaKind, toast } = window.MpCore;

  const DB_NAME = 'mp-fs-workspace';
  const STORE_NAME = 'handles';
  const HANDLE_KEY = 'root-dir';

  const openDb = () => new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB 不可用'));
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

  const saveHandle = async (handle) => {
    try {
      const db = await openDb();
      await new Promise((res, rej) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(handle, HANDLE_KEY);
        tx.oncomplete = res;
        tx.onerror = () => rej(tx.error);
      });
      db.close();
    } catch (e) {}
  };

  const loadHandle = async () => {
    try {
      const db = await openDb();
      const val = await new Promise((res, rej) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const r = tx.objectStore(STORE_NAME).get(HANDLE_KEY);
        r.onsuccess = () => res(r.result || null);
        r.onerror = () => rej(r.error);
      });
      db.close();
      return val;
    } catch (e) { return null; }
  };

  const clearHandle = async () => {
    try {
      const db = await openDb();
      await new Promise((res) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).delete(HANDLE_KEY);
        tx.oncomplete = res;
        tx.onerror = res;
      });
      db.close();
    } catch (e) {}
  };

  let rootHandle = null;
  let nodeSeq = 0;

  const readStoredBool = (k, def) => {
    try {
      const v = localStorage.getItem(k);
      return v === null ? def : v === '1';
    } catch (e) { return def; }
  };

  const fsState = reactive({
    supported: typeof window.showDirectoryPicker === 'function',
    dirName: '',
    permission: 'none', // none | prompt | granted
    sidebarOpen: readStoredBool('mp:fs:open', false),
    autoSave: readStoredBool('mp:fs:autosave', false),
    filterKind: 'all', // all | video | audio | image
    search: '',
    loading: false,
    tree: [],
  });

  const setSidebarOpen = (v) => {
    fsState.sidebarOpen = !!v;
    try { localStorage.setItem('mp:fs:open', fsState.sidebarOpen ? '1' : '0'); } catch (e) {}
  };

  const setAutoSave = (v) => {
    fsState.autoSave = !!v;
    try { localStorage.setItem('mp:fs:autosave', fsState.autoSave ? '1' : '0'); } catch (e) {}
  };

  const collectExpanded = (nodes, set = new Set()) => {
    for (const n of nodes || []) {
      if (n.kind === 'dir') {
        if (n.expanded) set.add(n.path);
        collectExpanded(n.children, set);
      }
    }
    return set;
  };

  const scanDir = async (dirHandle, relPath, depth, expandedSet) => {
    if (depth > 4) return [];
    const dirs = [];
    const files = [];
    for await (const [name, handle] of dirHandle.entries()) {
      if (name.startsWith('.') || name === 'node_modules') continue;
      const p = relPath ? `${relPath}/${name}` : name;
      if (handle.kind === 'directory') {
        const children = await scanDir(handle, p, depth + 1, expandedSet);
        const expanded = expandedSet && expandedSet.size > 0
          ? expandedSet.has(p)
          : (depth === 0 && name !== 'output');
        dirs.push({
          id: ++nodeSeq,
          kind: 'dir',
          name,
          path: p,
          handle,
          expanded,
          children,
        });
      } else {
        const mediaKind = detectMediaKind({ name });
        if (mediaKind !== 'unknown') {
          files.push({
            id: ++nodeSeq,
            kind: 'file',
            name,
            path: p,
            mediaKind,
            handle,
            checked: false,
          });
        }
      }
    }
    dirs.sort((a, b) => a.name.localeCompare(b.name));
    files.sort((a, b) => a.name.localeCompare(b.name));
    return [...dirs, ...files];
  };

  let refreshTimer = null;
  const refreshTree = async () => {
    if (!rootHandle || fsState.permission !== 'granted') return;
    const expandedSet = collectExpanded(fsState.tree);
    const hadTree = fsState.tree.length > 0;
    if (!hadTree) fsState.loading = true;
    try {
      fsState.tree = await scanDir(rootHandle, '', 0, expandedSet);
    } catch (e) {
      toast('读取目录失败：' + ((e && e.message) || e), 'warn');
    } finally {
      fsState.loading = false;
    }
  };

  const scheduleRefreshTree = (delay = 450) => {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => { refreshTree(); }, delay);
  };

  const init = async () => {
    if (!fsState.supported) return;
    const h = await loadHandle();
    if (!h) return;
    rootHandle = h;
    fsState.dirName = h.name || '本地目录';
    try {
      const perm = await h.queryPermission({ mode: 'readwrite' });
      fsState.permission = perm === 'granted' ? 'granted' : 'prompt';
      if (fsState.permission === 'granted') await refreshTree();
    } catch (e) {
      fsState.permission = 'prompt';
    }
  };

  const pickDirectory = async () => {
    if (!fsState.supported) return toast('当前浏览器不支持 File System Access API（请使用 Chrome/Edge 桌面版）', 'warn');
    try {
      const h = await window.showDirectoryPicker({ mode: 'readwrite' });
      rootHandle = h;
      fsState.dirName = h.name || '本地目录';
      fsState.permission = 'granted';
      await saveHandle(h);
      await refreshTree();
      toast(`已连接工作目录：${fsState.dirName}`, 'ok');
    } catch (e) {
      if (e && e.name !== 'AbortError') toast('选择目录失败：' + e.message, 'warn');
    }
  };

  const restorePermission = async () => {
    if (!rootHandle) return pickDirectory();
    try {
      const perm = await rootHandle.requestPermission({ mode: 'readwrite' });
      if (perm === 'granted') {
        fsState.permission = 'granted';
        await refreshTree();
        toast(`已恢复目录权限：${fsState.dirName}`, 'ok');
      } else {
        toast('未授予读写权限', 'warn');
      }
    } catch (e) {
      toast('恢复权限失败：' + ((e && e.message) || e), 'warn');
    }
  };

  const disconnect = async () => {
    rootHandle = null;
    fsState.dirName = '';
    fsState.permission = 'none';
    fsState.tree = [];
    await clearHandle();
    toast('已断开本地工作目录', 'info');
  };

  const collectCheckedNodes = (nodes, out = []) => {
    for (const n of nodes || []) {
      if (n.kind === 'file' && n.checked) out.push(n);
      else if (n.kind === 'dir' && n.children) collectCheckedNodes(n.children, out);
    }
    return out;
  };

  const clearCheckedNodes = (nodes) => {
    for (const n of nodes || []) {
      if (n.kind === 'file') n.checked = false;
      else if (n.kind === 'dir' && n.children) clearCheckedNodes(n.children);
    }
  };

  const saveToOutputDir = async (blobOrFile, filename) => {
    if (!rootHandle || fsState.permission !== 'granted') {
      throw new Error('请先连接并授权本地工作目录');
    }
    const outDir = await rootHandle.getDirectoryHandle('output', { create: true });
    let finalName = String(filename || 'output.bin');
    const dot = finalName.lastIndexOf('.');
    const base = dot > 0 ? finalName.slice(0, dot) : finalName;
    const ext = dot > 0 ? finalName.slice(dot) : '';
    let idx = 1;
    while (true) {
      try {
        await outDir.getFileHandle(finalName, { create: false });
        idx += 1;
        finalName = `${base}_${idx}${ext}`;
      } catch (e) {
        break; // 不存在，可使用此文件名
      }
    }
    const fh = await outDir.getFileHandle(finalName, { create: true });
    const writable = await fh.createWritable();
    await writable.write(blobOrFile);
    await writable.close();
    scheduleRefreshTree(450);
    return `output/${finalName}`;
  };

  window.MpFs = {
    fsState,
    setSidebarOpen,
    setAutoSave,
    init,
    pickDirectory,
    restorePermission,
    disconnect,
    refreshTree,
    collectCheckedNodes,
    clearCheckedNodes,
    saveToOutputDir,
  };
})();
