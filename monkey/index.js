// ==UserScript==
// @name         All site common
// @namespace    http://tampermonkey.net/
// @version      2026-05-13
// @description  try to take over the world!
// @author       You
// @match        *://*/*
// @icon         data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==
// @grant        none
// ==/UserScript==

/******** 清空当前站点 cookie，可选同时清空 localStorage ******/
window.clearStore = function (andLocalStorage) {
  const keys = document.cookie.match(/[^ =;]+(?=\=)/g) || []
  const expires = new Date(0).toUTCString()
  const domains = ['', document.domain, 'kevis.com'] // 空字符串为当前域名，最后一个是需要额外清除的一级域名
  keys.forEach(key => domains.forEach(domain => {
    document.cookie = key + '=0;path=/' + (domain ? ';domain=' + domain : '') + ';expires=' + expires
  }))
  if (andLocalStorage) localStorage.clear()
  console.log('已清除所有cookie' + (andLocalStorage ? '和localStorage' : ''));
  alert("已清除缓存!")
}

if (location.href.includes('debug')) {
  console.log('准备刷新..............', new Date())
  document.body.append(Object.assign(document.createElement('b'), { innerHTML: h`刷新：${new Date().toLocaleString()}`, style: 'position: absolute;z-index:9999;right:10px;bottom:10px;color:red;' }))
  setTimeout(() => location.reload(), 10 * 60 * 1000)
}

/******** 判断当前页面是否允许注入（排除 css/js/xml 文件与指定站点） ******/
function notJsCss() {
  return !/\.(css|js|xml)$/.test(location.href)
    && !location.href.includes('xiubo.net') && !location.href.includes('123tv.cn')
}

const hrefin = val => location.href.includes(val) && notJsCss()

window.$q = val => document.querySelector(val)
window.$qa = val => Array.from(document.querySelectorAll(val))

/******** Trusted Types 兼容：部分站点(飞书等)强制要求 innerHTML 传 TrustedHTML ******/
const ttPolicy = (() => {
  try {
    return window.trustedTypes
      ? window.trustedTypes.createPolicy('monkey', { createHTML: s => s, createScriptURL: s => s })
      : null
  } catch { return null }
})()
const html = s => (ttPolicy ? ttPolicy.createHTML(String(s)) : String(s))
const ttUrl = s => (ttPolicy ? ttPolicy.createScriptURL(String(s)) : String(s))
const h = (strs, ...vals) => html(String.raw({ raw: strs }, ...vals)) // 标签模板：h`<b>${x}</b>`
const setHtml = (el, s) => { el.innerHTML = html(s); return el }

/******** 站点定制：wenshushu / muji / goofish / xiubo / npmmirror / music ******/
if (hrefin('wenshushu')) {
  document.body.append(Object.assign(document.createElement('style'), { textContent: `.bg-main{width: 96% !important; left: 2% !important;}` }))
}

if (hrefin('muji')) {
  document.body.style = 'opacity: 0.2;background: #c2c2c2;'
}

if (hrefin('goofish')) {
  setTimeout(() => {
    document.body.style = 'opacity: 0.1;background: #c2c2c2;'
    if ($q('#header')) $q('#header').style.background = '#ccc'
    if ($q('[class*="logo-container"]')) $q('[class*="logo-container"]').style.display = 'none'
    if ($q('[class*="chat-container"]')) $q('[class*="chat-container"]').style.maxWidth = '900px'
    document.head.appendChild(Object.assign($q('link[rel*="icon"]') || document.createElement('link'), { rel: 'icon', href: 'xicon.png' }))
    document.title = '未闻'
  }, 50)
  setTimeout(() => {
    if ($q('[class*="buttons"]')) $q('[class*="buttons"]').style.display = 'none'
    if ($q('[class*="player-wrapper"]')) $q('[class*="player-wrapper"]').style.display = 'none'
    if ($q('[class*="item-main-window-list"]')) $q('[class*="item-main-window-list"]').style.display = 'none'
    document.title = $q('[class*="want--"]').innerText.replace('想要', '') + ' 消息:' + $q('[class*="red-point-container"]').innerHTML
  }, 3000)
  if (hrefin('goofish.com/item')) setTimeout(() => location.reload(), 3 * 60 * 1000)
}

if (hrefin('xiubo.net')) setTimeout(() => document.title = '未闻', 500)

if (hrefin('npmmirror.com')) {
  setTimeout(() => {
    const out = $q('header > nav > span:nth-child(1)')
    if (!out) return
    const lastIndex = out.innerText.lastIndexOf('@')
    const arr = [out.innerText.substring(0, lastIndex), out.innerText.substring(lastIndex + 1)]
    const base = 'https://registry.npmmirror.com/' + arr[0] + '/'
    const link = base + (arr[1] || 'latest') + '/files'
    const link1 = base + 'latest/files'
    out.append(Object.assign(document.createElement('span'), { innerHTML: h`<a href="${link}" target="_blank" style="margin-left: 20px;">${link}</a><a href="${link1}" target="_blank" style="margin-left: 20px;">${link1}</a>` }))
  }, 1500)
}

if (hrefin('music')) {
  setTimeout(() => {
    const input = $q('.mu-dialog .mu-text-field-input')
    if (input) input.value = 'ghyynb'
  }, 1000)
}

/******** 读取 Excel：支持选择文件或传 URL，结果写入 window.currExcelRows ******/
window.readExcel = function (_url) {
  loadScript('https://unpkg.com/read-excel-file@5.x/bundle/read-excel-file.min.js', 'readXlsxFile').then(() => {
    const setRows = rows => { console.log('currExcelRows', rows); window.currExcelRows = rows }
    if (_url && _url.includes('http')) return fetch(_url).then(r => r.blob()).then(blob => readXlsxFile(blob)).then(setRows)
    const excelInput = Object.assign(document.createElement('input'), { type: 'file', accept: '.xlsx' })
    document.body.append(excelInput)
    excelInput.addEventListener('change', () => readXlsxFile(excelInput.files[0]).then(rows => { setRows(rows); setTimeout(() => excelInput.remove(), 500) }))
    excelInput.click()
  })
}

/****************** miniapp start*********************/
window.miniAppInited = false

