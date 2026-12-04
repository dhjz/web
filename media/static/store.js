/* 配置持久化层：Schema 注册表 + 脏数据清洗 + localStorage 存取。
   遵循 START.md 第 8 节约定，各页面在顶部声明 defaults，不写第二份默认值。 */
(function () {
  'use strict';

  const PREFIX = 'mp:settings:v1:';
  const schemas = {};

  const norm = (defaults, raw) => {
    const out = {};
    const src = raw && typeof raw === 'object' ? raw : {};
    Object.keys(defaults).forEach((k) => {
      const def = defaults[k];
      const v = src[k];
      if (v === undefined || v === null) {
        out[k] = def;
        return;
      }
      if (typeof def === 'boolean') out[k] = Boolean(v);
      else if (typeof def === 'number') out[k] = isFinite(Number(v)) ? Number(v) : def;
      else if (typeof def === 'string') out[k] = String(v);
      else out[k] = def;
    });
    return out;
  };

  const define = (key, { label, defaults, inputs = [] }) => {
    schemas[key] = { label: label || key, defaults: { ...defaults }, inputs: new Set(inputs) };
  };

  const init = (key, defaults) => {
    const schema = schemas[key];
    const defs = schema ? schema.defaults : defaults;
    let parsed = null;
    try {
      const raw = localStorage.getItem(PREFIX + key);
      if (raw) parsed = JSON.parse(raw);
    } catch (e) { parsed = null; }
    const clean = norm(defs, parsed);
    if (parsed) {
      try { localStorage.setItem(PREFIX + key, JSON.stringify(clean)); } catch (e) {}
    }
    return clean;
  };

  const timers = {};
  const set = (key, obj) => {
    clearTimeout(timers[key]);
    timers[key] = setTimeout(() => {
      const schema = schemas[key];
      if (!schema) return;
      const toSave = {};
      Object.keys(schema.defaults).forEach((k) => {
        if (!schema.inputs.has(k)) toSave[k] = obj[k];
      });
      try {
        localStorage.setItem(PREFIX + key, JSON.stringify(norm(schema.defaults, toSave)));
      } catch (e) {}
    }, 200);
  };

  const reset = (key) => {
    try { localStorage.removeItem(PREFIX + key); } catch (e) {}
    const schema = schemas[key];
    return schema ? { ...schema.defaults } : {};
  };

  window.MpStore = {
    define,
    init,
    set,
    reset,
    schemas,
  };
})();
