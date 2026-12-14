// 公网 IP：PC 浮动左下角，移动端跟在页脚格言下方；Promise.any 竞速取最快返回
;(function () {
  const urls = [
    'https://ifconfig.me/ip',
    'https://ipv4.icanhazip.com',
    'https://httpbin.org/ip',
    'https://ip.3322.net/',
    'https://ip.sb/ip',
  ];
  const IP_RE = /(?:\d{1,3}\.){3}\d{1,3}|(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}/i;

  const getIp = (url) => {
    const c = new AbortController();
    const t = setTimeout(() => c.abort(), 5000);
    return fetch(url, { signal: c.signal, cache: 'no-store', referrerPolicy: 'no-referrer' })
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(r.status))))
      .then((text) => {
        const m = text.match(IP_RE);
        if (!m) throw new Error('no ip');
        return m[0];
      })
      .finally(() => clearTimeout(t));
  };

  const show = (ip) => {
    const css = document.createElement('style');
    css.textContent = `#ipbadge{display:inline-flex;align-items:center;gap:5px;margin-top:6px;
      font:500 .95em/1.4 ui-monospace,Menlo,Consolas,monospace;opacity:.8;cursor:pointer;color:#333;
      user-select:none;overflow-wrap:anywhere}
      #ipbadge.fixed{position:fixed;left:12px;bottom:12px;margin:0;z-index:999999;font-size:13px}
      #ipbadge.fixed:hover{opacity:1}
      #ipbadge::before{content:"";flex:none;width:6px;height:6px;border-radius:50%;background:#22c55e}
      #ipbadge.err::before{background:#ef4444}`;
    document.head.appendChild(css);

    const el = document.createElement('div');
    el.id = 'ipbadge';
    el.textContent = ip;
    el.title = '点击复制';
    el.onclick = () => navigator.clipboard.writeText(ip).then(() => {
      el.textContent = '已复制';
      setTimeout(() => (el.textContent = ip), 1200);
    });
    const mobile = window.matchMedia('(max-width:480px)').matches;
    el.className = (mobile ? '' : 'fixed') + (ip === '获取失败' ? ' err' : '');

    (document.querySelector('footer') || document.body).appendChild(el);
  };

  const run = () => Promise.any(urls.map(getIp)).then(show, () => show('获取失败'));

  document.readyState === 'loading'
    ? document.addEventListener('DOMContentLoaded', run)
    : run();
})();