/******** 打开/关闭内嵌浏览器小窗，支持搜索关键字或访问网址 ******/
function initMiniApp() {
  if (window.miniAppInited) return dnotify('mini-app已经加载过了')
  window.miniAppInited = true
  const appDom = Object.assign(document.createElement('div'), { className: 'mini-app' }) // https://www.goofish.com/im
  appDom.innerHTML = h`
    <div class="mini-app-control"><span class="mini-app-close" title="最小化">〓</span><span class="mini-app-opacity" title="透明">※</span></div>
    <div class="mini-app-contain">
      <div class="mini-app-top">
        <i onclick="history.back()">←</i>
        <input type="text" id="mini-app-input" placeholder="请输入关键字或网址搜索" value="https://leetcode.cn/studyplan/top-interview-150/">
        <select id="mini-app-select"><option selected value="0">百度</option><option value="1">必应</option><option value="2">Git</option></select>
        <span id="mini-app-search">搜索</span>
        <span id="mini-app-visit">访问</span>
      </div>
      <iframe src="" frameborder="0" id="mini-app-iframe" allowfullscreen scrolling="auto" ></iframe>
    </div>
    <style>
      .mini-app{ position: fixed; right: 10px; top: 10px; height: calc(100vh - 20px); width: 420px; transition: all .3s;z-index: 999999; background: #fff;border-radius: 10px; box-shadow: 3px 3px 6px #ccc;}
      .mini-app.closed{ width: 0; height: 0;}
      .mini-app-contain{ width: 100%; height: 100%; overflow: hidden; border-radius: 10px; overflow: hidden;}
      .mini-app input{ background-color: #fff; border-radius: 4px; border: 1px solid #dcdfe6; box-sizing: border-box; color: #333; display: block; height: 30px; line-height: 30px; outline: none; padding: 0 10px; width: 100%; flex: 1;}
      .mini-app select{ width: 52px; outline: none; border: 1px solid #ccc; border-radius: 4px; font-size: 13px; padding: 2px 0;}
      #mini-app-iframe{ width: 100%; display: block; outline: none; border: none; height: calc(100% - 30px);}
      .mini-app-top{ display: flex; line-height: 30px; font-size: 14px; align-items: center; text-align:center;}
      .mini-app-top i { width: 22px; border-radius: 6px; font-style: normal; font-size: 17px; color: #666; border: 1px solid #999; line-height: 20px; cursor: pointer; }
      .mini-app-top span{ padding: 0 4px; background: #409EFF; color: #fff; border-radius: 6px; margin: 0 4px; font-size: 13px; line-height: 26px; cursor: pointer;}
      .mini-app-control{ position: absolute; left: -20px; top: 0; width: 20px; line-height: 20px; font-size: 14px; text-align: center; cursor: pointer; color: #666; opacity: .5;}
      .mini-app-control span { border: 1px solid #ccc; border-radius: 8px 0 0 8px; display:block;margin-bottom: 6px; }
    </style>
  `
  document.body.append(appDom)
  const input = appDom.querySelector('#mini-app-input')
  const iframe = appDom.querySelector('#mini-app-iframe')
  const select = appDom.querySelector('#mini-app-select')
  setTimeout(() => {
    appDom.querySelector('.mini-app-close').addEventListener('click', () => {
      appDom.className = appDom.className.includes('closed') ? 'mini-app' : 'mini-app closed'
    })
    appDom.querySelector('.mini-app-opacity').addEventListener('click', () => {
      appDom.style.opacity = appDom.style.opacity == 0.3 ? 1 : 0.3
    })
    appDom.querySelector('#mini-app-search').addEventListener('click', () => dosearch(false))
    appDom.querySelector('#mini-app-visit').addEventListener('click', () => dosearch(true))
    input.addEventListener('keyup', (e) => {
      if ((e.keyCode || e.which) === 13) {
        const url = (input.value || '').trim()
        url && dosearch(/^(https?:)/.test(url) || /(.com|.cn|.org|www|.fun|.top)/.test(url))
      }
    })
  }, 100)
  function dosearch(isVisit) {
    let val = (input.value || '').trim()
    if (!val) return (iframe.src = '//m.baidu.com')
    if (isVisit && val && !val.includes('//')) val = '//' + val
    const searchUrl = ['https://m.baidu.com/s?ie=utf8&oe=utf8&wd=', 'https://cn.bing.com/search?q=', 'https://kgithub.com/search?q='][select.value] || 'https://m.baidu.com/s?ie=utf8&oe=utf8&wd='
    iframe.src = isVisit ? val : (searchUrl + val)
  }
}

/******************* miniapp end*******************/

if (location.href.includes('alert.jsp')) {
  if (document.body.innerText.includes('发布成功')) {
    if ($q('.funbutton2')) $q('.funbutton2').click()
  }
}

if (location.href.includes('confirm.jsp')) {
  if (document.body.innerText.includes('发布这条')) {
    if ($q('.funbutton2')) setTimeout(() => $q('.funbutton2').click(), 500)
  }
}

const floatBtnCss = 'position: fixed;left: 0;width: 30px;font-size: 18px;line-height: 20px;background: #fff;text-align: center;opacity: 0.3;cursor: pointer;box-shadow: 3px 3px 9px #ccc;z-index: 9999999999;color: #333;'

/******** 创建左侧浮动按钮：统一 id/title/文案/定位/点击事件 ******/
const createFloatBtn = ({ id, title, text, bottom, onClick }) => Object.assign(document.createElement('div'), {
  id, title, textContent: text, onclick: onClick, style: floatBtnCss + `bottom:${bottom}px;`,
})

const htmlDiv = createFloatBtn({
  id: 'go-html',
  title: '打开复制的html',
  text: '⚽︎',
  bottom: 60,
  onClick: () => {
    dnotify('请点击页面代码(code标签以内就行)')
    setTimeout(() => document.body.addEventListener('click', handleBodyClickOpen, { once: true }), 500)
  },
})

const downDiv = createFloatBtn({
  id: 'down-html',
  title: '下载选择的代码',
  text: '⇓',
  bottom: 30,
  onClick: () => {
    dnotify('请点击页面代码(code标签以内就行)')
    setTimeout(() => document.body.addEventListener('click', handleBodyClickDown, { once: true }), 500)
  },
})

const floatersEnabled = notJsCss()
floatersEnabled && document.body.append(htmlDiv, downDiv)

/******** 从点击事件中找到代码块元素（code 标签或其容器） ******/
function findCodeEl(e) {
  const codeEl = e.target.closest('code') || e.target.querySelector('code')
  if (!codeEl) dnotify('没有找到父级code标签, 请重试')
  return codeEl
}

