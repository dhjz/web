/* PDF 工作台 · 任务式交互外壳 */
(function () {
  const { createApp, ref, computed, watch, onMounted, onUnmounted } = Vue;
  const C = window.PdfCore;
  const PDFLib = window.PDFLib;
  const degrees = PDFLib.degrees || (v => v);
  const uid = () => Math.random().toString(36).slice(2, 10);
  // 可当作纯文本读取的后缀：文本、配置、标记语言和常见源代码。
  const TEXT_EXTS = ['TXT','TEXT','MD','MARKDOWN','CSV','TSV','LOG','JSON','JSONL','NDJSON','XML','YAML','YML','TOML','INI','CONF','CFG','ENV','PROPERTIES','RST','ADOC','SQL',
    'README','LICENSE','GITIGNORE','MAKEFILE','DOCKERFILE',
    'JS','MJS','CJS','JSX','TS','TSX','VUE','SVELTE','HTML','HTM','CSS','SCSS','SASS','LESS','STYL',
    'PY','PYW','IPYNB','JAVA','KT','KTS','SCALA','GROOVY','C','H','CPP','HPP','CC','HH','CXX','HXX','CS','GO','RS','PHP','RB','PL','PM','SWIFT','M','MM','DART','LUA','R','JL','SH','BASH','ZSH','FISH','PS1','BAT','CMD','VBS','GRADLE','MAKE','MK','DOCKERFILE'];
  const IMAGE_EXTS = ['PNG','JPG','JPEG','GIF','WEBP','BMP'];
  const isTextExt = ext => TEXT_EXTS.includes(String(ext || '').toUpperCase());
  function renameTaskOutput(o, f, tool, oi, total) {
    if (!f) return o;
    const titles = { merge:'合并', split:'拆分', rotate:'旋转', rearrange:'重排', 'add-blank':'插入空白页', 'delete-pages':'删除页面', protect:'加密', unlock:'解密', metadata:'元数据', 'page-numbers':'页码', watermark:'水印', signature:'签名或印章', grayscale:'灰度', 'pdf-to-image':'转图片', 'merge-long-image':'合并长图', 'image-to-pdf':'转PDF', 'long-image-to-pdf':'长图转PDF', 'text-to-pdf':'文本转PDF', 'extract-images':'提取图片', 'pdf-to-text':'转文字', compress:'压缩', repair:'修复' };
    const ext = o.name.split('.').pop();
    const base = (f.name.replace(/\.[^.]+$/, '') || f.name) + '_' + (titles[tool]||tool);
    const seqPad = Math.max(2, String(total).length);
    const suffix = total > 1 ? `-${String(oi+1).padStart(seqPad,'0')}` : '';
    return { ...o, name: `${base}${suffix}.${ext}` };
  }

  // 参数定义：每个工具对应一个设置面板
  // 参数定义：对齐 PaperKnife React 原版各工具的可调参数
  const PASSWORD = { key:'unlockPassword', label:'当前密码（若文件已加密）', type:'password', def:'', placeholder:'留空表示未加密' };
  const PARAMS = {
    merge: [],
    split: [ { key:'splitMode', label:'拆分模式', type:'select', def:'single', options:[{value:'single',label:'单个文档（所选页合并为一个 PDF）'},{value:'individual',label:'多个文件（按页码组分别输出 PDF，打包 ZIP）'}] },
             { key:'pages', label:'页码范围（例：1, 3-5, odd, even, all；用 ; 或 ；分隔可一次生成多个 PDF）', type:'text', def:'', placeholder:'1, 3-5, odd, all 或 1,2;2-5,10;3,4,5' }, PASSWORD ],
    'add-blank': [ { key:'position', label:'插入位置', type:'select', def:'end', options:[{value:'start',label:'文档开头'},{value:'end',label:'文档结尾'},{value:'after',label:'指定页之后'}] },
                   { key:'afterPage', label:'指定页（插入到该页之后）', type:'number', def:1, min:1, max:9999, showIf:{key:'position',value:'after'} },
                   { key:'count', label:'插入页数', type:'number', def:1, min:1, max:1000 },
                   { key:'sizeSource', label:'空白页尺寸', type:'select', def:'document', options:[{value:'document',label:'跟随文档首页'},{value:'a4',label:'A4'},{value:'letter',label:'Letter'}] }, PASSWORD ],
    'delete-pages': [ { key:'pages', label:'删除页码范围（例：2, 4-6, even）', type:'text', def:'', placeholder:'2, 4-6, even' }, PASSWORD ],
    compress: [ { key:'targetDpi', label:'目标清晰度（DPI）', type:'numberRange', def:130, min:50, max:300, step:10, unit:'DPI', hint:'按页面物理尺寸决定图片像素：A4 约 96 DPI 等于 WPS 100% 屏幕显示，200 DPI 约等于原始扫描。只缩小超过目标的图片，不放大。' },
                { key:'jpegQ', label:'JPEG 质量（%）', type:'range', def:80, min:1, max:100, unit:'%' },
                { key:'rasterizeAll', label:'强制栅格化所有页面', type:'check', def:false },
                { key:'jpegEncoder', label:'JPEG 编码器', type:'select', def:'jsquash', options:[{value:'auto',label:'自动'},{value:'canvas',label:'Canvas'},{value:'jsquash',label:'jSquash'}] },
                { key:'pngEncoder', label:'PNG 编码器', type:'select', def:'auto', options:[{value:'auto',label:'自动'},{value:'upng',label:'UPNG.js'}] },
                PASSWORD ],
    protect: [ { key:'password', label:'新密码', type:'password', def:'', placeholder:'••••••••' },
               { key:'confirmPassword', label:'确认新密码', type:'password', def:'', placeholder:'••••••••' },
               PASSWORD ],
    unlock: [ { key:'password', label:'当前密码', type:'password', def:'', placeholder:'••••••••' } ],
    rotate: [ { key:'angle', label:'顺时针旋转角度', type:'select', def:'90', options:[{value:'90',label:'90°'},{value:'180',label:'180°'},{value:'270',label:'270°'}] }, PASSWORD ],
    rearrange: [ { key:'order', label:'页面顺序（例：3,1,2 局部重排；留空按原序）', type:'text', def:'', placeholder:'3,1,2' }, PASSWORD ],
    'page-numbers': [ { key:'format', label:'页码格式（{n} 当前页，{total} 总页数）', type:'text', def:'Page {n} of {total}', placeholder:'Page {n} of {total}' },
                      { key:'position', label:'位置', type:'select', def:'bottom-center', options:[{value:'top-left',label:'左上'},{value:'top-center',label:'上中'},{value:'top-right',label:'右上'},{value:'bottom-left',label:'左下'},{value:'bottom-center',label:'下中'},{value:'bottom-right',label:'右下'}] },
                      PASSWORD ],
    watermark: [ { key:'text', label:'水印文字', type:'text', def:'水印文字', placeholder:'水印文字' },
                 { key:'color', label:'颜色', type:'color', def:'#808080' },
                 { key:'opacity', label:'不透明度', type:'numberRange', def:0.2, min:0.1, max:1, step:0.1, unit:'' },
                 { key:'fontSize', label:'字号', type:'numberRange', def:18, min:10, max:200, step:1, unit:'px' },
                 { key:'rotation', label:'旋转角度', type:'numberRange', def:-45, min:-180, max:180, step:5, unit:'°' },
                 { key:'repeat', label:'页面重复平铺', type:'check', def:true },
                 { key:'spacing', label:'重复间距（按字号倍数）', type:'numberRange', def:10, min:0.5, max:40, step:0.5, unit:'×' },
                 PASSWORD ],
    metadata: [ { key:'title', label:'标题', type:'text', def:'' }, { key:'author', label:'作者', type:'text', def:'' },
                { key:'subject', label:'主题', type:'text', def:'' }, { key:'keywords', label:'关键词', type:'text', def:'' },
                { key:'creator', label:'创建者', type:'text', def:'' }, { key:'producer', label:'生成者', type:'text', def:'' },
                PASSWORD ],
    signature: [ { key:'pages', label:'签名页面（例：1, 3-5, odd；留空=全部页面）', type:'text', def:'', placeholder:'留空=全部页面' },
                 { key:'previewSource', label:'预览背景', type:'select', def:'blank', options:[{value:'blank',label:'空白 A4 示例页'},{value:'pdf',label:'所选 PDF 的页面'}] },
                 { key:'previewPage', label:'预览页码（从 PDF 抽取）', type:'number', def:1, min:1, max:9999, hint:'仅作为定位参考，不影响上方的“签名页面”设置', showIf:{key:'previewSource',value:'pdf'} },
                 { key:'type', label:'签名类型', type:'select', def:'text', options:[{value:'text',label:'文字签名'},{value:'image',label:'图片签名 / 印章'}] },
                 { key:'text', label:'签名文字', type:'text', def:'已签名', placeholder:'输入签名文字', showIf:{key:'type',value:'text'} },
                 { key:'color', label:'文字颜色', type:'color', def:'#1d4ed8', showIf:{key:'type',value:'text'} },
                 { key:'fontSize', label:'字号（pt）', type:'numberRange', def:16, min:8, max:72, step:1, unit:'pt', showIf:{key:'type',value:'text'} },
                 { key:'bold', label:'文字加粗', type:'check', def:false, hint:'加粗渲染（中文使用叠加描边模拟）', showIf:{key:'type',value:'text'} },
                 { key:'imageData', label:'图片签名 / 印章', type:'image', def:'', hint:'支持 PNG/JPG/WEBP/GIF/BMP，上传后自动转为 PNG；透明 PNG 印章效果最佳。', showIf:{key:'type',value:'image'} },
                 { key:'imageWidth', label:'图片宽度（占页面宽度）', type:'numberRange', def:18, min:5, max:60, step:0.1, unit:'%', showIf:{key:'type',value:'image'} },
                 { key:'imageOpacity', label:'图片不透明度', type:'numberRange', def:1, min:0.1, max:1, step:0.01, unit:'', showIf:{key:'type',value:'image'} },
                 { key:'x', label:'水平位置（从左边缘，可超出页面）', type:'numberRange', def:80, min:-100, max:200, step:0.1, unit:'%' },
                 { key:'y', label:'垂直位置（从底边缘，可超出页面）', type:'numberRange', def:9, min:-100, max:200, step:0.1, unit:'%' },
                 PASSWORD ],
    grayscale: [ PASSWORD ],
    'pdf-to-image': [ { key:'dpi', label:'质量（DPI 50-500）', type:'select', def:'150', options:[{value:'72',label:'72 · 草稿'},{value:'150',label:'150 · 标准'},{value:'300',label:'300 · 打印'},{value:'custom',label:'自定义'}] },
                      { key:'pages', label:'页码范围（例：1, 3-5, odd, even, all；留空=全部）', type:'text', def:'', placeholder:'1, 3-5, odd, even, all' },
                      { key:'dpiCustom', label:'自定义 DPI', type:'numberRange', def:150, min:50, max:500, step:1, unit:'DPI', showIf:{key:'dpi',value:'custom'} },
                      { key:'outputWidth', label:'固定输出宽度（像素，0=按 DPI 自动）', type:'number', def:0, min:0, max:10000, step:1, hint:'0 表示按 DPI 自动；填写数值则在该 DPI 渲染后等比例缩放到指定宽度，可能放大。' },
                      { key:'format', label:'图片格式', type:'select', def:'jpg', options:[{value:'jpg',label:'JPG'},{value:'png',label:'PNG'}] },
                      { key:'jpgQuality', label:'JPG 质量（%）', type:'range', def:80, min:1, max:100, unit:'%', showIf:{key:'format',value:'jpg'} },
                      { key:'useJsquash', label:'使用 jSquash 编码 JPG', type:'check', def:true, hint:'使用 jSquash 编码 JPG（体积更小）', showIf:{key:'format',value:'jpg'} },
                      { key:'useUpng', label:'UPNG.js 压缩（无损，体积更小）', type:'check', def:true, hint:'使用 UPNG.js 压缩（无损，体积更小）', showIf:{key:'format',value:'png'} },
                      { key:'outputMode', label:'输出方式', type:'select', def:'separate', options:[{value:'zip',label:'单个 ZIP'},{value:'separate',label:'多个文件'}] },
                      PASSWORD ],
    'merge-long-image': [ { key:'dpi', label:'质量（DPI 50-500）', type:'select', def:'150', options:[{value:'72',label:'72 · 草稿'},{value:'150',label:'150 · 标准'},{value:'300',label:'300 · 打印'},{value:'custom',label:'自定义'}] },
                          { key:'pages', label:'页码范围（每个 PDF 各生成一张长图；例：1, 3-5, odd, even, all；留空=全部）', type:'text', def:'', placeholder:'1, 3-5, odd, even, all' },
                          { key:'dpiCustom', label:'自定义 DPI', type:'numberRange', def:150, min:50, max:500, step:1, unit:'DPI', showIf:{key:'dpi',value:'custom'} },
                          { key:'outputWidth', label:'固定输出宽度（像素，0=按首页宽度）', type:'number', def:0, min:0, max:10000, step:1, hint:'0 表示按 DPI 自动，并以首页宽度作为整张长图的统一宽度；填写数值则所有页面缩放到该宽度，可能放大。' },
                          { key:'format', label:'图片格式', type:'select', def:'jpg', options:[{value:'jpg',label:'JPG'},{value:'png',label:'PNG'}] },
                          { key:'jpgQuality', label:'JPG 质量（%）', type:'range', def:80, min:1, max:100, unit:'%', showIf:{key:'format',value:'jpg'} },
                          { key:'useJsquash', label:'使用 jSquash 编码 JPG', type:'check', def:true, hint:'使用 jSquash 编码 JPG（体积更小）', showIf:{key:'format',value:'jpg'} },
                          { key:'useUpng', label:'UPNG.js 压缩（无损，体积更小）', type:'check', def:true, hint:'使用 UPNG.js 压缩（无损，体积更小）', showIf:{key:'format',value:'png'} },
                          { key:'outputMode', label:'输出方式', type:'select', def:'separate', options:[{value:'zip',label:'单个 ZIP'},{value:'separate',label:'多个文件'}] },
                          { ...PASSWORD, hint:'多个 PDF 使用同一密码；留空表示未加密' } ],
    'image-to-pdf': [
      { key:'pageSize', label:'纸张尺寸', type:'select', def:'fit', options:[{value:'fit',label:'按图自适应 (fit)'},{value:'A4',label:'A4'},{value:'A3',label:'A3'},{value:'A5',label:'A5'},{value:'Letter',label:'Letter'}] },
      { key:'orientation', label:'方向', type:'select', def:'auto', options:[{value:'auto',label:'自动'},{value:'portrait',label:'纵向'},{value:'landscape',label:'横向'}], hint:'fit 模式下忽略，方向始终跟随图片' },
      { key:'scale', label:'页面缩放 (scale)', type:'numberRange', def:0.75, min:0.1, max:2, step:0.05, showIf:{key:'pageSize',value:'fit'}, hint:'仅 fit 模式生效：页面宽度 = 原图宽度 × scale；0.75 在 96dpi 查看器 100% 下 1:1 显示' },
      { key:'margin', label:'边距（pt）', type:'number', def:0, min:0, max:200, step:1 },
      { key:'fit', label:'适配', type:'select', def:'contain', options:[{value:'contain',label:'等比居中'},{value:'stretch',label:'拉伸铺满'}] }
    ],
    'long-image-to-pdf': [
      { key:'pageSize', label:'纸张尺寸', type:'select', def:'fit', options:[{value:'fit',label:'按切片自适应 (fit)'},{value:'A4',label:'A4'},{value:'A3',label:'A3'},{value:'A5',label:'A5'},{value:'Letter',label:'Letter'}] },
      { key:'orientation', label:'方向', type:'select', def:'portrait', options:[{value:'portrait',label:'纵向'},{value:'landscape',label:'横向'}], hint:'fit 模式下用于决定切片宽高比' },
      { key:'scale', label:'页面缩放 (scale)', type:'numberRange', def:0.75, min:0.1, max:2, step:0.05, showIf:{key:'pageSize',value:'fit'}, hint:'仅 fit 模式生效：页面宽度 = 原图宽度 × scale' },
      { key:'margin', label:'边距（pt）', type:'number', def:0, min:0, max:200, step:1 },
      { key:'bgColor', label:'缺口填充色', type:'color', def:'#ffffff' },
      { key:'searchRatio', label:'防切搜索区', type:'numberRange', def:0.15, min:0, max:0.5, step:0.05 },
      { key:'sliceQuality', label:'默认切片 JPEG 质量（0=无损）', type:'numberRange', def:0.92, min:0, max:1, step:0.02 },
      { key:'smartCut', label:'智能避开插图（smartCut）', type:'check', def:false },
      { key:'useCompress', label:'启用第三方压缩（processImage）', type:'check', def:false, hint:'jSquash MozJPEG / UPNG.js 色彩量化' },
      { key:'engine', label:'压缩引擎', type:'select', def:'jsquash', options:[{value:'jsquash',label:'jSquash (MozJPEG)'},{value:'upng',label:'UPNG.js (色彩量化 PNG)'}], showIf:{key:'useCompress',value:true} },
      { key:'jqQuality', label:'JPEG 质量（%）', type:'range', def:80, min:40, max:95, unit:'%', showIf:[{key:'useCompress',value:true},{key:'engine',value:'jsquash'}] },
      { key:'upngColors', label:'量化颜色数', type:'range', def:128, min:16, max:256, step:16, showIf:[{key:'useCompress',value:true},{key:'engine',value:'upng'}] }
    ],
    'text-to-pdf': [ { key:'mode', label:'输出方式', type:'select', def:'print', options:[{value:'print',label:'浏览器打印'},{value:'image',label:'图片版 PDF'},{value:'text',label:'文本版 PDF'}] },
                     { key:'custom', label:'开启自定义排版（减少页数）', type:'check', def:false },
                     { key:'trimBlankLines', label:'删除空行', type:'check', def:false, hint:'勾选后自动移除纯空白行' },
                     { key:'fontSize', label:'字号（pt）', type:'number', def:10, min:5, max:72, step:0.5, showIf:{key:'custom',value:true} },
                     { key:'lineHeight', label:'行高（倍数）', type:'number', def:1.3, min:1, max:4, step:0.1, showIf:{key:'custom',value:true} },
                     { key:'margin', label:'页边距（mm）', type:'number', def:5, min:0, max:50, step:1, showIf:{key:'custom',value:true} } ],
    'extract-images': [ { key:'format', label:'图片格式', type:'select', def:'png', options:[{value:'png',label:'PNG'},{value:'jpg',label:'JPG'}] },
                        { key:'jpgQuality', label:'JPG 质量（%）', type:'range', def:80, min:1, max:100, unit:'%', showIf:{key:'format',value:'jpg'} },
                        { key:'useJsquash', label:'使用 jSquash 编码 JPG', type:'check', def:true, hint:'使用 jSquash 编码 JPG（体积更小）', showIf:{key:'format',value:'jpg'} },
                        { key:'useUpng', label:'UPNG.js 压缩（无损，体积更小）', type:'check', def:true, hint:'使用 UPNG.js 压缩（无损，体积更小）', showIf:{key:'format',value:'png'} },
                        { key:'maxWidth', label:'最大宽度（像素，0 表示不限制）', type:'number', def:0, min:0, max:10000, step:1 },
                        { key:'outputMode', label:'输出方式', type:'select', def:'separate', options:[{value:'zip',label:'单个 ZIP'},{value:'separate',label:'多个文件'}] },
                        PASSWORD ],
    'pdf-to-text': [ { key:'extractionMode', label:'提取模式', type:'select', def:'text', options:[{value:'text',label:'文本提取'},{value:'ocr',label:'深度 OCR（占用较多 CPU）'}] }, PASSWORD ],
    repair: [ PASSWORD ],
  };
  // 工具支持的文件类型：pdf 工具需 PDF，图片工具需图片
  function accepts(t) {
    if (t.name === 'image-to-pdf' || t.name === 'long-image-to-pdf') return IMAGE_EXTS;
    if (t.name === 'text-to-pdf') return TEXT_EXTS;
    return ['PDF'];
  }

  const App = {
    setup() {
      const dark = ref(document.documentElement.classList.contains('dark'));
      const files = ref([]);
      const selected = ref(new Set());
      const keyword = ref(''); const category = ref('all'); const dragOver = ref(false);
      const tasks = ref([]);
      const dialog = ref({ show:false, type:'', title:'', params:[], form:{}, payload:{files:[]}, error:'', outputs:[], wide:false });
      const dialogStack = ref([]);
      const watermarkPreview = ref({ url:'', loading:false, error:'', seq:0, bytes:[] });
      const signatureStage = ref(null);
      const signaturePage = ref(null);
      const signatureCanvas = ref(null);
      const signaturePageScale = ref(1);
      const signatureFastNudge = ref(false);
      const signaturePageSize = ref({ width:595, height:842 });
      const signatureBackground = ref({ url:'', loading:false, error:'', seq:0 });
      const signatureMetrics = ref({ width:90, height:26 });
      const imageZoom = ref({ mode:'fit', fit:1, scale:1, native:1, panning:false });
      const imagePan = { active:false, pointerId:null, startX:0, startY:0, left:0, top:0, pointers:new Map(), pinch:null };
      const signatureDrag = { active:false, pointerId:null, startX:0, startY:0, x:0, y:0 };
      let signatureImageCache = { src:'', img:null };
      let signatureBgImageCache = { src:'', img:null };
      let signatureBgSeq = 0;
      let signatureResizeObserver = null;
      const fileInput = ref(null);

      const visibleFiles = computed(() => files.value.filter(f => (category.value==='all' || f.kind===category.value) && f.name.toLowerCase().includes(keyword.value.toLowerCase())));
      const selectedFiles = computed(() => files.value.filter(f => selected.value.has(f.id)));
      const runnable = computed(() => tasks.value.filter(t => t.status==='queued' || t.status==='error'));
      const runningCount = computed(() => tasks.value.filter(t => t.status==='running').length);
      const statsText = computed(() => `${files.value.length} 文件 · ${tasks.value.length} 任务`);
      const badgeClass = computed(() => runningCount.value ? 'busy' : '');
      const isWatermarkDialog = computed(() => dialog.value.show && dialog.value.type==='params' && dialog.value.payload.tool==='watermark');
      const isSignatureDialog = computed(() => dialog.value.show && dialog.value.type==='params' && dialog.value.payload.tool==='signature');
      const modalClass = computed(() => ({
        wide: dialog.value.wide && !isWatermarkDialog.value && !isSignatureDialog.value,
        'watermark-modal': isWatermarkDialog.value,
        'signature-modal': isSignatureDialog.value
      }));
      function signatureDataUrl(src) {
        if (!src) return '';
        return String(src).startsWith('data:') ? String(src) : 'data:image/png;base64,' + String(src);
      }
      const signatureImageUrl = computed(() => isSignatureDialog.value ? signatureDataUrl(dialog.value.form.imageData) : '');
      const signatureHandleStyle = computed(() => {
        const f = dialog.value.form || {};
        const pw = Math.max(1, signaturePageSize.value.width);
        const ph = Math.max(1, signaturePageSize.value.height);
        const w = Math.max(12, Number(signatureMetrics.value.width) || 90);
        const h = Math.max(12, Number(signatureMetrics.value.height) || 26);
        const offsetY = Number(signatureMetrics.value.offsetY) || 0;
        return {
          left: `${clampSignaturePercent(f.x ?? 80)}%`,
          top: `${100 - clampSignaturePercent(f.y ?? 9) - offsetY / ph * 100}%`,
          width: `${Math.min(100, w / pw * 100)}%`,
          height: `${Math.min(100, h / ph * 100)}%`
        };
      });
      const signaturePageWrapStyle = computed(() => ({ width:`${signaturePageSize.value.width * signaturePageScale.value}px`, height:`${signaturePageSize.value.height * signaturePageScale.value}px` }));
      const signaturePageStyle = computed(() => ({ width:`${signaturePageSize.value.width}px`, height:`${signaturePageSize.value.height}px`, transform:`scale(${signaturePageScale.value})` }));
      const toolOf = t => C.TOOLS.find(x => x.name === t.tool) || {icon:'⚙️',title:t.tool};
      function paramVisible(p) {
        if (!p.showIf) return true;
        const conditions = Array.isArray(p.showIf) ? p.showIf : [p.showIf];
        return conditions.every(c => dialog.value.form[c.key] === c.value);
      }
      function clampParam(p, value) {
        let n = Number(value);
        if (!Number.isFinite(n)) n = Number(p.def ?? p.min ?? 0);
        if (p.min !== undefined) n = Math.max(Number(p.min), n);
        if (p.max !== undefined) n = Math.min(Number(p.max), n);
        const step = Number(p.step || 1);
        if (Number.isFinite(step) && step > 0) {
          const base = Number(p.min ?? 0);
          n = base + Math.round((n - base) / step) * step;
          const decimals = (String(step).split('.')[1] || '').length;
          if (decimals) n = Number(n.toFixed(decimals));
        }
        return n;
      }
      function setParam(p, value) {
        const raw = String(value ?? '').trim();
        if (raw === '' || !Number.isFinite(Number(raw))) return;
        dialog.value.form[p.key] = Number(raw);
      }
      function commitParam(p, value, input) {
        const raw = String(value ?? '').trim();
        const next = clampParam(p, raw === '' || !Number.isFinite(Number(raw)) ? Number(p.def ?? p.min ?? 0) : Number(raw));
        dialog.value.form[p.key] = next;
        if (input && String(input.value) !== String(next)) input.value = next;
      }
      watch(() => dialog.value.form && dialog.value.form.format, () => {
        const upng = dialog.value.params.find(x => x.key === 'useUpng');
        if (upng && !paramVisible(upng)) dialog.value.form[upng.key] = upng.def;
        const jsquash = dialog.value.params.find(x => x.key === 'useJsquash');
        if (jsquash && !paramVisible(jsquash)) dialog.value.form[jsquash.key] = jsquash.def;
      });

      const WM_PREVIEW_KEYS = ['text','color','opacity','fontSize','rotation','repeat','spacing'];
      function watchWatermarkPreview() {
        watch(() => {
          const d = dialog.value;
          if (!d.show || d.type !== 'params' || d.payload.tool !== 'watermark') return null;
          return WM_PREVIEW_KEYS.map(k => d.form[k]).join('\u0001');
        }, () => refreshWatermarkPreview(), { immediate:true });
      }
      function hexRgb(c) {
        const m = /^#?([0-9a-f]{6})$/i.exec(c||'');
        if (!m) return [0,0,0];
        const n = parseInt(m[1],16);
        return [((n>>16)&255)/255,((n>>8)&255)/255,(n&255)/255];
      }
      // pdf-lib text matrices are PDF-space (Y up). Canvas preview is Y down,
      // so the same page-space rotation must use the opposite sign there.
      function watermarkTextMatrix(font, text, size, rotation) {
        const rad = (-rotation * Math.PI) / 180;
        const cap = font.heightAtSize(size) * 0.35;
        const tw = font.widthOfTextAtSize(text, size);
        return {
          x: -(tw / 2) * Math.cos(rad) + cap * Math.sin(rad),
          y: -(tw / 2) * Math.sin(rad) - cap * Math.cos(rad),
          rotate: degrees(-rotation)
        };
      }
      // 预览与导出共用同一套平铺布局：按文字实际宽高分别计算横纵步长并居中。
      function watermarkLayout(p, width, height, textWidth, textHeight) {
        const size = Number(p.fontSize ?? 18);
        const gap = Math.max(size * 0.5, size * Number(p.spacing ?? 10));
        const stepX = Math.max(size, textWidth + gap);
        const stepY = Math.max(size, textHeight + gap);
        const rows = p.repeat ? Math.max(1, Math.ceil(height / stepY)) : 1;
        const cols = p.repeat ? Math.max(1, Math.ceil(width / stepX)) : 1;
        const offsetX = p.repeat ? (width - (cols - 1) * stepX) / 2 : width / 2;
        const offsetY = p.repeat ? (height - (rows - 1) * stepY) / 2 : height / 2;
        const out = [];
        for (let row=0; row<rows; row++) for (let col=0; col<cols; col++) {
          out.push({ x:offsetX + col * stepX, y:offsetY + row * stepY });
        }
        return out;
      }
      function watermarkDrawList(p, width, height, textWidth, textHeight) {
        const size = Number(p.fontSize ?? 18);
        return watermarkLayout(p, width, height, textWidth, textHeight).map(c => ({
          text:p.text||'水印文字', x:c.x, y:c.y, size,
          rotate:Number(p.rotation??-45), opacity:Number(p.opacity??0.2), color:hexRgb(p.color)
        }));
      }
      function canvasWatermarkMatrix(g, text, size, rotation) {
        const rad = (-rotation * Math.PI) / 180;
        const m = g.measureText(text);
        const cap = (m.actualBoundingBoxAscent || size * 0.8) * 0.35;
        const tw = m.width;
        return {
          x: -(tw / 2) * Math.cos(rad) + cap * Math.sin(rad),
          y: -(tw / 2) * Math.sin(rad) - cap * Math.cos(rad),
          rotate: -rotation
        };
      }
      let watermarkCanvas = null;
      function getWatermarkCanvas() {
        if (watermarkCanvas) return watermarkCanvas;
        const c = document.createElement('canvas');
        const w = 595, h = 842;
        c.width = w; c.height = h;
        const g = c.getContext('2d');
        g.fillStyle = '#fff'; g.fillRect(0,0,w,h);
        g.fillStyle = '#4b5563'; g.font = '14px "Noto Sans CJK SC","Microsoft YaHei",sans-serif';
        const text = '你好'.repeat(40);
        const maxWidth = w - 112;
        const lines = [];
        let current = '';
        for (const ch of text) {
          if (g.measureText(current + ch).width > maxWidth) { lines.push(current); current = ch; }
          else current += ch;
        }
        if (current) lines.push(current);
        let y = 80;
        for (let i = 0; i < 5; i++) {
          for (const l of lines) { g.fillText(l, 56, y); y += 28; }
          y += 44;
        }
        watermarkCanvas = c;
        return c;
      }
      function refreshWatermarkPreview() {
        const d = dialog.value;
        if (!d.show || d.type !== 'params' || d.payload.tool !== 'watermark') return;
        const seq = ++watermarkPreview.value.seq;
        watermarkPreview.value.error = '';
        try {
          const base = getWatermarkCanvas();
          const canvas = document.createElement('canvas');
          canvas.width = base.width; canvas.height = base.height;
          const g = canvas.getContext('2d');
          g.drawImage(base, 0, 0);
          const wmText = String(d.form.text || '水印文字');
          const wmSize = Number(d.form.fontSize ?? 18);
          g.font = `${wmSize}px "Noto Sans CJK SC","Microsoft YaHei",sans-serif`;
          const measure = g.measureText(wmText);
          const tw = measure.width;
          const th = (measure.actualBoundingBoxAscent || wmSize * 0.8) + (measure.actualBoundingBoxDescent || wmSize * 0.2);
          for (const w of watermarkDrawList(d.form, canvas.width, canvas.height, tw, th)) {
            const [r,gg,b] = w.color.map(v => Math.round(v*255));
            const m = canvasWatermarkMatrix(g, w.text, w.size, w.rotate);
            g.save();
            g.globalAlpha = w.opacity;
            g.fillStyle = `rgb(${r},${gg},${b})`;
            g.font = `${w.size}px "Noto Sans CJK SC","Microsoft YaHei",sans-serif`;
            g.textBaseline = 'alphabetic';
            g.translate(w.x + m.x, canvas.height - w.y - m.y);
            g.rotate(-m.rotate * Math.PI / 180);
            g.fillText(w.text, 0, 0);
            g.restore();
          }
          canvas.toBlob(blob => {
            if (seq !== watermarkPreview.value.seq || dialog.value !== d) return;
            if (watermarkPreview.value.url) URL.revokeObjectURL(watermarkPreview.value.url);
            watermarkPreview.value.url = URL.createObjectURL(blob);
            watermarkPreview.value.loading = false;
          }, 'image/png');
          watermarkPreview.value.loading = true;
        } catch (e) {
          watermarkPreview.value.loading = false;
          watermarkPreview.value.error = '预览生成失败：' + C.errMsg(e);
        }
      }

      const SIGNATURE_PREVIEW_KEYS = ['type','text','color','fontSize','bold','imageData','imageWidth','imageOpacity','x','y'];
      function watchSignaturePreview() {
        watch(() => {
          const d = dialog.value;
          if (!d.show || d.type !== 'params' || d.payload.tool !== 'signature') return null;
          return SIGNATURE_PREVIEW_KEYS.map(k => d.form[k]).join('\u0001');
        }, () => renderSignaturePreview(), { immediate:true });
        watch(() => {
          if (!isSignatureDialog.value) return null;
          const d = dialog.value;
          const f = d.payload.files[0];
          return [d.form.previewSource, d.form.previewPage, d.form.unlockPassword, f && f.name, f && f.size].join('\u0001');
        }, () => refreshSignatureBackground(), { immediate:true });
      }
      let signatureBgCanvas = null;
      function getSignatureBackgroundCanvas() {
        if (signatureBgCanvas) return signatureBgCanvas;
        const c = document.createElement('canvas');
        c.width = 595; c.height = 842;
        const g = c.getContext('2d');
        g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
        g.fillStyle = '#94a3b8';
        g.font = '14px "Noto Sans CJK SC","Microsoft YaHei",sans-serif';
        g.fillText('签名预览页 · A4（210 × 297 mm）', 56, 60);
        g.strokeStyle = '#e2e8f0'; g.lineWidth = 1;
        for (let y = 110; y < 780; y += 34) { g.beginPath(); g.moveTo(56, y); g.lineTo(539, y); g.stroke(); }
        g.fillStyle = '#cbd5e1'; g.font = '12px "Noto Sans CJK SC","Microsoft YaHei",sans-serif';
        g.fillText('拖动蓝色虚线框可调整签名位置', 56, 806);
        signatureBgCanvas = c;
        return c;
      }
      function ensureSignatureBgImage(src) {
        if (!src) return null;
        if (signatureBgImageCache.src === src && signatureBgImageCache.img) {
          return signatureBgImageCache.img.complete && signatureBgImageCache.img.naturalWidth ? signatureBgImageCache.img : null;
        }
        const img = new Image();
        signatureBgImageCache = { src, img };
        img.onload = () => renderSignaturePreview();
        img.onerror = () => renderSignaturePreview();
        img.src = src;
        return null;
      }
      async function refreshSignatureBackground() {
        if (!isSignatureDialog.value) return;
        const d = dialog.value;
        const seq = ++signatureBgSeq;
        const bg = signatureBackground.value;
        bg.loading = true; bg.error = '';
        if (d.form.previewSource !== 'pdf') {
          const canvas = getSignatureBackgroundCanvas();
          signaturePageSize.value = { width:canvas.width, height:canvas.height };
          signatureBgImageCache = { src:'', img:null };
          bg.url = canvas.toDataURL('image/png');
          bg.loading = false;
          requestAnimationFrame(measureSignatureStage);
          renderSignaturePreview();
          return;
        }
        const file = d.payload.files[0];
        if (!file || !file.bytes || !file.bytes.length) {
          bg.loading = false;
          bg.error = '所选文件仍在读取中，请稍后点击“刷新预览页”';
          return;
        }
        const page = Math.max(1, Math.floor(Number(d.form.previewPage) || 1));
        try {
          await C.renderPages(new Uint8Array(file.bytes), 1.5, d.form.unlockPassword || undefined, {
            pages:[page],
            onPage: async (rendered) => {
              if (seq !== signatureBgSeq || dialog.value !== d) return;
              const w = Math.max(1, Math.round(rendered._pdfWidth || rendered.width / 1.5));
              const h = Math.max(1, Math.round(rendered._pdfHeight || rendered.height / 1.5));
              const out = document.createElement('canvas');
              out.width = w; out.height = h;
              const g = out.getContext('2d');
              g.fillStyle = '#fff'; g.fillRect(0, 0, w, h);
              g.drawImage(rendered, 0, 0, w, h);
              signaturePageSize.value = { width:w, height:h };
              signatureBgImageCache = { src:'', img:null };
              bg.url = out.toDataURL('image/png');
              bg.loading = false;
              requestAnimationFrame(measureSignatureStage);
              renderSignaturePreview();
            }
          });
          if (seq === signatureBgSeq) bg.loading = false;
        } catch (e) {
          if (seq !== signatureBgSeq || dialog.value !== d) return;
          bg.loading = false;
          bg.error = '抽取预览页失败：' + C.errMsg(e);
        }
      }
      function ensureSignatureImage(src) {
        const full = signatureDataUrl(src);
        if (!full) { signatureImageCache = { src:'', img:null }; return null; }
        if (signatureImageCache.src === full && signatureImageCache.img) {
          return signatureImageCache.img.complete && signatureImageCache.img.naturalWidth ? signatureImageCache.img : null;
        }
        const img = new Image();
        signatureImageCache = { src:full, img };
        img.onload = () => { if (signatureImageCache.src === full) renderSignaturePreview(); };
        img.onerror = () => { if (signatureImageCache.src === full) renderSignaturePreview(); };
        img.src = full;
        return null;
      }
      function renderSignaturePreview() {
        const d = dialog.value;
        if (!d.show || d.type !== 'params' || d.payload.tool !== 'signature') return;
        const canvas = signatureCanvas.value;
        if (!canvas) { requestAnimationFrame(renderSignaturePreview); return; }
        const W = Math.max(1, Math.round(signaturePageSize.value.width));
        const H = Math.max(1, Math.round(signaturePageSize.value.height));
        if (canvas.width !== W) canvas.width = W;
        if (canvas.height !== H) canvas.height = H;
        const g = canvas.getContext('2d');
        g.clearRect(0, 0, W, H);
        const bgImg = ensureSignatureBgImage(signatureBackground.value.url);
        if (bgImg) g.drawImage(bgImg, 0, 0, W, H);
        else { g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); }
        const f = d.form;
        const x = clampSignaturePercent(f.x ?? 80);
        const y = clampSignaturePercent(f.y ?? 9);
        const cx = W * x / 100, cy = H * (100 - y) / 100;
        if (f.type === 'image') {
          const img = ensureSignatureImage(f.imageData);
          const widthPct = Math.max(5, Math.min(60, Number(f.imageWidth ?? 18)));
          if (img) {
            const w = W * widthPct / 100;
            const h = w * img.naturalHeight / img.naturalWidth;
            g.save();
            g.globalAlpha = Math.max(0.05, Math.min(1, Number(f.imageOpacity ?? 1)));
            g.drawImage(img, cx - w / 2, cy - h / 2, w, h);
            g.restore();
            signatureMetrics.value = { width:w, height:h, offsetY:0 };
          } else {
            signatureMetrics.value = { width:W * widthPct / 100, height:60, offsetY:0 };
          }
        } else {
          const text = String(f.text || '已签名');
          const size = Math.max(8, Math.min(72, Number(f.fontSize ?? 16)));
          const m = /^#?([0-9a-f]{6})$/i.exec(f.color || '');
          const n = m ? parseInt(m[1], 16) : 0x1d4ed8;
          g.save();
          g.font = `${f.bold ? '700' : '400'} ${size}px "Noto Sans CJK SC","Microsoft YaHei",sans-serif`;
          g.textBaseline = 'alphabetic';
          g.fillStyle = `rgb(${((n >> 16) & 255)},${((n >> 8) & 255)},${(n & 255)})`;
          const tw = g.measureText(text).width;
          if (f.bold) g.fillText(text, cx - tw / 2 + 0.6, cy + 0.5);
          g.fillText(text, cx - tw / 2, cy);
          g.restore();
          signatureMetrics.value = { width:Math.max(24, tw), height:size * 1.2, offsetY:size * 0.35 };
        }
      }
      async function onSignatureImageSelect(e) {
        const input = e && e.target;
        const file = input && input.files && input.files[0];
        if (!file) return;
        if (!/^image\//i.test(file.type) && !/\.(png|jpe?g|gif|webp|bmp)$/i.test(file.name)) { C.toast('请选择图片文件'); return; }
        try {
          const dataUrl = await C.fileToDataUrl(file);
          const img = await new Promise((resolve, reject) => {
            const im = new Image();
            im.onload = () => resolve(im);
            im.onerror = () => reject(new Error('图片解码失败'));
            im.src = dataUrl;
          });
          const max = 2400;
          const scale = Math.min(1, max / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
          const c = document.createElement('canvas');
          c.width = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
          c.height = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
          c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
          dialog.value.form.imageData = (c.toDataURL('image/png').split(',')[1] || '');
          dialog.value.form.type = 'image';
          renderSignaturePreview();
          C.toast('图片签名已载入');
        } catch (err) { C.toast('图片读取失败：' + C.errMsg(err)); }
        if (input) input.value = '';
      }
      function clearSignatureImage() {
        dialog.value.form.imageData = '';
        signatureImageCache = { src:'', img:null };
        renderSignaturePreview();
      }
      function onSignatureDragStart(e) {
        if (!isSignatureDialog.value) return;
        e.preventDefault(); e.stopPropagation();
        try { e.currentTarget.setPointerCapture(e.pointerId); } catch (_) {}
        signatureDrag.active = true;
        signatureDrag.pointerId = e.pointerId;
        signatureDrag.startX = e.clientX;
        signatureDrag.startY = e.clientY;
        signatureDrag.x = Number(dialog.value.form.x ?? 80);
        signatureDrag.y = Number(dialog.value.form.y ?? 9);
      }
      function clampSignaturePercent(v) { return Math.max(-100, Math.min(200, Number(v) || 0)); }
      function roundSignaturePercent(v) { return Math.round(clampSignaturePercent(v) * 10) / 10; }
      function nudgeSignature(dx, dy) {
        if (!isSignatureDialog.value) return;
        const step = signatureFastNudge.value ? 1 : 0.1;
        dialog.value.form.x = roundSignaturePercent((Number(dialog.value.form.x) || 0) + dx * step);
        dialog.value.form.y = roundSignaturePercent((Number(dialog.value.form.y) || 0) + dy * step);
      }
      function onSignatureDragMove(e) {
        if (!signatureDrag.active || e.pointerId !== signatureDrag.pointerId) return;
        const page = signaturePage.value;
        if (!page) return;
        const r = page.getBoundingClientRect();
        if (!r.width || !r.height) return;
        e.preventDefault();
        const dx = (e.clientX - signatureDrag.startX) / r.width * 100;
        const dy = (e.clientY - signatureDrag.startY) / r.height * 100;
        dialog.value.form.x = roundSignaturePercent(signatureDrag.x + dx);
        dialog.value.form.y = roundSignaturePercent(signatureDrag.y - dy);
      }
      function onSignatureDragEnd(e) {
        if (!signatureDrag.active || e.pointerId !== signatureDrag.pointerId) return;
        try { e.currentTarget.releasePointerCapture(e.pointerId); } catch (_) {}
        signatureDrag.active = false;
        signatureDrag.pointerId = null;
      }
      function onSignaturePagePointerDown(e) {
        if (!isSignatureDialog.value) return;
        if (e.target && e.target.closest && e.target.closest('.sig-handle')) return;
        const page = signaturePage.value;
        if (!page) return;
        const r = page.getBoundingClientRect();
        if (!r.width || !r.height) return;
        const offsetY = (Number(signatureMetrics.value.offsetY) || 0) / Math.max(1, signaturePageSize.value.height) * 100;
        dialog.value.form.x = roundSignaturePercent((e.clientX - r.left) / r.width * 100);
        dialog.value.form.y = roundSignaturePercent(100 - (e.clientY - r.top) / r.height * 100 + offsetY);
      }
      function resetSignaturePosition() { dialog.value.form.x = 80; dialog.value.form.y = 9; }
      function onSignatureStageWheel(e) {
        const stage = signatureStage.value;
        if (!stage || !isSignatureDialog.value) return;
        const maxY = stage.scrollHeight - stage.clientHeight;
        if (maxY <= 0) return;
        e.preventDefault();
        stage.scrollTop = Math.max(0, Math.min(maxY, stage.scrollTop + e.deltaY));
      }
      function measureSignatureStage() {
        const stage = signatureStage.value;
        if (!stage) return;
        const r = stage.getBoundingClientRect();
        const scale = Math.min(1, Math.max(0.35, (r.width - 36) / Math.max(1, signaturePageSize.value.width)));
        signaturePageScale.value = Number.isFinite(scale) ? scale : 1;
      }
      watch(isSignatureDialog, open => {
        if (open) {
          requestAnimationFrame(() => {
            measureSignatureStage();
            const stage = signatureStage.value;
            if (stage && window.ResizeObserver) {
              if (signatureResizeObserver) signatureResizeObserver.disconnect();
              signatureResizeObserver = new ResizeObserver(measureSignatureStage);
              signatureResizeObserver.observe(stage);
            }
          });
        } else if (signatureResizeObserver) {
          signatureResizeObserver.disconnect();
          signatureResizeObserver = null;
        }
      });
      function base64ToBytes(value) {
        const clean = String(value || '').replace(/^data:[^,]*,/, '').replace(/\s/g, '');
        if (!clean) throw new Error('图片数据为空');
        let bin;
        try { bin = atob(clean); } catch (e) { throw new Error('图片数据无效'); }
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
      }
      function decodeTextBytes(bytes) {
        try { return new TextDecoder('utf-8').decode(new Uint8Array(bytes)); }
        catch (e) { return new TextDecoder().decode(new Uint8Array(bytes)); }
      }
      function wrapTextByWidth(text, maxWidth, measure) {
        const out = [];
        for (const raw of String(text).replace(/\r\n?/g, '\n').split('\n')) {
          const line = raw.replace(/\t/g, '    ');
          if (!line) { out.push(''); continue; }
          let current = '';
          for (const ch of line) {
            if (current && measure(current + ch) > maxWidth) { out.push(current); current = ch; }
            else current += ch;
          }
          out.push(current);
        }
        return out;
      }
      const glyphIdCache = new Map();
      function fontGlyphId(font, ch) {
        const key = font.name + ':' + ch;
        if (glyphIdCache.has(key)) return glyphIdCache.get(key);
        let id = null;
        try {
          const fk = font.embedder && font.embedder.font;
          if (fk && fk.glyphsForString) id = fk.glyphsForString(ch)[0].id;
        } catch (e) {}
        glyphIdCache.set(key, id);
        return id;
      }
      function pickFontForChar(ch, fonts) {
        if (fontGlyphId(fonts.cjk, ch) !== 0) return fonts.cjk;
        return fonts.ascii;
      }
      function safeTextWidth(fonts, text, size) {
        let w = 0;
        for (const ch of text) {
          if (ch === ' ' || ch === '\t') { w += size * 0.35; continue; }
          const font = pickFontForChar(ch, fonts);
          try { w += font.widthOfTextAtSize(ch, size); } catch (e) { w += size * 0.6; }
        }
        return w;
      }
      function drawPdfTextSafe(page, fonts, text, opts) {
        let x = opts.x;
        for (const ch of text) {
          if (ch === ' ' || ch === '\t') { x += opts.size * 0.35; continue; }
          const font = pickFontForChar(ch, fonts);
          try {
            page.drawText(ch, { ...opts, font, x });
            x += font.widthOfTextAtSize(ch, opts.size);
          } catch (e) {
            try { page.drawText('?', { ...opts, font:fonts.ascii, x }); } catch (_) {}
            x += opts.size * 0.6;
          }
        }
      }
      async function buildTextPdf(text, p) {
        const custom = !!p.custom;
        const size = custom ? Math.max(5, Number(p.fontSize) || 10) : 12;
        const lineHeight = custom ? Math.max(1, Number(p.lineHeight) || 1.3) : 1.6;
        const marginMm = custom ? Math.max(0, Number(p.margin) || 5) : 20;
        const doc = await PDFLib.PDFDocument.create();
        let cjk;
        try { cjk = await C.cjkFont(doc); }
        catch (e) { cjk = await doc.embedFont(PDFLib.StandardFonts.Helvetica); }
        const ascii = await doc.embedFont(PDFLib.StandardFonts.Helvetica);
        const fonts = { cjk, ascii };
        const W = 595.28, H = 841.89, margin = marginMm * 72 / 25.4, leading = size * lineHeight;
        const lines = wrapTextByWidth(text, Math.max(30, W - 2 * margin), s => safeTextWidth(fonts, s, size));
        let page = null, y = 0;
        const addPage = () => { page = doc.addPage([W, H]); y = H - margin - size; };
        if (!lines.length) addPage();
        for (const line of lines) {
          if (!page || y < margin) addPage();
          drawPdfTextSafe(page, fonts, line, { x:margin, y, size, color:PDFLib.rgb(0, 0, 0) });
          y -= leading;
        }
        return await doc.save({ useObjectStreams:true });
      }
      async function buildImagePdf(text, p) {
        const custom = !!p.custom;
        const size = custom ? Math.max(5, Number(p.fontSize) || 10) : 12;
        const lineHeight = custom ? Math.max(1, Number(p.lineHeight) || 1.3) : 1.8;
        const marginMm = custom ? Math.max(0, Number(p.margin) || 5) : 15;
        const scale = 2;
        const W = 595.28, H = 841.89;
        const Wpx = Math.round(W * scale), Hpx = Math.round(H * scale);
        const marginPx = marginMm * 72 / 25.4 * scale;
        const sizePx = size * scale, leadingPx = sizePx * lineHeight;
        const fontFamily = '"Microsoft YaHei","Noto Sans CJK SC",sans-serif';
        const probe = document.createElement('canvas').getContext('2d');
        probe.font = `${sizePx}px ${fontFamily}`;
        const lines = wrapTextByWidth(text, Math.max(60, Wpx - 2 * marginPx), s => probe.measureText(s).width);
        const perPage = Math.max(1, Math.floor((Hpx - 2 * marginPx) / leadingPx));
        const pageCount = Math.max(1, Math.ceil(lines.length / perPage));
        const doc = await PDFLib.PDFDocument.create();
        for (let i = 0; i < pageCount; i++) {
          const c = document.createElement('canvas');
          c.width = Wpx; c.height = Hpx;
          const g = c.getContext('2d');
          g.fillStyle = '#fff'; g.fillRect(0, 0, Wpx, Hpx);
          g.font = `${sizePx}px ${fontFamily}`;
          g.fillStyle = '#000'; g.textBaseline = 'top';
          let y = marginPx;
          for (const line of lines.slice(i * perPage, (i + 1) * perPage)) { g.fillText(line, marginPx, y); y += leadingPx; }
          const img = await doc.embedPng(base64ToBytes(c.toDataURL('image/png').split(',')[1] || ''));
          const pg = doc.addPage([W, H]);
          pg.drawImage(img, { x:0, y:0, width:W, height:H });
          c.width = 0; c.height = 0;
        }
        return await doc.save({ useObjectStreams:true });
      }
      function openTextPrintWindow(text, p) {
        const custom = !!p.custom;
        const size = custom ? Math.max(5, Number(p.fontSize) || 10) : 12;
        const lineHeight = custom ? Math.max(1, Number(p.lineHeight) || 1.3) : 1.8;
        const rawMargin = Number(p.margin);
        const marginMm = Number.isFinite(rawMargin) ? Math.max(0, rawMargin) : (custom ? 5 : 20);
        const iframe = document.createElement('iframe');
        iframe.setAttribute('aria-hidden', 'true');
        iframe.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;border:0;opacity:0;pointer-events:none';
        document.body.appendChild(iframe);
        const win = iframe.contentWindow;
        const doc = win.document;
        doc.open();
        doc.write('<!doctype html><html><head><meta charset="utf-8"><title>文本转PDF · 打印</title><style>'
          + '@page{margin:0}'
          + `body{margin:0;padding:${marginMm}mm;background:#fff;color:#000;font-family:"Microsoft YaHei","Noto Sans CJK SC",sans-serif}`
          + `#content{white-space:pre-wrap;overflow-wrap:break-word;word-break:break-word;font-size:${size}pt;line-height:${lineHeight}}`
          + '</style></head><body><div id="content"></div></body></html>');
        doc.close();
        doc.getElementById('content').textContent = text;
        let done = false;
        const cleanup = () => {
          if (done) return;
          done = true;
          try { win.removeEventListener('afterprint', cleanup); } catch (e) {}
          setTimeout(() => { if (iframe.parentNode) iframe.parentNode.removeChild(iframe); }, 1000);
        };
        try { win.addEventListener('afterprint', cleanup); } catch (e) {}
        setTimeout(cleanup, 60000);
        setTimeout(() => { try { win.focus(); win.print(); } catch (e) { cleanup(); } }, 200);
        C.toast('已调用浏览器打印，请在打印对话框中另存为 PDF');
        return true;
      }
      function signaturePageNumbers(text, total) {
        const raw = String(text || '').trim();
        if (!raw) return Array.from({ length: total }, (_, i) => i + 1);
        const list = C.parseRange(raw, total);
        if (!list.length) throw new Error('没有匹配的签名页码：' + raw);
        return list;
      }
      async function drawSignatureOnPage(doc, pg, p) {
        const { width, height } = pg.getSize();
        const x = clampSignaturePercent(p.x ?? 80);
        const y = clampSignaturePercent(p.y ?? 9);
        const cx = width * x / 100, cy = height * y / 100;
        if (p.type === 'image') {
          if (!p.imageData) throw new Error('请先上传图片签名或印章');
          const img = await doc.embedPng(base64ToBytes(p.imageData));
          const w = width * Math.max(5, Math.min(60, Number(p.imageWidth ?? 18))) / 100;
          const h = w * img.height / img.width;
          pg.drawImage(img, { x:cx - w / 2, y:cy - h / 2, width:w, height:h, opacity:Math.max(0.05, Math.min(1, Number(p.imageOpacity ?? 1))) });
        } else {
          const text = String(p.text || '已签名');
          const size = Math.max(8, Math.min(72, Number(p.fontSize ?? 16)));
          const [r, g, b] = hexRgb(p.color);
          const bold = !!p.bold;
          const cjk = /[^\x00-\xff]/.test(text);
          const font = cjk ? await C.textFont(doc, text) : await doc.embedFont(bold ? PDFLib.StandardFonts.HelveticaBold : PDFLib.StandardFonts.Helvetica);
          const tw = font.widthOfTextAtSize(text, size);
          const tx = cx - tw / 2, ty = cy;
          if (bold && cjk) pg.drawText(text, { x:tx + 0.4, y:ty + 0.3, size, font, color:PDFLib.rgb(r, g, b) });
          pg.drawText(text, { x:tx, y:ty, size, font, color:PDFLib.rgb(r, g, b) });
        }
      }

      function fmtSize(n) { if (!n) return '0 B'; const u=['B','KB','MB','GB']; let i=0; while(n>=1024 && i<3){n/=1024;i++;} return n.toFixed(i?1:0)+' '+u[i]; }
      function fmtTime(ts) { try { return new Date(ts).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}); } catch(e){ return ''; } }
      function extLabel(name) { const e=(name.split('.').pop()||'').toLowerCase(); return e.toUpperCase().slice(0,4)||'FILE'; }
      function extClass(name) { const e=extLabel(name); return e==='PDF'?'pdf':IMAGE_EXTS.includes(e)?'img':isTextExt(e)?'text':'other'; }
      function kindOf(name) { const e=extLabel(name); return e==='PDF'?'pdf':IMAGE_EXTS.includes(e)?'image':isTextExt(e)?'text':'other'; }
      function statusText(s) { return {queued:'待运行',running:'运行中',done:'完成',error:'失败'}[s]||s; }

      function kindOfFile(f) {
        if (!f) return 'other';
        const mime = String(f.type || '').toLowerCase();
        const ext = (String(f.name || '').split('.').pop() || '').toLowerCase();
        if (mime === 'application/pdf' || ext === 'pdf') return 'pdf';
        if (mime.startsWith('image/') || IMAGE_EXTS.includes(ext.toUpperCase())) return 'image';
        if (mime.startsWith('text/') || isTextExt(ext)) return 'text';
        return 'other';
      }
      function addFiles(list) {
        let added = 0;
        let skipped = 0;
        for (const f of list) {
          const kind = kindOfFile(f);
          if (kind === 'other') { skipped++; continue; }
          if (files.value.some(x => x.name===f.name && x.size===f.size)) continue;
          const file = { id:uid(), name:f.name, size:f.size, time:f.lastModified||Date.now(), kind, bytes:null };
          files.value.push(file); added++;
          const sel = new Set(selected.value); sel.add(file.id); selected.value = sel;
          C.readFile(f)
            .then(async bytes => {
              file.bytes = Array.from(bytes);
              const pageCount = kind === 'pdf' ? await C.getPageCount(bytes) : null;
              if (pageCount) file.pages = pageCount;
            })
            .catch(() => { C.toast('读取失败：'+f.name); });
        }
        if (added) C.toast(`已添加 ${added} 个文件`);
        if (skipped) C.toast(`已跳过 ${skipped} 个不支持的文件，仅支持 PDF、图片和文本/代码文件`);
      }
      function pickFiles() {
        const i = document.createElement('input');
        i.type='file'; i.multiple=true;
        i.accept=['.pdf',...IMAGE_EXTS.map(e=>'.'+e.toLowerCase()),...TEXT_EXTS.map(e=>'.'+e.toLowerCase()),'application/pdf','image/*','text/*'].join(',');
        i.onchange=()=>i.files&&i.files.length&&addFiles(Array.from(i.files));
        i.click();
      }
      function openHttpLoad() {
        openOverlay({show:true,type:'http',title:'🌐 从 HTTP 加载 PDF（二进制）',params:[],form:{url:'',useProxy:false},payload:{files:[]},error:'',outputs:[],wide:false});
      }
      function openTextComposer() {
        openOverlay({show:true,type:'textComposer',title:'📝 输入文本生成临时文件',params:[],form:{name:'新建文本.txt',text:''},payload:{files:[]},error:'',outputs:[],wide:false});
      }
      function confirmTextComposer() {
        const d=dialog.value; d.error='';
        const text=String(d.form.text||'');
        if (!text.trim()) { d.error='请输入文本内容'; return; }
        let name=String(d.form.name||'').trim()||'新建文本.txt';
        if (!/\.[^.]+$/.test(name)) name += '.txt';
        const base=name.replace(/\.[^.]+$/,'')||'新建文本';
        let candidate=name, i=2;
        while (files.value.some(f=>f.name===candidate)) candidate=`${base}-${i++}.txt`;
        const bytes=Array.from(new TextEncoder().encode(text));
        const file={id:uid(),name:candidate,size:bytes.length,time:Date.now(),kind:'text',bytes};
        files.value.push(file);
        const sel=new Set(selected.value); sel.add(file.id); selected.value=sel;
        closeDialog();
        C.toast(`已添加临时文本：${candidate}`);
      }
      async function loadHttpPdf() {
        const d=dialog.value; d.error='';
        try {
          const url=d.form.url||'';
          const bytes=await C.readHttpPdf(url, { useProxy: !!d.form.useProxy });
          let name='remote.pdf';
          try { const u=new URL(url, location.href); name=decodeURIComponent(u.pathname.split('/').filter(Boolean).pop()||'remote.pdf'); } catch (e) {}
          if (!/\.pdf$/i.test(name)) name += '.pdf';
          if (files.value.some(x=>x.name===name && x.size===bytes.length)) { closeDialog(); C.toast('该文件已在列表中：'+name); return; }
          const file={id:uid(),name,size:bytes.length,time:Date.now(),kind:'pdf',bytes:Array.from(bytes)};
          files.value.push(file);
          const sel=new Set(selected.value); sel.add(file.id); selected.value=sel;
          const pages=await C.getPageCount(bytes); if (pages) file.pages=pages;
          closeDialog(); C.toast(`已加载 ${name} · ${pages||'?'} 页`);
        } catch(e) { d.error=C.errMsg(e); }
      }
      function onDrop(e) { dragOver.value=false; const fs = Array.from(e.dataTransfer.files||[]); if (fs.length) addFiles(fs); }
      function onPaste(e) { const fs = Array.from(e.clipboardData&&e.clipboardData.files||[]); if (fs.length) { e.preventDefault(); addFiles(fs); } }
      function removeFile(id) { files.value = files.value.filter(f=>f.id!==id); selected.value.delete(id); }
      function clearFiles() { files.value=[]; selected.value.clear(); C.toast('文件列表已清空'); }
      function toggleSelect(id) { const s=new Set(selected.value); s.has(id)?s.delete(id):s.add(id); selected.value=s; }
      function moveFile(id, delta) {
        const list = visibleFiles.value;
        const from = list.findIndex(f => f.id === id);
        const to = from + delta;
        if (from < 0 || to < 0 || to >= list.length) return;
        const next = files.value.slice();
        const i = next.findIndex(f => f.id === list[from].id);
        const j = next.findIndex(f => f.id === list[to].id);
        [next[i], next[j]] = [next[j], next[i]];
        files.value = next;
      }
      function moveFileUp(id) { moveFile(id, -1); }
      function moveFileDown(id) { moveFile(id, 1); }
      function toggleSelectAll() { const ids=visibleFiles.value.map(f=>f.id); selected.value = selected.value.size===ids.length ? new Set() : new Set(ids); }
      function resetFilters() { keyword.value=''; category.value='all'; }

      function canUse(t) { if (!selectedFiles.value.length) return false; const allowed = accepts(t); return selectedFiles.value.some(f => allowed.includes(extLabel(f.name))); }
      function orderedFiles(fs) {
        const index = new Map(visibleFiles.value.map((f, i) => [f.id, i]));
        return [...fs].sort((a, b) => (index.get(a.id) ?? Infinity) - (index.get(b.id) ?? Infinity));
      }
      function openTool(t) {
        const fs = orderedFiles(selectedFiles.value.filter(f => accepts(t).includes(extLabel(f.name))));
        const defs = PARAMS[t.name] || [];
        const form = {}; defs.forEach(p => form[p.key]=p.def);
        if (t.name==='signature' && fs[0] && fs[0].pages) { form.previewSource='pdf'; form.previewPage=1; }
        const wide = t.name==='watermark' || t.name==='signature';
        openOverlay({ show:true, type:'params', title:t.icon+' '+t.title, params:defs, form, payload:{tool:t.name,files:fs}, error:'', outputs:[], wide });
        if (t.name==='watermark') refreshWatermarkPreview();
      }
      function editTask(task) {
        const t = toolOf(task); const defs = PARAMS[task.tool]||[];
        const form = {...task.params}; defs.forEach(p => { if (form[p.key]===undefined) form[p.key]=p.def; });
        fsForTask(task).then(fs => {
          const ordered = orderedFiles(fs);
          if (task.tool==='signature' && task.params.previewSource===undefined && ordered[0] && ordered[0].pages) { form.previewSource='pdf'; form.previewPage=1; }
          const wide = task.tool==='watermark' || task.tool==='signature';
          openOverlay({show:true,type:'params',title:'✎ 编辑任务 · '+t.title,params:defs,form,payload:{tool:task.tool,files:ordered,editId:task.id},error:'',outputs:[],wide});
          if (task.tool==='watermark') refreshWatermarkPreview();
        });
      }
      async function fsForTask(task) {
        const out=[];
        for (const name of task.fileNames) { const f=files.value.find(x=>x.name===name); if (f) out.push(f); }
        return out;
      }
      function openOverlay(next) {
        if (dialog.value.show) dialogStack.value.push(dialog.value);
        dialog.value = next;
      }
      function closeDialog() {
        const previous = dialogStack.value.pop();
        if (previous) {
          syncPreviewZoom(previous);
          dialog.value = previous;
          return;
        }
        dialog.value.show=false;
        watermarkPreview.value.seq++;
        if (watermarkPreview.value.url) { URL.revokeObjectURL(watermarkPreview.value.url); watermarkPreview.value.url=''; }
      }
      function confirmParams(runNow) {
        const d=dialog.value;
        if (!d.payload.files.length) { d.error='请先选择文件'; return; }
        if (d.payload.tool==='protect') {
          if (!d.form.password) { d.error='请输入新密码'; return; }
          if (d.form.password!==d.form.confirmPassword) { d.error='两次输入的密码不一致'; return; }
        }
        if (d.payload.tool==='signature' && d.form.type==='image' && !d.form.imageData) { d.error='请先上传图片签名或印章'; return; }
        const editId=d.payload.editId;
        const task = { id: editId||uid(), tool:d.payload.tool, params:{...d.form}, fileNames:d.payload.files.map(f=>f.name), status:'queued', progress:0, error:'', outputs:[], time:new Date().toLocaleString('zh-CN'), _files:d.payload.files.map(f=>({name:f.name,bytes:new Uint8Array(f.bytes)})) };
        if (editId) { const i=tasks.value.findIndex(t=>t.id===editId); if (i>=0) tasks.value.splice(i,1,task); }
        else tasks.value.push(task);
        closeDialog();
        C.toast(runNow ? (editId?'任务已更新并执行':'任务已添加并执行') : (editId?'任务已更新':'任务已添加到右侧'));
        if (runNow) startTask(task);
      }
      function removeTask(id) { tasks.value=tasks.value.filter(t=>t.id!==id); }
      function startTask(t) {
        const task = tasks.value.find(x => x.id === t.id) || t;
        if (task.status==='running') return;
        runTask(task, snapshotFiles(task));
      }
      function startAll() { runnable.value.slice().forEach(t => runTask(t, snapshotFiles(t))); }
      function snapshotFiles(task) {
        const fs = task._files || []; task._files=null;
        return fs.length ? fs : task.fileNames.map(name => files.value.find(f=>f.name===name)).filter(Boolean).map(f=>f.bytes && f.bytes.length ? {name:f.name,bytes:new Uint8Array(f.bytes)} : null);
      }

      async function runTask(task, fsOverride) {
        task.status='running'; task.progress=5; task.error=''; task.outputs=[];
        try {
          const fs = fsOverride || await taskFiles(task);
          const results = [];
          const multi = fs.length>1 && task.tool!=='merge' && task.tool!=='image-to-pdf' && task.tool!=='long-image-to-pdf' && task.tool!=='merge-long-image';
          const groups = multi ? fs.map(f=>({ files:[f], label:true })) : (fs.length ? [{files:fs,label:false}] : []);
          for (let g=0; g<groups.length; g++) {
            const group = groups[g];
            const base = g/groups.length, span = 1/groups.length;
            const res = await execute(task.tool, group.files, task.params, p => task.progress=Math.round(base*100 + p*span));
            // 多文件任务逐个处理时，用各自源文件名生成输出名。
            // 分号拆分已在 execute 内按「源文件名_拆分-序号」命名，保留原样。
            res.forEach((o, oi) => results.push(group.label && task.tool!=='split' ? renameTaskOutput(o, group.files[0], task.tool, oi, res.length) : o));
          }
          task.outputs = results; task.progress=100; task.status='done'; C.toast(`完成：${toolOf(task).title}`);
        } catch(e) { task.status='error'; task.error=C.errMsg(e); }
      }
      async function taskFiles(task) {
        const out=[];
        for (const name of task.fileNames) {
          let f=files.value.find(x=>x.name===name);
          if (!f) throw new Error('文件「'+name+'」已不在文件列表中，请重新添加');
          if (!f.bytes || !f.bytes.length) throw new Error('文件「'+name+'」数据已失效，请重新添加');
          out.push({name:f.name,bytes:new Uint8Array(f.bytes)});
        }
        return out;
      }
      async function execute(tool, fs, p, tick) {
        const bytes0=fs[0].bytes; const pwd=p.unlockPassword||undefined;
        const load = (bytes) => PDFLib.PDFDocument.load(bytes, pwd ? { password:pwd, ignoreEncryption:true } : { throwOnInvalidObject:false });
        const toolTitles = { merge:'合并', split:'拆分', rotate:'旋转', rearrange:'重排', 'add-blank':'插入空白页', 'delete-pages':'删除页面', protect:'加密', unlock:'解密', metadata:'元数据', 'page-numbers':'页码', watermark:'水印', signature:'签名或印章', grayscale:'灰度', 'pdf-to-image':'转图片', 'merge-long-image':'合并长图', 'image-to-pdf':'转PDF', 'long-image-to-pdf':'长图转PDF', 'text-to-pdf':'文本转PDF', 'extract-images':'提取图片', 'pdf-to-text':'转文字', compress:'压缩', repair:'修复' };
        const baseName = (f) => f.name.replace(/\.[^.]+$/, '') || f.name;
        const saveName = (ext, f=fs[0]) => tool==='merge' ? `合并.${ext}` : tool==='merge-long-image' ? (fs.length>1 ? `合并长图.${ext}` : `${baseName(f)}_合并长图.${ext}`) : `${baseName(f)}_${toolTitles[tool]||tool}.${ext}`;
        tick(20);
        if (tool==='merge') {
          if (fs.length<2) throw new Error('合并至少需要 2 个 PDF');
          const out=await PDFLib.PDFDocument.create();
          for (let i=0;i<fs.length;i++) { const doc=await load(fs[i].bytes); const pages=await out.copyPages(doc, doc.getPageIndices()); pages.forEach(pg=>out.addPage(pg)); tick(20+Math.round(70*(i+1)/fs.length)); }
          return [{name:saveName('pdf'),bytes:await out.save()}];
        }
        if (tool==='split') {
          const doc=await load(bytes0); const all=doc.getPageIndices();
          const groups = p.pages ? C.parseRangeGroups(p.pages, all.length) : null;
          const ranges = groups || (p.pages ? [C.parseRange(p.pages, all.length)] : [Array.from({length:all.length},(_,i)=>i+1)]);
          if (!ranges.length || ranges.some(r=>!r.length)) throw new Error('没有匹配的页码');
          const mk = async (pages) => { const o=await PDFLib.PDFDocument.create(); (await o.copyPages(doc, pages.map(x=>x-1))).forEach(pg=>o.addPage(pg)); return await o.save(); };
          // 分号拆分始终带上源文件名，避免多个源文件产生同名输出互相覆盖。
          const groupPrefix = `${baseName(fs[0])}_`;
          if (groups) {
            // 每个分号组先合并成一个 PDF，避免逐页输出造成重复文件。
            const built=[];
            for (let gi=0;gi<groups.length;gi++) {
              built.push({ name: `${groupPrefix}拆分-${String(gi+1).padStart(2,'0')}.pdf`, bytes:await mk(groups[gi]) });
              tick(20+Math.round(70*(gi+1)/groups.length));
            }
            if (p.splitMode==='individual') {
              const zip=new JSZip();
              built.forEach(o => zip.file(o.name, o.bytes));
              return [{name:saveName('zip'),bytes:await zip.generateAsync({type:'uint8array'})}];
            }
            return built;
          }
          const picked = ranges[0].map(x=>x-1);
          const pagePad = Math.max(2, String(all.length).length);
          if (p.splitMode==='individual') { const zip=new JSZip(); for (const i of picked) { const o=await PDFLib.PDFDocument.create(); o.addPage((await o.copyPages(doc,[i]))[0]); zip.file(`${baseName(fs[0])}_第${String(i+1).padStart(pagePad,'0')}页.pdf`, await o.save()); tick(30+Math.round(60*(picked.indexOf(i)+1)/picked.length)); } return [{name:saveName('zip'),bytes:await zip.generateAsync({type:'uint8array'})}]; }
          const out=await PDFLib.PDFDocument.create(); (await out.copyPages(doc, picked)).forEach(pg=>out.addPage(pg)); tick(90); return [{name:saveName('pdf'),bytes:await out.save()}];
        }
        if (tool==='add-blank') {
          const doc=await load(bytes0); const n=doc.getPageCount(); let size;
          const sizeMap={ a4:[595.28,841.89], letter:[612,792] };
          if (p.sizeSource==='a4' || p.sizeSource==='letter') size=sizeMap[p.sizeSource];
          else { const first=doc.getPage(0); const s=first.getSize(); size=[s.width,s.height]; }
          const count=Math.max(1, Math.min(1000, Number(p.count)||1));
          let at=0;
          if (p.position==='end') at=n;
          else if (p.position==='after') { const target=Math.floor(Number(p.afterPage)||1); if (target<1 || target>n) throw new Error('指定页需在 1 到 '+n+' 之间'); at=target; }
          const final=await PDFLib.PDFDocument.create();
          const copied=await final.copyPages(doc, doc.getPageIndices());
          const addBlanks=()=>{ for (let i=0;i<count;i++) final.addPage(size); };
          for (let i=0;i<n;i++) {
            if (i===at) addBlanks();
            final.addPage(copied[i]);
          }
          if (at===n) addBlanks();
          tick(90); return [{name:saveName('pdf'),bytes:await final.save()}];
        }
        if (tool==='delete-pages') {
          const doc=await load(bytes0); const n=doc.getPageCount();
          if (!String(p.pages||'').trim()) throw new Error('请输入要删除的页码范围');
          const del=C.parseRange(p.pages, n);
          if (!del.length) throw new Error('没有匹配的页码');
          const keep=Array.from({length:n},(_,i)=>i).filter(i=>!del.includes(i+1));
          if (!keep.length) throw new Error('不能删除所有页面');
          const out=await PDFLib.PDFDocument.create(); (await out.copyPages(doc, keep)).forEach(pg=>out.addPage(pg));
          tick(90); return [{name:saveName('pdf'),bytes:await out.save()}];
        }
        if (tool==='rotate') {
          const doc=await load(bytes0); doc.getPages().forEach(pg=>pg.setRotation(PDFLib.degrees((pg.getRotation().angle + Number(p.angle||90))%360))); tick(70); return [{name:saveName('pdf'),bytes:await doc.save()}]
        }
        if (tool==='rearrange') {
          const doc=await load(bytes0); const n=doc.getPageCount();
          const order = p.order ? (C.parsePartialOrder(p.order, n) || C.parseOrder(p.order, n)) : doc.getPageIndices();
          const src=await load(bytes0); const out=await PDFLib.PDFDocument.create(); (await out.copyPages(src,order)).forEach(pg=>out.addPage(pg)); tick(80); return [{name:saveName('pdf'),bytes:await out.save()}];
        }
        if (tool==='protect') {
          if (!p.password) throw new Error('请输入新密码');
          if (p.password!==p.confirmPassword) throw new Error('两次输入的密码不一致');
          if (typeof window.PdfEncrypt?.encryptPDF !== 'function') throw new Error('加密组件未加载，请刷新页面重试');
          try { const bytes=await window.PdfEncrypt.encryptPDF(bytes0, p.password, p.password+'owner'); tick(80); return [{name:saveName('pdf'),bytes}]; }
          catch(e) { throw new Error('加密失败：'+C.errMsg(e)); }
        }
        if (tool==='unlock') {
          if (typeof window.PdfEncrypt?.decryptPDF !== 'function') throw new Error('解密组件未加载，请刷新页面重试');
          try { const bytes=await window.PdfEncrypt.decryptPDF(bytes0, p.password||''); tick(80); return [{name:saveName('pdf'),bytes}]; }
          catch(e) { throw new Error('无法解密：'+C.errMsg(e)); }
        }
        if (tool==='metadata') {
          const doc=await load(bytes0);
          ['title','author','subject','creator','producer'].forEach(k=>{ if(p[k]) doc['set'+k[0].toUpperCase()+k.slice(1)](String(p[k])); });
          if (p.keywords) doc.setKeywords(String(p.keywords).split(/[,，]/).map(x=>x.trim()).filter(Boolean));
          doc.setModificationDate(new Date()); tick(80); return [{name:saveName('pdf'),bytes:await doc.save()}];
        }
        if (tool==='grayscale') {
          const out = await PDFLib.PDFDocument.create();
          let done = 0;
          await C.renderPages(bytes0, 1.5, pwd, {
            onPage: async (canvas, pageNo, pageTotal) => {
              const ctx = canvas.getContext('2d');
              const imgData = ctx.getImageData(0,0,canvas.width,canvas.height); const data = imgData.data;
              for (let j=0;j<data.length;j+=4) { const v=data[j]*0.299+data[j+1]*0.587+data[j+2]*0.114; data[j]=data[j+1]=data[j+2]=v; }
              ctx.putImageData(imgData,0,0);
              const url = canvas.toDataURL('image/jpeg',0.75);
              const img = await out.embedJpg(url);
              const page = out.addPage([canvas.width,canvas.height]);
              page.drawImage(img,{x:0,y:0,width:canvas.width,height:canvas.height});
              done++;
              tick(20+Math.round(70*done/(pageTotal||1)));
              await new Promise(resolve => setTimeout(resolve, 0));
            }
          });
          return [{name:saveName('pdf'),bytes:await out.save()}];
        }
        if (tool==='text-to-pdf') {
          let text = decodeTextBytes(fs[0].bytes);
          if (p.trimBlankLines) text = text.split(/\r?\n/).filter(line => line.trim() !== '').join('\n');
          if (p.mode === 'print') {
            openTextPrintWindow(text, p);
            tick(90);
            return [];
          }
          const bytes = p.mode === 'image' ? await buildImagePdf(text, p) : await buildTextPdf(text, p);
          tick(90);
          return [{ name:saveName('pdf'), bytes }];
        }
        if (tool==='page-numbers' || tool==='watermark' || tool==='signature') {
          const doc=await load(bytes0);
          const pages=doc.getPages();
          const hex=(c)=>{ const m=/^#?([0-9a-f]{6})$/i.exec(c||''); if(!m) return [0,0,0]; const n=parseInt(m[1],16); return [((n>>16)&255)/255,((n>>8)&255)/255,(n&255)/255]; };
          const fmtNum=(n,total)=>String(p.format||'{n}').replace('{n}',n).replace('{total}',total);
          const sigTargets = tool==='signature' ? new Set(signaturePageNumbers(p.pages, pages.length)) : null;
          for (let i=0;i<pages.length;i++) {
            const pg=pages[i]; const {width,height}=pg.getSize();
            if (tool==='page-numbers') {
              const text=fmtNum(i+1,pages.length); const size=11; const margin=30;
              const font=await C.textFont(doc,text);
              const tw=font.widthOfTextAtSize(text,size); const th=font.heightAtSize(size,{descender:false});
              const xByPos={ 'top-left':margin, 'top-center':(width-tw)/2, 'top-right':width-tw-margin,
                             'bottom-left':margin, 'bottom-center':(width-tw)/2, 'bottom-right':width-tw-margin };
              const yByPos={ 'top-left':height-margin-th, 'top-center':height-margin-th, 'top-right':height-margin-th,
                             'bottom-left':margin, 'bottom-center':margin, 'bottom-right':margin };
              const key=p.position||'bottom-center';
              pg.drawText(text,{x:xByPos[key]??(width-tw)/2,y:yByPos[key]??margin,size,font,color:PDFLib.rgb(0.2,0.2,0.2)});
            }
            else if (tool==='watermark') {
              const [r,g,b]=hex(p.color);
              const text=p.text||'水印文字';
              const font=await C.textFont(doc,text);
              const size=Number(p.fontSize??18);
              const tw=font.widthOfTextAtSize(text,size);
              const th=font.heightAtSize(size);
              for (const c of watermarkLayout(p,width,height,tw,th)) {
                const m=watermarkTextMatrix(font,text,size,Number(p.rotation??-45));
                pg.drawText(text,{x:c.x+m.x,y:c.y+m.y,size,font,color:PDFLib.rgb(r,g,b),rotate:m.rotate,opacity:Number(p.opacity??0.2)});
              }
            }
            else if (tool==='signature') { if (sigTargets.has(i+1)) await drawSignatureOnPage(doc, pg, p); }
            tick(20+Math.round(70*(i+1)/pages.length));
          }
          return [{name:saveName('pdf'),bytes:await doc.save({useObjectStreams:true})}];
        }
        if (tool==='pdf-to-text') {
          if (p.extractionMode==='ocr') C.toast('当前离线环境未内置 OCR 引擎，已使用文本提取');
          const text=await C.extractText(bytes0, pwd); tick(90); return [{name:saveName('txt'),bytes:new TextEncoder().encode(text)}];
        }
        if (tool==='compress') {
          const compressForWorkbench = window.CompressCompat.compressForWorkbench;
          const compressParams = {
            jpegQ:Number(p.jpegQ)||80,
            rasterizeAll:!!p.rasterizeAll, jpegEncoder:p.jpegEncoder||'jsquash', pngEncoder:p.pngEncoder||'auto',
            password:pwd
          };
          if (p.targetDpi !== undefined) compressParams.targetDpi = Number(p.targetDpi);
          else if (p.maxDim !== undefined) compressParams.maxDim = Number(p.maxDim);
          const res = await compressForWorkbench(bytes0, compressParams, v=>tick(10+Math.round(80*v)));
          return [{name:saveName('pdf'),bytes:res.bytes,compression:res.compression,stats:res.stats}];
        }
        if (tool==='repair') {
          const bytes = pwd ? await window.PdfEncrypt.decryptPDF(bytes0, pwd) : bytes0.slice();
          const doc=await PDFLib.PDFDocument.load(bytes,{throwOnInvalidObject:false}); tick(80); return [{name:saveName('pdf'),bytes:await doc.save({useObjectStreams:true})}];
        }
        if (tool==='merge-long-image') {
          const dpi=Math.max(50,Math.min(500,Number(p.dpi==='custom'?p.dpiCustom:p.dpi)||150));
          const fmt=p.format==='png'?'png':'jpg'; const ext=fmt==='png'?'png':'jpg';
          const quality=Math.max(1,Math.min(100,Number(p.jpgQuality)||80))/100;
          const useJsquash=fmt==='jpg' && !!p.useJsquash;
          const useUpng=fmt==='png' && !!p.useUpng;
          const outputWidth=Math.max(0,Math.floor(Number(p.outputWidth)||0));
          const pagesText=String(p.pages||'').trim();
          const zip=new JSZip(); const out=[]; const usedNames=new Set();
          for (let fi=0;fi<fs.length;fi++) {
            const f=fs[fi];
            const count=await C.getPageCount(f.bytes,pwd);
            let pages;
            if (pagesText) {
              pages=count ? C.parseRange(pagesText,count) : [];
              if (!pages.length) throw new Error(`文件「${f.name}」没有匹配的页码：${pagesText}`);
            }
            let canvas=null;
            try {
              const rendered=await C.renderLongImage(f.bytes,dpi/72,pwd,{
                ...(pages ? {pages} : {}),
                outputWidth,
                onProgress:(pageNo,pageTotal)=>tick(20+Math.round(70*((fi+(pageTotal?pageNo/pageTotal:0))/fs.length)))
              });
              canvas=rendered.canvas;
              const imgBytes=useUpng
                ? await C.canvasToBytes(canvas,fmt,{upng:true})
                : await C.canvasToBytes(canvas,fmt,{quality,useJsquash});
              const base=baseName(f);
              let entryName=`${base}_长图.${ext}`;
              if (usedNames.has(entryName)) {
                let seq=2;
                while (usedNames.has(`${base}_长图-${seq}.${ext}`)) seq++;
                entryName=`${base}_长图-${seq}.${ext}`;
              }
              usedNames.add(entryName);
              out.push({name:entryName,bytes:imgBytes,width:rendered.width,height:rendered.height});
              if (p.outputMode!=='separate') zip.file(entryName,imgBytes);
            } finally {
              if (canvas) { canvas.width=0; canvas.height=0; }
            }
          }
          tick(95);
          if (p.outputMode==='separate') return out;
          return [{name:saveName('zip'),bytes:await zip.generateAsync({type:'uint8array'})}];
        }
        if (tool==='pdf-to-image' || tool==='extract-images') {
          if (tool==='pdf-to-image') {
            const dpi=Math.max(50,Math.min(500,Number(p.dpi==='custom'?p.dpiCustom:p.dpi)||150));
            const fmt=p.format==='png'?'png':'jpg'; const ext=fmt==='png'?'png':'jpg';
            const quality=Math.max(1,Math.min(100,Number(p.jpgQuality)||80))/100;
            const useJsquash = fmt==='jpg' && !!p.useJsquash;
            const useUpng = fmt==='png' && !!p.useUpng;
            const outputWidth=Math.max(0,Math.floor(Number(p.outputWidth)||0));
            const totalPages=await C.getPageCount(bytes0,pwd);
            const parsedPages=String(p.pages||'').trim()?C.parseRange(p.pages,totalPages):[];
            if (String(p.pages||'').trim() && !parsedPages.length) throw new Error('没有匹配的页码：' + p.pages);
            const imagePad=Math.max(2,String(totalPages).length);
            const zip=new JSZip(); const out=[];
            const renderOpts = parsedPages.length ? { pages:parsedPages } : {};
            const total=parsedPages.length || totalPages;
            // 逐页渲染并立即编码，避免几十页 canvas 同时堆积占用主线程和内存。
            await C.renderPages(bytes0,dpi/72,pwd,{
              ...renderOpts,
              onPage: async (canvas, pageNo) => {
                const target=outputWidth>0 ? C.resizeCanvasToWidth(canvas,outputWidth) : canvas;
                const bytes=useUpng
                  ? await C.canvasToBytes(target,fmt,{upng:true})
                  : await C.canvasToBytes(target,fmt,{quality,useJsquash});
                const name=`${baseName(fs[0])}-${String(pageNo).padStart(imagePad,'0')}.${ext}`;
                zip.file(name,bytes); out.push({name,bytes,width:target.width,height:target.height});
                if (target!==canvas) { target.width=0; target.height=0; }
                tick(20+Math.round(70*out.length/total));
                // 每页编码后让出主线程，进度条和页面交互才能实时刷新。
                await new Promise(resolve => setTimeout(resolve, 0));
              }
            });
            if (p.outputMode==='separate') return out;
            return [{name:saveName('zip'),bytes:await zip.generateAsync({type:'uint8array'})}];
          }
          const extractImagesForWorkbench = window.ImageExtract.extractImagesForWorkbench;
          const fmt=p.format==='jpg'?'jpg':'png'; const ext=fmt==='png'?'png':'jpg';
          const quality=Math.max(1,Math.min(100,Number(p.jpgQuality)||80))/100;
          const useJsquash=fmt==='jpg' && !!p.useJsquash;
          const useUpng=fmt==='png' && !!p.useUpng;
          const maxWidth=Math.max(0,Math.floor(Number(p.maxWidth)||0));
          const res=await extractImagesForWorkbench(bytes0, pwd, {
            format:fmt, quality, useJsquash, useUpng, maxWidth,
            tick:v=>tick(10+Math.round(80*v))
          });
          if (!res.length) throw new Error('未找到可提取的嵌入图片');
          const out=res.map((img,i)=>({name:`${baseName(fs[0])}_图片-${String(i+1).padStart(3,'0')}.${ext}`,bytes:img.bytes,width:img.width,height:img.height}));
          if (p.outputMode==='separate') return out;
          const zip=new JSZip(); out.forEach(o=>zip.file(o.name,o.bytes));
          tick(95); return [{name:saveName('zip'),bytes:await zip.generateAsync({type:'uint8array'})}];
        }
        if (tool==='image-to-pdf') {
          const doc=await PDFLib.PDFDocument.create();
          const sizes={ A3:[841.89,1190.55], A4:[595.28,841.89], A5:[419.53,595.28], Letter:[612,792] };
          const pageSize=p.pageSize||'fit';
          const orientation=p.orientation||'auto';
          const fit=p.fit||'contain';
          const scale=Math.max(0.01, Number(p.scale)||0.75);
          const m=Math.max(0, Math.min(200, Number(p.margin)||0));
          for (let i=0;i<fs.length;i++) {
            const f=fs[i];
            const img = f.name.toLowerCase().endsWith('.png') ? await doc.embedPng(f.bytes) : await doc.embedJpg(f.bytes);
            let pw, ph;
            if (pageSize==='fit') { pw=img.width*scale+m*2; ph=img.height*scale+m*2; }
            else {
              const base=sizes[pageSize];
              if (!base) throw new Error('未知纸张尺寸：'+pageSize);
              const land=orientation==='landscape' || (orientation==='auto' && img.width>img.height);
              pw=land?Math.max(base[0],base[1]):Math.min(base[0],base[1]);
              ph=land?Math.min(base[0],base[1]):Math.max(base[0],base[1]);
            }
            const aw=pw-m*2, ah=ph-m*2;
            if (aw<=0 || ah<=0) throw new Error('边距过大，内容区尺寸必须大于 0');
            let dw=aw, dh=ah;
            if (fit!=='stretch') { const r=Math.min(aw/img.width, ah/img.height); dw=img.width*r; dh=img.height*r; }
            const pg=doc.addPage([pw,ph]);
            pg.drawImage(img, { x:m+(aw-dw)/2, y:m+(ah-dh)/2, width:dw, height:dh });
            tick(20+Math.round(70*(i+1)/fs.length));
          }
          return [{name:saveName('pdf'),bytes:await doc.save()}];
        }
        if (tool==='long-image-to-pdf') {
          if (!window.imgToPdf || typeof window.imgToPdf.longToPdf !== 'function') throw new Error('imgToPdf 未加载，无法切分长图');
          const useCompress = !!p.useCompress;
          const engine = p.engine === 'upng' ? 'upng' : 'jsquash';
          let processImage;
          if (useCompress && engine === 'jsquash') {
            const quality = Math.max(0.01, Math.min(1, (Number(p.jqQuality) || 80) / 100));
            processImage = async (ctx) => C.canvasToBytes(ctx.canvas, 'jpg', { quality, useJsquash: true });
          } else if (useCompress) {
            const colors = Math.max(16, Math.min(256, Number(p.upngColors) || 128));
            processImage = async (ctx) => {
              if (!window.UPNG || typeof window.UPNG.encode !== 'function') throw new Error('UPNG.js 未加载，无法压缩');
              const img = ctx.imageData;
              return new Uint8Array(window.UPNG.encode([img.data.buffer], img.width, img.height, colors));
            };
          }
          const rawQuality = Number(p.sliceQuality);
          const quality = Number.isFinite(rawQuality) && rawQuality > 0 ? Math.min(1, rawQuality) : 0;
          const bytes = await window.imgToPdf.longToPdf(fs.map(f => f.bytes), {
            pageSize: p.pageSize || 'A4',
            orientation: p.orientation === 'landscape' ? 'landscape' : 'portrait',
            margin: Math.max(0, Number(p.margin) || 0),
            bgColor: p.bgColor || '#ffffff',
            searchRatio: Math.max(0, Math.min(0.5, Number(p.searchRatio) || 0)),
            smartCut: !!p.smartCut,
            quality,
            scale: Math.max(0.01, Number(p.scale) || 0.75),
            processImage
          });
          tick(95);
          return [{name:saveName('pdf'),bytes}];
        }
        throw new Error('暂不支持的工具：'+tool);
      }

      function compressionInfo(o) {
        const c = o && o.compression;
        if (!c || !c.originalBytes || !c.outputBytes) return null;
        const ratio = Number(c.ratio);
        if (!Number.isFinite(ratio)) return null;
        return { ratio: ratio, saved: Math.max(0, c.originalBytes - c.outputBytes), original: c.originalBytes, output: c.outputBytes };
      }
      function imageStats(o) {
        const s = o && o.stats;
        if (!s || (!s.totalImages && !s.compressedImages)) return null;
        return { total: Number(s.totalImages || s.photos || 0), compressed: Number(s.compressedImages || s.shrunk || 0) };
      }
      function imageDimension(o) {
        const w = Math.round(Number(o && o.width));
        const h = Math.round(Number(o && o.height));
        return o && isImageOut(o) && w > 0 && h > 0 ? { width: w, height: h } : null;
      }
      function ratioText(v) {
        const n = Number(v) || 0;
        return (n > 0 ? '↓' : n < 0 ? '↑' : '') + Math.abs(n).toFixed(1) + '%';
      }
      function outputMime(o) { const n=o.name.toLowerCase(); if(n.endsWith('.png'))return 'image/png'; if(n.endsWith('.jpg')||n.endsWith('.jpeg'))return 'image/jpeg'; if(n.endsWith('.gif'))return 'image/gif'; if(n.endsWith('.webp'))return 'image/webp'; if(n.endsWith('.bmp'))return 'image/bmp'; if(n.endsWith('.pdf'))return 'application/pdf'; if(n.endsWith('.txt')||n.endsWith('.md')||n.endsWith('.csv'))return 'text/plain;charset=utf-8'; if(n.endsWith('.zip'))return 'application/zip'; return 'application/octet-stream'; }
      function outputUrl(o) { if (!o.url) o.url=URL.createObjectURL(new Blob([o.bytes],{type:outputMime(o)})); return o.url; }
      function isImageOut(o) { return /\.(png|jpe?g|gif|webp|bmp)$/i.test(o.name); }
      function isZipOut(o) { return /\.zip$/i.test(o.name); }
      function isPdfOut(o) { return /\.pdf$/i.test(o.name); }
      function isTextOut(o) { return /\.(txt|md|csv|json)$/i.test(o.name); }
      function hasImageOutputs(outputs) { return outputs.some(isImageOut); }
      function openDetail(t) { openOverlay({show:true,type:'detail',title:'📄 任务详情 · '+toolOf(t).title,outputs:t.outputs,payload:{files:[]},wide:hasImageOutputs(t.outputs)}); }
      function downloadOut(o) { C.download(o.bytes,o.name); }
      function fitImageFactor(stage, img) {
        if (!stage || !img || !img.naturalWidth || !img.naturalHeight) return 1;
        const { width, height } = stage.getBoundingClientRect();
        if (!width || !height) return 1;
        const padding = 24;
        return Math.max(Math.min((width - padding) / img.naturalWidth, (height - padding) / img.naturalHeight, 1), 0.05);
      }
      function applyImageZoom(img, stage, factor, pointer) {
        const sr = stage.getBoundingClientRect();
        const width = img.naturalWidth * factor;
        const height = img.naturalHeight * factor;
        let left;
        let top;
        if (pointer) {
          const rect = img.getBoundingClientRect();
          const ratioX = (pointer.x - rect.left) / rect.width;
          const ratioY = (pointer.y - rect.top) / rect.height;
          left = pointer.x - sr.left - ratioX * width;
          top = pointer.y - sr.top - ratioY * height;
        } else {
          left = (sr.width - width) / 2;
          top = (sr.height - height) / 2;
        }
        img.style.width = `${width}px`;
        img.style.height = `${height}px`;
        img.style.maxWidth = 'none';
        img.style.maxHeight = 'none';
        img.style.objectFit = 'fill';
        img.style.margin = '0';
        img.style.position = 'absolute';
        img.style.left = `${left}px`;
        img.style.top = `${top}px`;
      }
      function syncPreviewZoom(next) {
        imageZoom.value = { mode:'fit', fit:1, scale:1, native:1, panning:false };
        imagePan.active = false; imagePan.pointerId = null; imagePan.pointers.clear(); imagePan.pinch = null;
        if (!next || !next.show || next.type !== 'preview' || next.preview.kind !== 'image') return;
        const apply = () => {
          const stage = document.querySelector('.preview-image-stage');
          const img = stage && stage.querySelector('img');
          if (!img || !img.naturalWidth || dialog.value !== next) return;
          const fit = fitImageFactor(stage, img);
          imageZoom.value = { mode:'fit', fit, scale:fit, native:1, panning:false };
          applyImageZoom(img, stage, fit);
        };
        next.preview.onLoad = apply;
        next.preview.onShown = apply;
        requestAnimationFrame(apply);
      }
      function onImageWheel(e) {
        if (!dialog.value.show || dialog.value.type !== 'preview' || dialog.value.preview.kind !== 'image') return;
        const stage = e.currentTarget.closest('.preview-image-stage');
        const img = stage && stage.querySelector('img');
        if (!img || !img.naturalWidth) return;
        e.preventDefault();
        const z = imageZoom.value;
        const oldFactor = z.scale;
        const nextFactor = Math.min(3, Math.max(0.05, oldFactor * Math.exp(-e.deltaY * 0.0015)));
        if (Math.abs(nextFactor - oldFactor) < 0.0001) return;
        z.scale = nextFactor;
        z.mode = 'custom';
        applyImageZoom(img, stage, nextFactor, { x:e.clientX, y:e.clientY });
      }
      function toggleImageZoom() {
        const stage = document.querySelector('.preview-image-stage');
        const img = stage && stage.querySelector('img');
        if (!img || !img.naturalWidth) return;
        const z = imageZoom.value;
        if (z.mode === 'fit') {
          z.scale = 1;
          z.mode = 'custom';
          applyImageZoom(img, stage, 1);
        } else {
          z.scale = z.fit;
          z.mode = 'fit';
          applyImageZoom(img, stage, z.fit);
        }
      }
      function stepImageZoom(factor) {
        const stage = document.querySelector('.preview-image-stage');
        const img = stage && stage.querySelector('img');
        if (!img || !img.naturalWidth) return;
        const z = imageZoom.value;
        const oldFactor = z.scale;
        const nextFactor = Math.min(3, Math.max(0.05, oldFactor * Number(factor)));
        if (!Number.isFinite(nextFactor) || Math.abs(nextFactor - oldFactor) < 0.0001) return;
        z.scale = nextFactor;
        z.mode = 'custom';
        const sr = stage.getBoundingClientRect();
        applyImageZoom(img, stage, nextFactor, { x: sr.left + sr.width / 2, y: sr.top + sr.height / 2 });
      }
      function setImageZoomPercent(percent) {
        const raw = Number(percent);
        if (!Number.isFinite(raw)) return;
        const stage = document.querySelector('.preview-image-stage');
        const img = stage && stage.querySelector('img');
        if (!img || !img.naturalWidth) return;
        const z = imageZoom.value;
        const factor = Math.min(3, Math.max(0.2, raw / 100));
        if (Math.abs(factor - z.scale) < 0.0001) return;
        z.scale = factor;
        z.mode = Math.abs(factor - z.fit) < 0.005 ? 'fit' : 'custom';
        const sr = stage.getBoundingClientRect();
        applyImageZoom(img, stage, factor, { x: sr.left + sr.width / 2, y: sr.top + sr.height / 2 });
      }
      function onImagePointerDown(e) {
        if (!dialog.value.show || dialog.value.type !== 'preview' || dialog.value.preview.kind !== 'image') return;
        const stage = e.currentTarget.closest('.preview-image-stage');
        const img = stage && stage.querySelector('img');
        if (!img || !img.naturalWidth) return;
        e.preventDefault();
        try { stage.setPointerCapture(e.pointerId); } catch (_) {}
        imagePan.pointers.set(e.pointerId, { x:e.clientX, y:e.clientY });
        if (imagePan.pointers.size >= 2) {
          imagePan.active = false;
          imagePan.pinch = null;
          const pts = [...imagePan.pointers.values()];
          const distance = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
          if (distance > 0) imagePan.pinch = { distance, scale:imageZoom.value.scale };
          imageZoom.value.panning = false;
          return;
        }
        imagePan.active = true;
        imagePan.pointerId = e.pointerId;
        imagePan.startX = e.clientX;
        imagePan.startY = e.clientY;
        imagePan.left = parseFloat(img.style.left) || 0;
        imagePan.top = parseFloat(img.style.top) || 0;
        imageZoom.value.panning = true;
      }
      function onImagePointerMove(e) {
        if (!imagePan.pointers.has(e.pointerId)) return;
        const stage = e.currentTarget.closest('.preview-image-stage');
        const img = stage && stage.querySelector('img');
        if (!img) return;
        e.preventDefault();
        imagePan.pointers.set(e.pointerId, { x:e.clientX, y:e.clientY });
        if (imagePan.pointers.size >= 2 && imagePan.pinch) {
          const pts = [...imagePan.pointers.values()];
          const distance = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
          if (!distance || !imagePan.pinch.distance) return;
          const z = imageZoom.value;
          const factor = Math.min(3, Math.max(0.05, imagePan.pinch.scale * distance / imagePan.pinch.distance));
          z.scale = factor;
          z.mode = Math.abs(factor - z.fit) < 0.005 ? 'fit' : 'custom';
          applyImageZoom(img, stage, factor, { x:(pts[0].x + pts[1].x) / 2, y:(pts[0].y + pts[1].y) / 2 });
          return;
        }
        if (!imagePan.active || e.pointerId !== imagePan.pointerId) return;
        img.style.left = `${imagePan.left + e.clientX - imagePan.startX}px`;
        img.style.top = `${imagePan.top + e.clientY - imagePan.startY}px`;
      }
      function onImagePointerUp(e) {
        if (!imagePan.pointers.has(e.pointerId)) return;
        const stage = document.querySelector('.preview-image-stage');
        if (stage && e.pointerId != null) { try { stage.releasePointerCapture(e.pointerId); } catch (_) {} }
        imagePan.pointers.delete(e.pointerId);
        if (imagePan.pointers.size >= 2) {
          const pts = [...imagePan.pointers.values()];
          const distance = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
          imagePan.pinch = distance > 0 ? { distance, scale:imageZoom.value.scale } : null;
          imagePan.active = false;
          imageZoom.value.panning = false;
          return;
        }
        imagePan.pinch = null;
        if (imagePan.pointers.size === 1) {
          const [id, pt] = [...imagePan.pointers.entries()][0];
          const img = stage && stage.querySelector('img');
          imagePan.active = true;
          imagePan.pointerId = id;
          imagePan.startX = pt.x;
          imagePan.startY = pt.y;
          imagePan.left = img ? (parseFloat(img.style.left) || 0) : 0;
          imagePan.top = img ? (parseFloat(img.style.top) || 0) : 0;
          imageZoom.value.panning = true;
          return;
        }
        imagePan.active = false;
        imagePan.pointerId = null;
        imageZoom.value.panning = false;
      }
      async function previewOut(o) {
        if (isZipOut(o)) { C.toast('ZIP 暂不支持在线预览，请下载后查看'); return; }
        if (isImageOut(o)) { openOverlay({show:true,type:'preview',title:'👁 预览 · '+o.name,preview:{kind:'image',url:outputUrl(o)},wide:true}); syncPreviewZoom(dialog.value); return; }
        if (isTextOut(o)) { openOverlay({show:true,type:'preview',title:'👁 预览 · '+o.name,preview:{kind:'text',text:new TextDecoder().decode(o.bytes)},wide:true}); return; }
        if (isPdfOut(o)) {
          openOverlay({show:true,type:'preview',title:'👁 预览 · '+o.name,preview:{kind:'pdf',url:outputUrl(o)},wide:true});
          return;
        }
        C.toast('该格式暂不支持在线预览，请下载后查看');
      }
      function previewFile(f) {
        if (!f || !f.bytes) { C.toast('文件仍在读取中，请稍后再试'); return; }
        previewOut({ name:f.name, bytes:new Uint8Array(f.bytes) });
      }
      function outputToInput(o) {
        const bytes = Array.from(o.bytes);
        const file = { id:uid(), name:o.name, size:bytes.length, time:Date.now(), kind:kindOf(o.name), bytes };
        files.value.push(file);
        if (kindOf(o.name)==='pdf') C.getPageCount(o.bytes).then(n=>{ if(n) file.pages=n; });
        closeDialog();
        C.toast('已添加到输入列表：'+o.name);
      }

      function toggleTheme() { dark.value=!dark.value; document.documentElement.classList.toggle('dark',dark.value); C.store.set('theme',dark.value?'dark':'light'); }
      function onKey(e) {
        if (e.type==='paste') onPaste(e);
        if (e.type==='keydown') onSignatureKey(e);
        if (e.key==='Escape' && dialog.value.show) closeDialog();
      }
      function onSignatureKey(e) {
        if (!isSignatureDialog.value) return;
        const target = e.target;
        const tag = target && target.tagName ? String(target.tagName).toLowerCase() : '';
        if (tag==='input' || tag==='textarea' || tag==='select' || (target && target.isContentEditable)) return;
        const step = (signatureFastNudge.value || e.shiftKey) ? 1 : 0.1;
        let dx = 0, dy = 0;
        if (e.key==='ArrowLeft') dx = -step;
        else if (e.key==='ArrowRight') dx = step;
        else if (e.key==='ArrowUp') dy = step;
        else if (e.key==='ArrowDown') dy = -step;
        else return;
        e.preventDefault();
        dialog.value.form.x = roundSignaturePercent((Number(dialog.value.form.x) || 0) + dx);
        dialog.value.form.y = roundSignaturePercent((Number(dialog.value.form.y) || 0) + dy);
      }
      function hasFiles(e) { return Array.from(e.dataTransfer&&e.dataTransfer.types||[]).includes('Files'); }
      function onBodyDragOver(e) {
        if (inDialog(e)) return;
        if (!hasFiles(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect='copy';
        dragOver.value=true;
        document.body.classList.add('body-drag-over');
      }
      function onBodyDragLeave(e) {
        if (inDialog(e)) return;
        if (e.relatedTarget) return;
        dragOver.value=false;
        document.body.classList.remove('body-drag-over');
      }
      function inDialog(e) {
        return !!(e.target && e.target.closest && e.target.closest('.modal-mask'));
      }
      function onBodyDrop(e) {
        if (inDialog(e)) { e.preventDefault(); return; }
        if (!hasFiles(e)) return;
        e.preventDefault();
        dragOver.value=false;
        document.body.classList.remove('body-drag-over');
        const fs=Array.from(e.dataTransfer.files||[]);
        if (fs.length) addFiles(fs);
      }
      watch(() => [dialog.value.show, dialog.value.type, dialog.value.preview && dialog.value.preview.url], () => {
        if (dialog.value.type === 'preview' && dialog.value.preview && dialog.value.preview.onShown) dialog.value.preview.onShown();
      });
      watchWatermarkPreview();
      watchSignaturePreview();
      onMounted(()=>{ window.addEventListener('paste',onKey); window.addEventListener('keydown',onKey); window.addEventListener('dragover',onBodyDragOver); window.addEventListener('dragleave',onBodyDragLeave); window.addEventListener('drop',onBodyDrop); });
      onUnmounted(()=>{ if (signatureResizeObserver) signatureResizeObserver.disconnect(); window.removeEventListener('paste',onKey); window.removeEventListener('keydown',onKey); window.removeEventListener('dragover',onBodyDragOver); window.removeEventListener('dragleave',onBodyDragLeave); window.removeEventListener('drop',onBodyDrop); });

      return { dark, files, selected, keyword, category, dragOver, tasks, dialog, tools:C.TOOLS, toolOf,
        visibleFiles, selectedFiles, orderedFiles, runnable, runningCount, statsText, badgeClass, modalClass, fmtSize, fmtTime, extLabel, extClass, statusText,
        addFiles, pickFiles, openTextComposer, confirmTextComposer, openHttpLoad, loadHttpPdf, onDrop, onBodyDragOver, onBodyDragLeave, onBodyDrop, removeFile, clearFiles, toggleSelect, toggleSelectAll, resetFilters, moveFileUp, moveFileDown, canUse, openTool, editTask, closeDialog, confirmParams,
        removeTask, startTask, startAll, runTask, openDetail, setParam, commitParam, clampParam, watermarkTextMatrix, downloadOut, outputUrl, isZipOut, isPdfOut, isTextOut, previewOut, previewFile, outputToInput, isImageOut, hasImageOutputs, paramVisible, toggleTheme, compressionInfo, imageStats, imageDimension, ratioText, watermarkPreview, refreshWatermarkPreview, signatureStage, signaturePage, signatureCanvas, signatureHandleStyle, signaturePageWrapStyle, signaturePageStyle, signaturePageSize, signatureBackground, refreshSignatureBackground, signatureImageUrl, onSignatureImageSelect, clearSignatureImage, onSignatureDragStart, onSignatureDragMove, onSignatureDragEnd, onSignaturePagePointerDown, onSignatureStageWheel, resetSignaturePosition, nudgeSignature, signatureFastNudge, imageZoom, onImageWheel, toggleImageZoom, stepImageZoom, setImageZoomPercent, onImagePointerDown, onImagePointerMove, onImagePointerUp };
    },
  };
  createApp(App).mount('#app');
})();