/******** 点击代码块后：在新窗口打开其 HTML 内容 ******/
function handleBodyClickOpen(e) {
  console.log('document.click =>', e)
  const codeEl = findCodeEl(e)
  if (!codeEl) return
  const code = codeEl.textContent
  if (e.ctrlKey || e.altKey) return window.open(`https://u.199311.xyz/run.html?s=${encodeURIComponent(utf8ToBase64(code))}`)
  const html = code.includes('<html') ? code : `<pre><code>${escapeHtml(code)}</code></pre>`
  window.open(URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' })))
}

/******** 点击代码块后：把其中的代码下载为文件 ******/
function handleBodyClickDown(e) {
  console.log('document.click =>', e)
  const codeEl = findCodeEl(e)
  if (!codeEl) return
  saveText(codeEl.textContent, 'index' + getCodeExt(codeEl))
}

function escapeHtml(text) {
    return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#039;");
}
// # base64与utf8 互转

function base64ToUtf8(str) {
  return new TextDecoder().decode(Uint8Array.from(atob(str), char => char.charCodeAt(0)));
}

function utf8ToBase64(str) {
  return btoa(String.fromCharCode(...new TextEncoder().encode(str)));
}

const CODE_EXT_ALIAS = {
  javascript: 'js', typescript: 'ts', python: 'py', 'c++': 'cpp', csharp: 'cs',
  ruby: 'rb', shell: 'sh', bash: 'sh', batch: 'bat', nginx: 'conf',
};

const CODE_LANGS = [...new Set([
  'js', 'ts', 'py', 'java', 'c', 'sql', 'vue', 'cpp', 'cs', 'go', 'php', 'html', 'xml', 'json',
  'css', 'scss', 'less', 'yml', 'yaml', 'sh', 'bat', 'rb', 'conf', ...Object.keys(CODE_EXT_ALIAS),
])];

/******** 根据代码块语言推断下载扩展名（.js/.ts/...） ******/
function getCodeExt(ele) {
  if (!ele || !ele.classList) return '';
  let key = CODE_LANGS.find(x => ele.classList.contains(x) || ele.classList.contains(`language-${x}`))
  if (!key) key = ele.querySelector('.not-prose span.text-text-secondary')?.textContent.toLowerCase() // LMAreana
  if (!key) key = ele.closest('.not-prose')?.querySelector('span.text-text-secondary')?.textContent.toLowerCase() // LMAreana
  return key ? ('.' + (CODE_EXT_ALIAS[key] || key)) : '.txt'
}
// blankDiv.title="所有链接新窗口打开"
//   dnotify(isBlank ? '_blank 新窗口打开' : '_self 本窗口打开')

const rightBottomDom = Object.assign(document.createElement('div'), { className: 'dhjz_r_b' })

const dhjStyle = Object.assign(document.createElement('style'), { textContent: `.dhjz_r_b {position: fixed;bottom: 90px;left: 0;white-space:no-wrap; font-size: 17px;line-height: 20px;text-align: center;opacity: 0.3;cursor: pointer;z-index: 9999999999; color: #333;}
.dhjz_r_b div {background: #fff;width:26px; margin-left: 6px;box-shadow: 3px 3px 9px #ccc; display:none;} .dhjz_r_b div:first-of-type{display:inline-block;} .dhjz_r_b:hover div {display: inline-block;}.dhjz_r_b:hover {opacity: 0.8; padding: 10px 0;}
` })

/******** 右下角按钮组：文字、点击行为、悬停提示 ******/
const rightBottomActions = [
  ['↑', () => window.scrollTo({ top: 0, behavior: 'smooth' }), '回到顶部'],
  ['C', () => canCopy(), '解除文本复制限制'],
  ['S', () => {
    const scale = window.prompt('输入缩放比例', 0.8)
    localStorage.setItem('dhjz_scale', scale)
    document.body.style.transform = `scale(${scale || 1})`
  }, '缩放页面'],
  ['A', () => initMiniApp(), '打开内嵌浏览器小窗'],
  ['图', () => shotToImg(), '截图（整页/元素，Alt+Shift+S）'],
  ['查', () => pickElement(), '点击元素查看选择器，可切换父/子级后复制（Alt+Shift+Q）'],
  ['宽', () => {
    const n = parseInt(window.prompt('请输入整数宽度 (如 200 → 200vw 200vh)', '200'), 10)
    if (!n) return
    document.documentElement.style.width = document.body.style.width = n + 'vw'
    document.documentElement.style.height = document.body.style.height = n + 'vh'
  }, '调整页面宽高（nvw / nvh）'],
  ['表', () => {
    dnotify('点击表格某列可复制该列')
    setTimeout(() => document.body.addEventListener('click', e => {
      const td = e.target.closest('td');
      if (td) {
        e.stopPropagation(); e.preventDefault();
        let cont = [...td.closest('table').rows].map(r => r.cells[td.cellIndex]?.innerText).join('|');
        $copy(cont)
        console.log(cont)
        return dnotify('已复制该列内容: ' + cont)
      }
      // div 虚拟表格
      const cell = e.target.closest('.table-td');
      if (!cell) return dnotify('未在table内点击');
      e.stopPropagation(); e.preventDefault();
      const row = cell.closest('.table-tr');
      const idx = [...row.querySelectorAll('.table-td')].indexOf(cell);
      let cont = [...(row.closest('.table-body') || row.parentElement).querySelectorAll('.table-tr')]
        .map(r => r.querySelectorAll('.table-td')[idx]?.innerText).join('|');
      $copy(cont)
      console.log(cont)
      dnotify('已复制该列内容: ' + cont)
    }, { once: true }), 10);
  }, '点击表格列复制整列'],
  ['视', () => {
    dnotify('点击视频可以调整倍数')
    setTimeout(() => document.body.addEventListener('click', e => {
      const vdo = e.target.closest('video');
      console.log('vdo', vdo)
      if (!vdo) return dnotify('请点击video标签');
      e.stopPropagation(); e.preventDefault();
      const beishu = window.prompt("请输入倍数")
      if (!beishu || isNaN(beishu)) return dnotify("请输入有效数字")
      vdo.playbackRate = parseFloat(beishu)
    }, { once: true }), 10);
  }, '调整视频播放倍速'],
  ['智', () => {
    const container = $q('.react-monaco-editor-container')
    if (!container) return
    if (!document.getElementById('pp-sty')) {
      document.body.append(Object.assign(document.createElement('style'), { id: 'pp-sty', textContent: `.fixedtop {position: fixed;top: 0;left: 0; z-index:999;}` }))
    }
    container.parentNode.classList.toggle('fixedtop')
  }, '固定代码编辑器到顶部'],
  ['HB', () => listen(true), '复制表格（表头+内容）'],
  ['B', () => listen(false), '复制表格（仅内容）'],
]

rightBottomDom.append(dhjStyle)
rightBottomActions.forEach(([text, onClick, title]) => {
  const div = Object.assign(document.createElement('div'), { textContent: text, title, onclick: onClick })
  rightBottomDom.append(div)
})

const esc = s => s.replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ');

const row = tr => '| ' + [...tr.cells].map(c => esc(c.innerText.trim())).join(' | ') + ' |';

/******** 监听下一次表格点击，把整表转成 Markdown 复制 ******/
function listen(withHead) {
  dnotify('准备复制 ' + (withHead ? '表头+内容' : '仅表内容'))
  document.addEventListener('click', e => {
    const table = e.target instanceof Element && e.target.closest('table')
    if (!table) {
      dnotify('没点到表格，请重新点击表格')
      listen()
      return
    }
    e.preventDefault(); e.stopPropagation();
    let trs = withHead ? [...table.rows] : [...table.querySelectorAll('tbody tr')];
    if (!trs.length) trs = [...table.rows];
    const lines = [];
    if (withHead) {
      lines.push(row(trs[0]));
      lines.push('| ' + [...trs[0].cells].map(() => '---').join(' | ') + ' |');
      trs = trs.slice(1);
    }
    trs.forEach(tr => lines.push(row(tr)));
    $copy(lines.join('\n') + '\n');
    dnotify('复制 ' + (withHead ? '表头+内容' : '仅表内容') + ' 成功')
  }, { once: true, capture: true });
}

floatersEnabled && document.body.append(rightBottomDom)
const _scale = localStorage.getItem('dhjz_scale')
if (_scale) document.body.style.transform = `scale(${_scale})`

/******** 通过临时 a[download] 触发浏览器下载 ******/
function downloadUrl(url, name) {
  const a = Object.assign(document.createElement('a'), { href: url, download: name })
  document.body.append(a)
  a.click()
  a.remove()
}

/******** 下载图片并提示保存结果（prefix: page / element） ******/
function saveImage(dataUrl, prefix, ext, scale) {
  downloadUrl(dataUrl, prefix + '-image.' + ext)
  dnotify('图片保存成功 (' + ext + ', ' + scale + 'x)')
}

/******** 确保 html2canvas 就绪（包根是 ESM，必须取 dist 下的 IIFE 构建，按镜像兜底） ******/
async function ensureHtml2canvas() {
  if (typeof window.html2canvas === 'function') return true
  dnotify('正在安装 html2canvas...');
  const urls = [
    'https://registry.npmmirror.com/html2canvas-pro/2.6.6/files/dist/html2canvas-pro.min.js',
    'https://cdn.jsdelivr.net/npm/html2canvas-pro@2.6.6/dist/html2canvas-pro.min.js',
    'https://unpkg.com/html2canvas-pro@2.6.6/dist/html2canvas-pro.min.js',
  ];
  for (const url of urls) {
    await npmi(url);
    if (typeof window.html2canvas === 'function') return true
  }
  return false
}

/******** 给图片四周加边距（pad 为 CSS px，按倍数换算成实际像素） ******/
function padCanvas(src, pad, scale, bg) {
  if (!pad) return src
  const p = Math.round(pad * scale)
  const out = Object.assign(document.createElement('canvas'), { width: src.width + p * 2, height: src.height + p * 2 })
  const ctx = out.getContext('2d')
  if (bg) {
    ctx.fillStyle = bg
    ctx.fillRect(0, 0, out.width, out.height)
  }
  ctx.drawImage(src, p, p)
  return out
}

/******** 用 html-to-image 截取元素并下载（默认引擎） ******/
async function imgByHtmlToImage(el, ratio, isJpg, ext, bg, quality, pad) {
  if (!window.htmlToImage) {
    dnotify('正在加载 html-to-image...');
    await npmi('https://mirrors.sustech.edu.cn/cdnjs/ajax/libs/html-to-image/1.11.13/html-to-image.min.js');
  }
  if (!window.htmlToImage) return dnotify('html-to-image 加载失败', 3000);
  dnotify('正在生成图片...');
  const color = isJpg ? (bg || '#fff') : bg;
  const canvas = await window.htmlToImage.toCanvas(el, { pixelRatio: ratio, backgroundColor: color });
  const out = padCanvas(canvas, pad, ratio, color);
  saveImage(out.toDataURL(isJpg ? 'image/jpeg' : 'image/png', quality), el === document.body ? 'page' : 'element', ext, ratio);
}

/******** 用 html2canvas 截取元素并下载 ******/
async function imgByHtml2canvas(el, scale, isJpg, ext, bg, quality, pad) {
  if (!(await ensureHtml2canvas())) return dnotify('html2canvas 加载失败，请稍后重试', 3000);
  dnotify('正在生成图片...');
  const canvas = await window.html2canvas(el, { scale, useCORS: true, backgroundColor: bg });
  const out = padCanvas(canvas, pad, scale, isJpg ? (bg || '#fff') : bg);
  saveImage(out.toDataURL(isJpg ? 'image/jpeg' : 'image/png', quality), el === document.body ? 'page' : 'element', ext, scale);
}

/******** 从元素向上找可滚动祖先，找不到退回整页滚动 ******/
function findScrollParent(el) {
  for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
    if (/(auto|scroll|overlay)/.test(getComputedStyle(p).overflowY) && p.scrollHeight - p.clientHeight > 2) return p
  }
  const doc = document.scrollingElement || document.documentElement
  return doc.scrollHeight - innerHeight > 2 ? doc : null
}

/******** 滚动拼接：滚动容器逐屏截图，按目标元素裁剪后拼成整图（适合虚拟列表/长文档） ******/
async function imgByScrollStitch(el, scale, isJpg, ext, bg, quality, pad) {
  const scrollEl = findScrollParent(el)
  if (!scrollEl) return dnotify('没找到可滚动容器，换 1 或 2 试试', 3000)
  if (!(await ensureHtml2canvas())) return dnotify('html2canvas 加载失败，请稍后重试', 3000)

  const rect0 = el.getBoundingClientRect()
  const sr0 = scrollEl.getBoundingClientRect()
  const PAD = 2 // 左右各多截 2px，避免表格左右边框被裁掉
  const elW = Math.max(1, el.offsetWidth || Math.round(rect0.width))
  const cropX = Math.max(0, Math.floor(rect0.left - sr0.left - PAD))
  const width = Math.max(1, Math.min(elW + PAD * 2, scrollEl.clientWidth - cropX))
  const startOffset = scrollEl.scrollTop + rect0.top - sr0.top // 目标元素在滚动内容里的起始位置
  // 虚拟列表里目标元素自身可能只撑起已渲染部分，用滚动容器的总高度兜底
  const totalH = Math.max(1, el.offsetHeight, el.scrollHeight, scrollEl.scrollHeight - startOffset)
  const savedTop = scrollEl.scrollTop
  const MAX_SIDE = 16384, MAX_AREA = 64 * 1024 * 1024
  const fit = Math.min(scale, MAX_SIDE / width, MAX_SIDE / totalH, Math.sqrt(MAX_AREA / (width * totalH)))
  if (fit < scale) scale = fit // 内容过长时自动降倍数，进度提示里会显示实际倍数

  // 隐藏 fixed/sticky 元素，避免每屏重复出现；虚拟列表会动态补节点，所以每屏都扫一遍新节点（结束后还原）
  const hidden = [], seen = new Set()
  const hideSticky = () => {
    scrollEl.querySelectorAll('*').forEach(n => {
      if (seen.has(n)) return
      seen.add(n)
      const pos = getComputedStyle(n).position
      if (pos === 'fixed' || pos === 'sticky') { hidden.push([n, n.style.visibility]); n.style.visibility = 'hidden' }
    })
  }

  const canvas = Object.assign(document.createElement('canvas'), { width: Math.round(width * scale), height: Math.round(totalH * scale) })
  const ctx = canvas.getContext('2d')
  if (bg) {
    ctx.fillStyle = bg
    ctx.fillRect(0, 0, canvas.width, canvas.height)
  }
  const step = Math.max(1, scrollEl.clientHeight)
  const total = Math.ceil(totalH / step)
  try {
    for (let drawn = 0, i = 0; drawn < totalH; drawn += step, i++) {
      scrollEl.scrollTop = startOffset + drawn
      dnotify('正在滚动拼接... ' + (i + 1) + '/' + total + ' (' + scale.toFixed(2) + 'x, ' + width + 'x' + totalH + ')', 600000)
      // 两帧 + 延时，给虚拟列表补渲染和图片懒加载留时间
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 250))))
      const top = scrollEl.scrollTop // 按实际滚动位置计算，避免吸底/惯性错位
      const rStart = Math.max(startOffset, top)
      const rEnd = Math.min(startOffset + totalH, top + step)
      if (rEnd - rStart <= 0) continue
      hideSticky()
      const shot = await window.html2canvas(scrollEl, {
        scale, x: cropX, y: rStart - top, width, height: rEnd - rStart, useCORS: true, backgroundColor: bg,
      })
      ctx.drawImage(shot, 0, Math.round((rStart - startOffset) * scale))
      shot.width = shot.height = 0 // 及时释放分片画布内存
    }
    const out = padCanvas(canvas, pad, scale, isJpg ? (bg || '#fff') : bg)
    saveImage(out.toDataURL(isJpg ? 'image/jpeg' : 'image/png', quality), el === document.body ? 'page' : 'element', ext, scale)
  } finally {
    scrollEl.scrollTop = savedTop
    hidden.forEach(([n, v]) => (n.style.visibility = v))
  }
}

/******** 截图入口：选择器留空截整页，参数用极简弹框一次问完 ******/
async function shotToImg() {
  const vals = await promptMulti([
    { key: 'selector', label: '选择器', desc: '留空截整页', val: getStorage('imgSelector') || '' },
    { key: 'fmt', label: '格式', desc: 'png / jpg', val: 'png' },
    { key: 'ratio', label: '倍数', type: 'number', desc: '默认 1，越大越清晰', val: 1 },
    { key: 'quality', label: '质量', type: 'number', desc: '0~1，仅 jpg 生效', val: 0.92 },
    { key: 'pad', label: '边距', type: 'number', desc: '四周留白 px(按倍数缩放)', val: Number(getStorage('imgPad')) || 0 },
    { key: 'engine', label: '引擎', type: 'number', desc: '1 html-to-image / 2 html2canvas / 3 滚动拼接', val: 2 },
    { key: 'whiteBg', label: '白色背景', type: 'number', desc: '1 白底 / 0 透明(仅 png 生效)', val: 1 },
  ]);
  if (!vals) return;
  const selector = String(vals.selector || '').trim();
  let el = document.body;
  if (selector) {
    try {
      el = $q(selector);
    } catch (e) {
      return dnotify('选择器格式错误: ' + e.message, 3000);
    }
    if (!el) return dnotify('未找到匹配元素: ' + selector, 3000);
    setStorage('imgSelector', selector);
  }
  const isJpg = /^(2|jpe?g)$/i.test(String(vals.fmt).trim());
  const ext = isJpg ? 'jpg' : 'png';
  const scale = vals.ratio > 0 ? vals.ratio : 1;
  const quality = vals.quality > 0 && vals.quality <= 1 ? vals.quality : 0.92;
  const pad = vals.pad > 0 ? vals.pad : 0;
  setStorage('imgPad', pad);
  // jpg 必须有底色；png 按选项决定白底还是透明
  const bg = isJpg || vals.whiteBg !== 0 ? '#fff' : null;
  try {
    if (vals.engine === 1) await imgByHtmlToImage(el, scale, isJpg, ext, bg, quality, pad);
    else if (vals.engine === 3) await imgByScrollStitch(el, scale, isJpg, ext, bg, quality, pad);
    else await imgByHtml2canvas(el, scale, isJpg, ext, bg, quality, pad);
  } catch (err) {
    console.error('截图失败:', err);
    dnotify('生成图片失败: ' + (err && err.message ? err.message : err), 3000);
  }
}

/******** 点击元素查看选择器，可切换父/子级后复制（Esc 退出） ******/
function pickElement() {
  if (!window.whats) return dnotify('whats-element 未加载', 2000)
  if (window.pickElementing) return dnotify('已在查找元素模式，按 Esc 退出', 2000)
  window.pickElementing = true
  document.getElementById('whats-element-tip-container')?.remove()
  document.querySelectorAll('.whats-element-active').forEach(el => el.classList.remove('whats-element-active'))

  let curEl = null, stack = []

  const box = Object.assign(document.createElement('div'), {
    id: 'pick-element-box',
    style: 'position:fixed;z-index:2147483645;pointer-events:none;border:2px dashed #ff4d4f;background:rgba(255,77,79,.08);box-sizing:border-box;display:none;',
  })

  const btnStyle = 'padding:2px 6px;border:1px solid #ddd;border-radius:4px;background:#f7f7f7;cursor:pointer;font-size:12px;line-height:1.6;color:#333;'
  const bar = Object.assign(document.createElement('div'), {
    id: 'pick-element-bar',
    style: 'position:fixed;z-index:2147483647;display:none;gap:4px;padding:4px;border-radius:6px;background:#fff;box-shadow:0 2px 10px rgba(0,0,0,.2);',
  })
  bar.innerHTML = html(`<span data-label style="max-width:50vw;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#333;font-size:12px;"></span>` +
    `<span data-size style="flex:none;color:#888;font-size:12px;white-space:nowrap;"></span>` +
    `<span data-scroll style="display:none;flex:none;padding:0 4px;border-radius:3px;background:#ff4d4f;color:#fff;font-size:11px;line-height:16px;"></span>` +
    [['up', '↑ 父级'], ['down', '↓ 子级'], ['copy', '复制'], ['close', '✕']]
      .map(([act, text]) => `<button data-act="${act}" style="${btnStyle}">${text}</button>`).join(''))
  bar.onmousedown = e => e.preventDefault()
  bar.onclick = e => {
    const act = e.target.dataset.act
    if (act === 'up') move('up')
    else if (act === 'down') move('down')
    else if (act === 'copy') copyAndExit()
    else if (act === 'close') cleanup()
  }
  document.body.append(box, bar)

  const selectorOf = el => { try { return whats.getUniqueId(el, true).wid.replace(/\.whats-element-active\b/g, '') } catch (err) { return '' } }

  function drawBox(el) {
    const r = el.getBoundingClientRect()
    Object.assign(box.style, { display: 'block', left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' })
    return r
  }

  function placeBar(r) {
    const h = bar.offsetHeight, w = bar.offsetWidth
    let y = r.bottom + 6
    if (y + h > innerHeight - 8) y = Math.max(8, r.top - h - 6)
    bar.style.left = Math.max(8, Math.min(r.left, innerWidth - w - 8)) + 'px'
    bar.style.top = y + 'px'
  }

  function paint(el) {
    curEl = el
    const r = drawBox(el)
    bar.querySelector('[data-label]').textContent = selectorOf(el) || el.tagName.toLowerCase()
    bar.querySelector('[data-size]').textContent = Math.round(r.width) + ' × ' + Math.round(r.height)
    markScrollable(el)
    bar.style.display = 'flex'
    placeBar(r)
  }

  function markScrollable(el) {
    const badge = bar.querySelector('[data-scroll]')
    const st = getComputedStyle(el)
    const scrollY = /(auto|scroll|overlay)/.test(st.overflowY) && el.scrollHeight - el.clientHeight > 2
    const scrollX = /(auto|scroll|overlay)/.test(st.overflowX) && el.scrollWidth - el.clientWidth > 2
    // body/html 自身不滚动，但整页内容可能在 window 上滚动
    const page = (el === document.body || el === document.documentElement) && document.scrollingElement
      && document.scrollingElement.scrollHeight - innerHeight > 2
    if (!scrollX && !scrollY && !page) return badge.style.display = 'none'
    badge.style.display = 'inline-block'
    badge.textContent = '可滚动 ' + (scrollX && scrollY ? '↔↕' : scrollY || page ? '↕' : '↔')
    badge.title = page
      ? '整页滚动 ' + document.scrollingElement.scrollWidth + 'x' + document.scrollingElement.scrollHeight + ' / 可视 ' + innerWidth + 'x' + innerHeight
      : '内容区 ' + el.scrollWidth + 'x' + el.scrollHeight + ' / 可视 ' + el.clientWidth + 'x' + el.clientHeight
  }

  function move(dir) {
    if (!curEl) return
    if (dir === 'up') {
      const parent = curEl.parentElement
      if (!parent) return
      stack.push(curEl)
      paint(parent)
    } else {
      const child = stack.pop() || curEl.firstElementChild
      if (child) paint(child)
    }
  }

  function copyAndExit() {
    if (!curEl) return cleanup()
    const sel = selectorOf(curEl)
    if (sel) { $copy(sel); dnotify('已复制选择器: ' + sel, 3000) }
    cleanup()
  }

  function onClick(e) {
    const t = e.target
    if (!(t instanceof Element)) return
    if (t.closest('.dhjz_r_b')) { e.stopPropagation(); e.stopImmediatePropagation(); return cleanup() }
    if (t.closest('#pick-element-bar')) return
    e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation()
    stack = []
    paint(t)
    dnotify('↑/↓ 切换父/子级，Enter 或点“复制”确认，Esc 退出', 3000)
  }

  function onKey(e) {
    if (e.key === 'Escape') { cleanup(); return dnotify('已退出查找元素') }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault()
      move(e.key === 'ArrowUp' ? 'up' : 'down')
    } else if (e.key === 'Enter') {
      e.preventDefault()
      copyAndExit()
    }
  }

  function onScroll() { if (curEl) placeBar(drawBox(curEl)) }

  const events = [['click', onClick], ['keydown', onKey], ['scroll', onScroll]]

  function cleanup() {
    window.pickElementing = false
    events.forEach(([type, fn]) => document.removeEventListener(type, fn, true))
    box.remove()
    bar.remove()
  }

  events.forEach(([type, fn]) => document.addEventListener(type, fn, true))
  dnotify('点击页面元素开始查找，Esc 退出', 3000)
}

/****** 解除文本限制 *****/

function canCopy() {
  function t(e) {
    e.stopPropagation(), e.stopImmediatePropagation && e.stopImmediatePropagation()
  }
  document.querySelectorAll("*").forEach(e => {
      "none" === window.getComputedStyle(e, null).getPropertyValue("user-select") && e.style.setProperty("user-select", "text", "important")
  }), ["copy", "cut", "contextmenu", "selectstart", "mousedown", "mouseup", "mousemove", "keydown", "keypress", "keyup"].forEach(function (e) {
      document.documentElement.addEventListener(e, t, {capture: !0})
  }), alert("解除限制成功啦！")
}

/************* shift+单击复制文本, 双击复制链接 start *******/
window.prevClickTime = Date.now()
window.copyTimer = null
document.addEventListener("click", handleClickCopy)

function handleClickCopy(e){
  e = e || event || window.event;
  if(e.shiftKey){
    e.preventDefault();
    e.stopPropagation();
    setStorage('lhref', window.location.href)
    if (Date.now() - prevClickTime < 300) { //双击
      clearTimeout(copyTimer)
      copyTimer = setTimeout(() => {
        console.log('双击....', e)
        let txt = e.target.href || e.target.parentNode.href || e.target.parentNode.parentNode.href || e.target.innerText ||  e.target.value
        if (txt) {
          $copy(txt) && dnotify('双击复制成功: ' + txt)
        }
      }, 300)
    } else { //单击
      window.prevClickTime = Date.now()
      copyTimer = setTimeout(() => {
        console.log('单击....', e, e.target.parentNode.parentNode)
        let txt = e.target.innerText || e.target.value  // e.target.name ||
        if (e.target.className.includes('input-number') && e.target.parentNode.parentNode.getAttribute('name')) txt = e.target.parentNode.parentNode.getAttribute('name')
        if (txt && txt.length < 200) {
          $copy(txt) && dnotify('复制成功: ' + txt)
        }
        if (!document.body.contains(e.target)) window.history.go(-1)
      }, 500)
    }
    return false;
  }
  if(e.ctrlKey){
    console.log(e.target)
    window.currTarget = e.target
    const bg = e.target.style.backgroundImage
    const url = e.target.nodeName == 'IMG' ? e.target.src : (bg.includes('url') ? bg.split('"')[1] : '')
    if (url) window.open(url, '_blank')
  }
}

/******** 写入剪贴板：优先 Clipboard API，失败回退 execCommand ******/
function $copy(text) {
  let ok = false;
  const onCopy = e => {
    e.clipboardData.setData('text/plain', text);
    e.preventDefault();
    e.stopImmediatePropagation();  // 抢在网站自己的 copy 监听前面，防止它改数据
    ok = true;
  };
  const ta = Object.assign(document.createElement('textarea'), { value: text, style: 'position:fixed;left:-9999px;opacity:0' });
  document.body.appendChild(ta);
  ta.select();
  document.addEventListener('copy', onCopy, true);   // capture 阶段，抢在最前
  try { document.execCommand('copy'); } catch(_) {}
  document.removeEventListener('copy', onCopy, true);
  ta.remove();
  if (!ok) console.warn('$copy 复制失败：execCommand 未触发 copy 事件');
  return ok;
}

/************* shift+单击复制文本, 双击复制链接 end *******/

window.axiosd = function(e){var t=arguments[0];return"string"==typeof e?(e=arguments[1]||{}).url=t:e=e||{},e.method=e.method?e.method:e.type,e.method?e.method=e.method.toLowerCase():e.method="get",new Promise((function(t,o){var n=e.url?e.url:"",a=e.method?e.method:"get",d=e.data?e.data:{},r=new XMLHttpRequest;r.open(a,n,!0),r.onreadystatechange=function(){r.status>=200&&r.status<=300&&4===r.readyState&&t(r.responseText)},e.cancelToken&&e.cancelToken.promise.then((function(e){r&&(r.abort(),o(e),r=null)})),r.send(d)}))}

/************* alt+i 为页面录制快捷键点击元素 start *******/

!function(c,e){var q=c.document,t="whats-element",s=t+"-tip-container",u=t+"-tip-delete",f=t+"-copy",y=t+"-unique-container",h=t+"-unique-id",E=function(e){this.options=Object.assign({},{draw:!0,simpleId:!0},e),this.lastClick=q.body;var t=this;q.addEventListener("mousedown",function(e){t.lastClick=e.target,t.focusedElement!==t.lastClick&&C.clean()})},C=E.prototype;function m(){q.querySelectorAll("."+t+"-active").forEach(function(e){e.classList.remove(t+"-active")})}function g(e,t){var n=q.createElement(e||"div");return t&&(n.id=t),n}C.getUniqueId=function(e,t){if(!((e=e||this.lastClick)instanceof HTMLElement))return console.error("invalid input,not a HTML element"),null;var n={wid:"",type:""},i=e.id,o=e.name,r=e.tagName.toLowerCase(),a=e.type?e.type.toLowerCase():"",l="",d=e.classList||[];if(d.forEach(function(e){l+="."+e}),"body"!==r&&"html"!==r||(n.wid=r,n.type=r),i&&q.getElementById(i)===e){var p=new RegExp("^[a-zA-Z]+");!t&&this.options.simpleId?n.wid=i:p.test(i)&&(n.wid=r+"#"+i),n.type="document.getElementById()"}if(!n.wid&&o&&q.getElementsByName(o)[0]===e&&(n.wid=o,n.type="document.getElementsByName()"),!n.wid&&l&&q.querySelector(r+l)===e){n.wid=r+l,n.type="document.querySelector()";var c=d.length;if(2<c){for(var s=1,u=[];Math.pow(2,s)<c;)u.push(Math.pow(2,s)),s++;u.push(c);for(var f=0;f<u.length;f++)u[f]}}if("radio"===a){var y=r+"[value='"+e.value+"']";o&&(y+="[name='"+o+"']"),q.querySelector(y)===e&&(n.wid=y,n.type="document.querySelector()")}if(!n.wid){y=r;y=l?y+l:y,y=o?y+"[name='"+o+"']":y,C.getTarget(y)===e&&(n.wid=y,n.type="document.querySelector()")}if(!n.wid){y=r;y=l?y+l:y;var h=q.querySelectorAll(y);if(h&&0<h.length){for(var m=null,g=0;g<h.length;g++)if(e===h[g]){m=g+1;break}m&&(y=y+":nth-child("+m+")",q.querySelector(y)===e&&(n.wid=y,n.type="document.querySelector()"))}}if(!n.wid){if(!e.parentNode)return;var w=E.prototype.getUniqueId(e.parentNode,!0),x=w?w.wid:"";if(!x)return{wid:"",type:"NO_LOCATION"};var v=r;l&&(v+=l);y=x+">"+v;if(1<q.querySelectorAll(y).length){m=y=null;for(var b=0;b<e.parentNode.children.length;b++)if(e.parentNode.children[b]===e){m=b+1;break}if(1<=m)y=x+">"+v+":nth-child("+m+")",q.querySelector(y)!=e&&(y=null)}n.wid=y,n.type="document.querySelector()"}return this.focusedElement=C.getTarget(n.wid),!t&&this.options.draw&&E.prototype.draw(n),n},C.getTarget=function(e){return q.getElementById(e)||q.getElementsByName(e)[0]||q.querySelector(e)},C.draw=function(e){var t=C.getTarget(e.wid);if(t){var n=q.getElementById(s)?q.getElementById(s):g("aside",s);n.innerHTML="",n.addEventListener("mousedown",function(e){e.stopPropagation()});var i=g("div",u);i.innerText="x",i.onclick=function(e){e.stopPropagation(),E.prototype.clean()},n.appendChild(i);var o=g("div",y),r=g("input",h);r.readOnly=!0,r.className=e.type,r.value=e.wid;var a=g("div",f);a.setAttribute("query-type",e.type),a.innerText="复制",a.onclick=function(){r.select(),q.execCommand("Copy")},o.appendChild(r),o.appendChild(a),n.appendChild(o);var l=t.getBoundingClientRect().top+t.offsetHeight,d=t.getBoundingClientRect().left+c.screenX,p=d<100?d:d-(240|n.offsetWidth)/2+t.offsetWidth/2-q.body.getBoundingClientRect().left;n.style.left=p+"px",n.style.top=l+c.scrollY+10+"px",q.body.appendChild(n),m(),t.classList.add("whats-element-active")}else console.error("no this element:"+e.wid)},C.clean=function(){m();var e=q.getElementById(s);e&&(e.outerHTML="")},null!=c&&(c.whatsElement=E,c.whats=new E),null==c&&(this.whatsElement=E),"undefined"!=typeof module&&module.exports&&(module.exports=E),"function"==typeof define&&define(function(){return E});var n=g("style");n.innerText="#whats-element-tip-container{position:absolute;color:#8ed3fb;font-size:14px;z-index:1000;background-color:rgba(255, 255, 255,0.9);box-sizing:border-box;box-shadow:rgba(0, 0, 0, 0.2) 0px 1px 10px 3px;padding: 10px 20px;border-radius: 36px;}#whats-element-tip-delete{cursor:pointer;position:absolute;top:-10px;width:20px;height: 20px;left:calc(50% - 8px);text-align:center;clip-path: polygon(50% 0,100% 50%,50% 100%,0 50%);background:#fff;}#whats-element-tip-delete:hover{background:#fffbf0}#whats-element-unique-container{display:flex;justify-content:space-around;}#whats-element-unique-id{border:1px solid #d1d5da;box-shadow:inset 0 1px 2px rgba(27,31,35,0.075);text-indent:10px;}#whats-element-copy{background:aliceblue;cursor: pointer;}#whats-element-copy::after{position:absolute;z-index:1000000;padding: 0.1em 0.75em;color: #fff;text-align:center;text-shadow:none;text-transform:none;content:attr(query-type);background: #a88462;border-radius: 3px;opacity: 0;transition:all .5s}#whats-element-copy:hover:after{display:inline-block;opacity: 1;}.whats-element-active{outline:red 1px dashed !important}",q.head.appendChild(n)}(window);
window.keyCodes={65:"A",66:"B",67:"C",68:"D",69:"E",70:"F",71:"G",72:"H",73:"I",74:"J",75:"K",76:"L",77:"M",78:"N",79:"O",80:"P",81:"Q",82:"R",83:"S",84:"T",85:"U",86:"V",87:"W",88:"X",89:"Y",90:"Z",48:"0",49:"1",50:"2",51:"3",52:"4",53:"5",54:"6",55:"7",56:"8",57:"9",96:"num0",97:"num1",98:"num2",99:"num3",100:"num4",101:"num5",102:"num6",103:"num7",104:"num8",105:"num9",106:"*",107:"+",108:"Enter",109:"-",110:".",111:"/",112:"F1",113:"F2",114:"F3",115:"F4",116:"F5",117:"F6",118:"F7",119:"F8",120:"F9",121:"F10",122:"F11",123:"F12",8:"BackSpace",9:"Tab",12:"Clear",13:"Enter",16:"Shift",17:"Control",18:"Alt",20:"Cape Lock",27:"Esc",32:"Spacebar",33:"Page Up",34:"Page Down",35:"End",36:"Home",37:"Left Arrow",38:"Up Arrow",39:"Right Arrow",40:"Dw Arrow",45:"Insert",46:"Delete",144:"Num Lock",186:";:",187:"=+",188:",<",189:"#NAME?",190:".>",191:"/?",192:"`~",219:"[{",220:"|",221:"]}",222:'"'};

var whats = new whatsElement();
window.isSetKey = false;
window.findDom = false
window.nowKey = 0;
window.nowEle = null;
window.keyfuns = getStorage('keyfuns') ? JSON.parse(getStorage('keyfuns')) : {};

document.addEventListener("keydown",keyDownHandle)

/******** 全局快捷键：ctrl+s 发布、alt+i 录制、alt+del 清空、alt+F 查找元素、alt+shift+S 元素截图、alt+shift+Q 查元素 ******/
function keyDownHandle(e) {
  e = e || event || window.event
  const currKey = e.keyCode || e.which || e.charCode

  if (currKey === 83 && (e.ctrlKey || e.metaKey)) { // ctrl + s
    e.preventDefault()
    if ($q('#pub_button')) $q('#pub_button').click()
    return false
  }

  if (window.isSetKey) {
    window.nowKey = currKey
    dnotify('您按下了按键:' + keyCodes[currKey], 800)
  } else if (window.keyfuns[currKey] && e.altKey && !e.shiftKey) {
    e.preventDefault()
    whats.getTarget(window.keyfuns[currKey]).click()
    return false
  }

  if (!window.isSetKey && e.altKey && e.shiftKey) { // alt+shift 固定快捷键
    if (currKey === 83) { e.preventDefault(); shotToImg(); return false } // alt+shift+S 截图
    if (currKey === 81) { e.preventDefault(); pickElement(); return false } // alt+shift+Q 查元素
  }

  if (currKey == 73 && e.altKey) { // alt + i
    e.preventDefault()
    window.isSetKey = true
    dnotify('开始设置按键, 请按下 alt 组合键')
    document.addEventListener('click', handleDocClick)
    return false
  }

  if (currKey == 46 && e.altKey) { // alt + del
    e.preventDefault()
    window.keyfuns = {}
    delStorage('keyfuns')
    dnotify('已删除所有快捷方式...')
    return false
  }

  if (currKey == 70 && e.altKey) { // alt + F
    e.preventDefault()
    dnotify('请点击你要查找的元素...')
    window.findDom = true
    document.addEventListener('click', handleDocClick)
    return false
  }
}

/******** 录制快捷键时，点击元素后保存该快捷键 ******/
function handleDocClick(e) {
  e.preventDefault();
  e.stopPropagation()
  console.log(e, e.target)
  let result = whats.getUniqueId(e.target, true)
  if (result) result.wid = result.wid.replace(/\.whats-element-active\b/g, '')
  console.log(result)
  if (window.nowKey) {
    window.keyfuns[window.nowKey] = result.wid
    dnotify('设置了按键 alt +' + keyCodes[window.nowKey] + ', 映射点击元素id: ' + e.target.id + ', className: ' + e.target.className + ', text:' + e.target.innerText, 4000)
    window.isSetKey = false;
    window.nowKey = 0;
    window.nowEle = null;
    setStorage('keyfuns', JSON.stringify(window.keyfuns))
    document.removeEventListener('click', handleDocClick)
  }
  if (window.findDom) {
    window.findDom = false
    window.currDom = e.target
    $copy(e.target.value || e.target.innerText)
    console.warn(`currDom: document.querySelector('${result.wid}')  value: ${e.target.value || e.target.innerText}`)
    dnotify('currDom 复制了元素值：  ' + (e.target.value || e.target.innerText), 5000)
    document.removeEventListener('click', handleDocClick)
  }
  return false;
}

/************* alt+i 为页面录制快捷键点击元素 end *******/

window.dnotifyTimer = null
let dnotifyEl = null

/******** 右上角轻提示，自动消失 ******/
function dnotify(txt, time) {
  clearTimeout(dnotifyTimer)
  if (!dnotifyEl || !dnotifyEl.isConnected) {
    dnotifyEl = Object.assign(document.createElement('div'), {
      id: 'dnotify',
      style: `display: flex; min-width: 330px;max-width: 40%; padding: 12px 16px 12px 16px; border-radius: 8px; box-sizing: border-box; border: 1px solid #ebeef5; position: fixed; background-color: #fff;top:16px;right:16px;z-index: 9999999;
    box-shadow: 0 2px 12px 0 rgba(0,0,0,.1);  transition: opacity .3s,transform .3s,left .3s,right .3s,top .4s,bottom .3s;  overflow: hidden;font-size: 14px;line-height: 1.4;text-align: center;justify-content: center;color:#333;`,
    })
    document.body.append(dnotifyEl)
  }
  dnotifyEl.innerHTML = html(txt)
  dnotifyEl.style.display = 'block'
  dnotifyTimer = setTimeout(() => { dnotifyEl.style.display = 'none' }, time || 1500)
}

function setStorage(key, value) { window.localStorage.setItem(key, value) }
function getStorage(key) { return window.localStorage.getItem(key) }
function delStorage(key) { return window.localStorage.removeItem(key) }

/******** 动态加载外部脚本，已加载过则直接返回全局变量 ******/
function loadScript(url, globalName) {
  return new Promise((resolve, reject) => {
    if (!url) return reject(url)
    // 已经加载过改js
    if (globalName && window[globalName]) {
      console.log(globalName + ' 已经被加载过')
      return resolve(window[globalName])
    }
    (document.head || document.body).appendChild(Object.assign(document.createElement('script'), {
      type: 'text/javascript',
      onload: () => resolve(globalName && window[globalName]),
      onerror: reject,
      src: ttUrl(url),
    }))
  })
}

/******** 页面内按需安装 npm 包：npmi('vue@2') / npm.vue2 ******/
(function () {
  window.npm = new Proxy({}, {
    get(target, key) {
      if (key == 'base64') key = 'js-base64'
      if(!key.includes('@') && !key.includes('64') && /\d$/.test(key)) key = key.replace(/(\d+)/, (a) => '@' + a) // 补加@ 1: 匹配到的字符串 2: 匹配的子字符串.... 3: 位置
      if (key) return window.npmInstall(key)
    }
  })
  const handleUrl = async (url) => { // 特殊处理url
    let _url = url.replace('element-ui', 'element').replace('element', 'element-ui')
    if (_url.includes('element')) {
      if (!window.Vue) await jsdelivr('vue@2')
      injectLink(_url + '/lib/theme-chalk/index.css')
    }
    return _url
  }
  window.npmInstall = (originName) => {
    let name = originName.trim()
    if (!name) return
    if (name == 'base64') name = 'js-base64'
    if (/^https?:\/\//.test(name)) return injectScript(name)
    return jsdelivr(name)
  }
  window.npmi = window.npmInstall
  console.log("%c now can use `npmi('vue@2')` or npm.vue2 or npm['vue@2'] to install js...", 'background: #409EFF;color:#fff;padding:4px;font-size:14px;')
  window.clg = console.log
  // 在页面中插入<script />标签
  const injectScript = (url) => new Promise(async (resolve) => {
    url = await handleUrl(url)
    const script = Object.assign(document.createElement('script'), {
      onload: () => resolve(console.log(' 安装成功。', url)),
      onerror: () => {
        if (url.includes('jsdelivr.net')) injectScript(url.replace('https://cdn.jsdelivr.net/npm', 'https://unpkg.com')) && console.log('unpkg.com to loading...');
        resolve(console.log(' 安装失败。', url))
      },
      src: ttUrl(url),
    })
    document.body.appendChild(script)
  })
  const injectLink = (url) => document.head.appendChild(Object.assign(document.createElement('link'), {
    rel: 'stylesheet',
    href: url,
    onload: () => console.log(' css 安装成功。', url),
    onerror: () => console.log(' css 安装失败。', url),
  }))
  const jsdelivr = async (name) => (await injectScript(`https://cdn.jsdelivr.net/npm/${name}`))
  const cdnjs = async (name) => {
    const searchPromise = await fetch(`https://api.cdnjs.com/libraries?search=${name}`,{ referrerPolicy: 'no-referrer' })
    const { results, total } = await searchPromise.json()
    if (total === 0) return console.error('Sorry, ', name, ' not found, please try another keyword.')
    // 取结果中最相关的一条
    const { name: exactName, latest: url } = results[0]
    if (name !== exactName) console.log(name, ' not found, import ', exactName, ' instead.')
    injectScript(url)
  }
})()

/******** 把 SVG（选择器或字符串）转成图片并下载 ******/
window.svgToImg = function(selector, w, h, x, y) {
  const svgDom = (selector.includes('xmlns=') || selector.includes('version=') || selector.includes('</svg'))
    ? Object.assign(document.createElement('div'), { innerHTML: html(selector) }).firstChild
    : $q(selector)
  var svgXml = svgDom.innerHTML;
  svgXml = svgXml.replace(/[ ]cx=".*?"/ig, ` cx="${x}"`).replace(/[ ]x=".*?"/ig, ` x="${x}"`).replace(/[ ]cy=".*?"/ig, ` cy="${y}"`).replace(/[ ]y=".*?"/ig, ` y="${y}"`)
  const viewBox = svgDom.getAttribute('viewBox') || `0 0 ${w} ${h}`
  svgXml = '<?xml version="1.0" encoding="utf-8"?>\n' +
    '<!-- created with bpmn-js / http://bpmn.io -->\n' +
    '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\n' +
    '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ' +
    'width="' + w + '" height="' + h + '" ' +
    'viewBox="' + viewBox + '" version="1.1">' +
    svgXml +
    '</svg>'
  console.log(svgXml)
  const img = Object.assign(new Image(), { src: 'data:image/svg+xml;base64,' + utf8ToBase64(svgXml) }); //给图片对象写入base64编码的svg流
  document.body.append(img)
  img.onload = () => {
      // 1.创建canvas
      const canvas = Object.assign(document.createElement('canvas'), { width: img.width, height: img.height });
      const context = canvas.getContext("2d");
      // 2.根据base64格式的svg生成canvas
      context.drawImage(img, 0, 0);
      // 3.将canvas转字符串（按指定好的图片格式）
      var canvasData = canvas.toDataURL("image/" + 'png');
      console.log(canvasData)
      // 4-6.创建图片并下载
      const img2 = Object.assign(document.createElement('img'), { src: canvasData });
      img2.onload = () => downloadUrl(img2.src, 'download.png');
  };
}

/******** 保存 Blob 为文件（内部生成并释放 ObjectURL） ******/
window.saveAss = (blob, name) => {
  const href = URL.createObjectURL(blob)
  downloadUrl(href, name)
  URL.revokeObjectURL(href)
}

/******** 把文本保存为 .txt 文件 ******/
window.saveText = (text, name) => window.saveAss(new Blob([text], {type: "text/plain;charset=utf-8"}), name || (Date.now() + '.txt'))

setTimeout(() => window.axios || npmi('axios'), 1500)

// 挂到所有可能的 Promise 上（比如 iframe 场景）

/******** 兼容旧环境的 Promise.withResolvers 补丁 ******/
;(function () {
  if (typeof Promise === 'undefined') return;
  const withResolvers = () => {
    let resolve, reject
    const promise = new Promise((res, rej) => { resolve = res; reject = rej })
    return { promise, resolve, reject }
  }
  if (typeof Promise.withResolvers !== 'function') {
    try {
      Object.defineProperty(Promise, 'withResolvers', {
        value: withResolvers,
        writable: true,
        configurable: true,
        enumerable: false,
      });
    } catch (e) {
      // 某些环境不允许 defineProperty，降级为直接赋值
      Promise.withResolvers = withResolvers;
    }
  }
})();

/***************** 极简弹框  ******************/
const pmcss = `.pm{border:0;border-radius:10px;padding:16px 20px;margin: auto;width:min(400px,90vw);font:13px/1.4 system-ui;color:#333;background:#fff}.pm::backdrop{background:#0006}.pm form,.pm label{display:grid;gap:12px}.pm label{gap:4px}.pm .d{color:#888;font-size:12px;margin-left:4px}.pm input,.pm button{height:28px;border:1px solid #ddd;border-radius:6px;font:inherit}.pm input{padding:0 8px;outline: none;}.pm .b{display:flex;justify-content:end;gap:8px;margin-top:4px}.pm button{padding:0 12px;background:#fff;cursor:pointer}.pm [value=ok]{border:0;background:#38f;color:#fff}`;
function promptMulti(fields, opt = {}) {
  if (!document.getElementById('pms')) document.head.append(Object.assign(document.createElement('style'), { id: 'pms', textContent: pmcss }))
  promptMulti.d?.close();
  const d = promptMulti.d = Object.assign(document.createElement('dialog'), { className: 'pm' });
  d.innerHTML = h`<form method="dialog" novalidate>${fields.map(f => `
    <label>
      <div>${f.label || f.key}<span class="d">${f.required ? '[必填] ' : ''}${f.desc || ''}</span></div>
      <input name="${f.key}" type="${f.type || 'text'}" value="${String(f.val ?? '').replace(/"/g, '&quot;')}" placeholder="${f.placeholder || ''}">
    </label>`).join('')}
    <div class="b"><button value="c">${opt.cancel || '取消'}</button><button value="ok">${opt.ok || '确定'}</button></div>
  </form>`;
  document.body.append(d);
  return new Promise((reso, rej) => {
    d.onsubmit = e => {
      if (e.submitter?.value !== 'ok') return; // 取消按钮直接走原生 dialog 关闭
      e.preventDefault();
      const vals = {};
      for (const f of fields) {
        const i = e.target.elements[f.key], v = f.type === 'number' && i.value ? +i.value : i.value;
        const msg = f.required && !i.value.trim() ? `${f.label || f.key}不能为空` : f.validate?.(v, vals);
        if (msg) { rej(new Error(msg)); return d.close(); }
        vals[f.key] = v;
      }
      reso(vals); d.close();
    };
    d.onclose = () => { promptMulti.d = null; d.remove(); reso(null); }; d.showModal();
  });
}
