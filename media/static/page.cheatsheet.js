/* 常见命令速查页：面向本地 ffmpeg.exe 的高频视频压缩、显卡硬编、轨道管理与音频转换命令模板。
   支持自定义输入文件名、自动生成带引号与可选时间戳的输出命令、分类筛选、关键词搜索与一键复制。 */
(function () {
  'use strict';

  const { ref, computed } = Vue;
  const { toast, baseNameOf, extOf } = window.MpCore;
  const G = (window.myComponents = window.myComponents || {});

  const CATEGORIES = [
    { value: 'all', label: '全部' },
    { value: 'v-compress', label: '🎬 视频压缩/转码' },
    { value: 'v-hw', label: '⚡ 显卡硬编' },
    { value: 'v-edit', label: '✂️ 剪辑/轨道/字幕' },
    { value: 'audio', label: '🎵 音频转换/处理' },
  ];

  const ITEMS = [
    // ===== 视频压缩 / 转码 =====
    {
      cat: 'v-compress',
      title: '2G 黄金版 · MKV（原音轨 copy）',
      desc: '2 小时 1080p 黄金甜点位（通常 1.5~2GB），肉眼几乎无损，保留软字幕与原音轨（不重编码）。',
      tags: ['H.265', '≤2GB', 'MKV', '音轨 copy'],
      outTag: '2g',
      outExt: 'mkv',
      build: (inp, out) => `ffmpeg -hide_banner -i ${inp} -map 0:v:0 -map 0:a:0 -map 0:s? -c:v libx265 -preset slow -crf 22 -pix_fmt yuv420p10le -c:a copy -c:s copy ${out}`,
    },
    {
      cat: 'v-compress',
      title: '2G 黄金版 · MP4（原音轨 copy）',
      desc: '2 小时 1080p 黄金甜点位，苹果/浏览器/微信原生兼容（已加 hvc1 与 +faststart），直接复制原音轨。',
      tags: ['H.265', '≤2GB', 'MP4', '音轨 copy'],
      outTag: '2g',
      outExt: 'mp4',
      build: (inp, out) => `ffmpeg -hide_banner -i ${inp} -map 0:v:0 -map 0:a:0 -c:v libx265 -preset slow -crf 22 -pix_fmt yuv420p10le -tag:v hvc1 -c:a copy -movflags +faststart ${out}`,
    },
    {
      cat: 'v-compress',
      title: '2G 黄金版 · MKV + AAC 128k',
      desc: '同上，但强制把音轨压为 AAC 128k 双声道，适合 DTS/TrueHD 等大体积无损音轨片源大幅瘦身。',
      tags: ['H.265', '≤2GB', 'MKV', 'AAC 128k'],
      outTag: '2g_aac',
      outExt: 'mkv',
      build: (inp, out) => `ffmpeg -hide_banner -i ${inp} -map 0:v:0 -map 0:a:0 -map 0:s? -c:v libx265 -preset slow -crf 22 -pix_fmt yuv420p10le -c:a aac -b:a 128k -ac 2 -c:s copy ${out}`,
    },
    {
      cat: 'v-compress',
      title: '2G 黄金版 · MP4 + AAC 128k',
      desc: '同上，强制把音轨压为 AAC 128k 双声道，高兼容 + 瘦身一步到位。',
      tags: ['H.265', '≤2GB', 'MP4', 'AAC 128k'],
      outTag: '2g_aac',
      outExt: 'mp4',
      build: (inp, out) => `ffmpeg -hide_banner -i ${inp} -map 0:v:0 -map 0:a:0 -c:v libx265 -preset slow -crf 22 -pix_fmt yuv420p10le -tag:v hvc1 -c:a aac -b:a 128k -ac 2 -movflags +faststart ${out}`,
    },
    {
      cat: 'v-compress',
      title: '1080p 不降分辨率 · H.265 10-bit 压缩（最推荐）',
      desc: '5~10GB 电影通常可压到 1.5~3GB，肉眼几乎无损；完整保留所有配音、字幕与章节。',
      tags: ['H.265', '省空间', '保留全轨'],
      outTag: 'x265',
      outExt: 'mkv',
      build: (inp, out) => `ffmpeg -hide_banner -i ${inp} -map 0 -c:v libx265 -preset slow -crf 22 -pix_fmt yuv420p10le -c:a copy -c:s copy ${out}`,
    },
    {
      cat: 'v-compress',
      title: '1080p H.265 均衡版（速度翻倍）',
      desc: 'preset 改为 medium，速度比 slow 快约一倍，体积仅大 10% 左右。',
      tags: ['H.265', '均衡'],
      outTag: 'x265_med',
      outExt: 'mkv',
      build: (inp, out) => `ffmpeg -hide_banner -i ${inp} -map 0 -c:v libx265 -preset medium -crf 22 -pix_fmt yuv420p10le -c:a copy -c:s copy ${out}`,
    },
    {
      cat: 'v-compress',
      title: '4K / 2K 转 1080p（保比例 + HDR 10-bit）',
      desc: '高固定 1080，宽按原比例自动计算偶数；保留 10-bit 防止 HDR 片源发灰或色带。',
      tags: ['4K→1080p', 'H.265', 'lanczos'],
      outTag: '1080p',
      outExt: 'mkv',
      build: (inp, out) => `ffmpeg -hide_banner -i ${inp} -map 0 -vf "scale=-2:1080:flags=lanczos" -c:v libx265 -preset medium -crf 22 -pix_fmt yuv420p10le -c:a copy -c:s copy ${out}`,
    },
    {
      cat: 'v-compress',
      title: '4K 转 1080p（宽不超过 1920，适配超宽屏）',
      desc: '限制最大宽度 1920 且不放大，适合 2.39:1 等电影宽银幕比例。',
      tags: ['4K→1080p', '宽银幕'],
      outTag: '1920w',
      outExt: 'mkv',
      build: (inp, out) => `ffmpeg -hide_banner -i ${inp} -map 0 -vf "scale='min(1920,iw)':-2:flags=lanczos" -c:v libx265 -preset medium -crf 22 -pix_fmt yuv420p10le -c:a copy -c:s copy ${out}`,
    },
    {
      cat: 'v-compress',
      title: '兼容性最强 H.264 压缩（老设备 / 浏览器）',
      desc: '老电视、网页端、老播放器全兼容；5~10GB 通常可压到 2.5~4GB。',
      tags: ['H.264', '高兼容'],
      outTag: 'x264',
      outExt: 'mp4',
      build: (inp, out) => `ffmpeg -hide_banner -i ${inp} -map 0:v:0 -map 0:a? -c:v libx264 -preset medium -crf 21 -pix_fmt yuv420p -c:a aac -b:a 192k -movflags +faststart ${out}`,
    },
    {
      cat: 'v-compress',
      title: '大体积无损转 H.264（保留 MKV 全音轨/字幕）',
      desc: '不想丢 DTS/AC3 音轨和 ASS/PGS 字幕，同时希望视频兼容性更好。',
      tags: ['H.264', '保留全轨'],
      outTag: 'x264',
      outExt: 'mkv',
      build: (inp, out) => `ffmpeg -hide_banner -i ${inp} -map 0 -c:v libx264 -preset medium -crf 21 -pix_fmt yuv420p -c:a copy -c:s copy ${out}`,
    },
    {
      cat: 'v-compress',
      title: '试压 60 秒预览画质与预估体积',
      desc: '从第 15 分钟抽 60 秒试压，看满意后再用产物大小 × 电影总分钟数预估全片体积。',
      tags: ['试压', '测体积'],
      outTag: 'test60s',
      outExt: 'mkv',
      build: (inp, out) => `ffmpeg -hide_banner -ss 00:15:00 -t 60 -i ${inp} -map 0 -c:v libx265 -preset medium -crf 22 -pix_fmt yuv420p10le -c:a copy -c:s copy ${out}`,
    },
    {
      cat: 'v-compress',
      title: '无损转封装为 MP4（Web 流式 faststart）',
      desc: '不重编码、秒级完成；仅适合原视频已是 H.264/HEVC 且音轨兼容 MP4 的片源。',
      tags: ['-c copy', 'faststart'],
      outTag: 'remux',
      outExt: 'mp4',
      build: (inp, out) => `ffmpeg -hide_banner -i ${inp} -c copy -movflags +faststart ${out}`,
    },
    {
      cat: 'v-compress',
      title: '视频转高质量 GIF 动图（调色板优化）',
      desc: '使用 split + palettegen/paletteuse 生成高质量调色板，减少噪点和色块。',
      tags: ['GIF', '动图'],
      outTag: 'gif',
      outExt: 'gif',
      build: (inp, out) => `ffmpeg -hide_banner -ss 00:00:10 -t 5 -i ${inp} -vf "fps=12,scale=640:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse" ${out}`,
    },

    // ===== 显卡硬编 =====
    {
      cat: 'v-hw',
      title: 'NVIDIA 显卡 · H.265 10-bit 极速压制',
      desc: '速度比软编快 5~10 倍，1.5 小时电影几分钟压完；同画质体积略大于 libx265 slow。',
      tags: ['NVENC', 'H.265', '极速'],
      outTag: 'nvenc',
      outExt: 'mkv',
      build: (inp, out) => `ffmpeg -hide_banner -i ${inp} -map 0 -c:v hevc_nvenc -preset p6 -rc vbr -cq 25 -b:v 0 -pix_fmt p010le -c:a copy -c:s copy ${out}`,
    },
    {
      cat: 'v-hw',
      title: 'NVIDIA 显卡 · 4K 转 1080p 硬编',
      desc: '用显卡快速把 4K/2K 压成 1080p H.265 10-bit，保留所有音轨字幕。',
      tags: ['NVENC', '4K→1080p'],
      outTag: 'nvenc_1080p',
      outExt: 'mkv',
      build: (inp, out) => `ffmpeg -hide_banner -i ${inp} -map 0 -vf "scale=-2:1080:flags=lanczos" -c:v hevc_nvenc -preset p6 -rc vbr -cq 25 -b:v 0 -pix_fmt p010le -c:a copy -c:s copy ${out}`,
    },
    {
      cat: 'v-hw',
      title: 'NVIDIA 显卡 · H.264 硬编',
      desc: '兼顾极速与老设备兼容性，适合快速转码。',
      tags: ['NVENC', 'H.264'],
      outTag: 'h264_nvenc',
      outExt: 'mp4',
      build: (inp, out) => `ffmpeg -hide_banner -i ${inp} -map 0:v:0 -map 0:a? -c:v h264_nvenc -preset p5 -rc vbr -cq 23 -b:v 0 -pix_fmt yuv420p -c:a aac -b:a 192k -movflags +faststart ${out}`,
    },
    {
      cat: 'v-hw',
      title: 'Intel 核显 · H.265 硬编（hevc_qsv）',
      desc: '笔记本 / 核显主机极速压片，功耗低。',
      tags: ['QSV', 'Intel', 'H.265'],
      outTag: 'qsv',
      outExt: 'mkv',
      build: (inp, out) => `ffmpeg -hide_banner -i ${inp} -map 0 -c:v hevc_qsv -preset slower -global_quality 24 -c:a copy -c:s copy ${out}`,
    },
    {
      cat: 'v-hw',
      title: 'AMD 显卡 · H.265 硬编（hevc_amf）',
      desc: 'AMD 独显 / APU 硬件加速压制 H.265。',
      tags: ['AMF', 'AMD', 'H.265'],
      outTag: 'amf',
      outExt: 'mkv',
      build: (inp, out) => `ffmpeg -hide_banner -i ${inp} -map 0 -c:v hevc_amf -rc cqp -qp_i 24 -qp_p 24 -c:a copy -c:s copy ${out}`,
    },

    // ===== 剪辑 / 轨道 / 字幕 =====
    {
      cat: 'v-edit',
      title: '查看所有音轨 / 字幕 / 码率 / 编码信息',
      desc: '修改默认轨道或压片前，先确认每条音轨与字幕的编号、语言和默认标记。',
      tags: ['探测', '信息'],
      noOutput: true,
      build: (inp) => `ffmpeg -hide_banner -i ${inp}`,
    },
    {
      cat: 'v-edit',
      title: '无损秒剪（-c copy，按关键帧对齐）',
      desc: '极速不重编码，适合粗剪；开头会对齐到上一个关键帧（可能多出几秒）。',
      tags: ['秒剪', '-c copy'],
      outTag: 'cut',
      keepExt: true,
      build: (inp, out) => `ffmpeg -hide_banner -ss 00:10:00 -to 00:15:00 -i ${inp} -c copy -avoid_negative_ts make_zero ${out}`,
    },
    {
      cat: 'v-edit',
      title: '切换默认音轨和默认字幕（设为第 2 条）',
      desc: '序号从 0 开始：a:1 / s:1 表示第 2 条音轨/字幕；纯 -c copy 不重编码。',
      tags: ['默认音轨', '默认字幕'],
      outTag: 'deftrack',
      keepExt: true,
      build: (inp, out) => `ffmpeg -hide_banner -i ${inp} -map 0 -c copy -disposition:a 0 -disposition:a:1 default -disposition:s 0 -disposition:s:1 default ${out}`,
    },
    {
      cat: 'v-edit',
      title: '精简轨道（只保留第 1 条音轨和字幕）',
      desc: '剔除用不到的外语配音轨可立刻省下几百 MB 到数 GB 空间。',
      tags: ['删轨', '瘦身'],
      outTag: 'slim',
      keepExt: true,
      build: (inp, out) => `ffmpeg -hide_banner -i ${inp} -map 0:v -map 0:a:0 -map 0:s:0 -c copy -disposition:a:0 default -disposition:s:0 default ${out}`,
    },
    {
      cat: 'v-edit',
      title: '无损音轨转 EAC3 640k（视频原样保留）',
      desc: '部分原盘 DTS-HD / TrueHD 光音轨就占 2~3GB，单独转 EAC3 可秒省体积。',
      tags: ['音轨瘦身', 'EAC3'],
      outTag: 'eac3',
      outExt: 'mkv',
      build: (inp, out) => `ffmpeg -hide_banner -i ${inp} -map 0 -c:v copy -c:a eac3 -b:a 640k -c:s copy ${out}`,
    },
    {
      cat: 'v-edit',
      title: '无损封装外挂字幕进 MKV',
      desc: '把同目录下的 subtitle.srt / .ass 无损封进视频并设为默认字幕。',
      tags: ['软字幕', '封装'],
      outTag: 'sub',
      outExt: 'mkv',
      build: (inp, out) => `ffmpeg -hide_banner -i ${inp} -i "subtitle.srt" -map 0 -map 1 -c copy -disposition:s 0 -disposition:s:0 default ${out}`,
    },
    {
      cat: 'v-edit',
      title: '无损提取视频中的音轨',
      desc: '直接把音轨流抽成文件（若原轨是 AAC 可改成 .m4a，AC3 改 .ac3，不明就用 .mka）。',
      tags: ['提音轨', '-c:a copy'],
      outTag: 'audio',
      outExt: 'mka',
      build: (inp, out) => `ffmpeg -hide_banner -i ${inp} -vn -c:a copy ${out}`,
    },
    {
      cat: 'v-edit',
      title: '提取内嵌软字幕为 SRT',
      desc: '0:s:0 表示第 1 条字幕轨，改为 0:s:1 提取第 2 条（仅限文本软字幕，PGS 图形字幕不可）。',
      tags: ['提字幕', 'SRT'],
      outTag: 'sub',
      outExt: 'srt',
      build: (inp, out) => `ffmpeg -hide_banner -i ${inp} -map 0:s:0 -c:s srt ${out}`,
    },
    {
      cat: 'v-edit',
      title: '同参数视频极速无损合并（concat 清单）',
      desc: '在 list.txt 中每行写 file \'part1.mkv\'，编码与分辨率一致即可秒合。',
      tags: ['合并', 'concat'],
      noInput: true,
      outTag: 'merged',
      keepExt: true,
      build: (_inp, out) => `ffmpeg -hide_banner -f concat -safe 0 -i "list.txt" -c copy ${out}`,
    },
    {
      cat: 'v-edit',
      title: '视频加图片水印（右下角 + 85% 透明）',
      desc: '利用完整版 ffmpeg.exe 自带的 colorchannelmixer 控制水印透明度。',
      tags: ['水印', '透明度'],
      outTag: 'wm',
      keepExt: true,
      build: (inp, out) => `ffmpeg -hide_banner -i ${inp} -i "logo.png" -filter_complex "[1:v]scale=180:-1,format=rgba,colorchannelmixer=aa=0.85[wm];[0:v][wm]overlay=main_w-overlay_w-20:main_h-overlay_h-20" -c:v libx264 -crf 21 -preset medium -c:a copy ${out}`,
    },

    // ===== 音频转换 / 处理 =====
    {
      cat: 'audio',
      title: '转 MP3 192k（通用最兼容）',
      desc: '适合播客、音乐、车载和各类老设备。',
      tags: ['MP3', '192k'],
      outTag: '192k',
      outExt: 'mp3',
      build: (inp, out) => `ffmpeg -hide_banner -i ${inp} -vn -c:a libmp3lame -b:a 192k ${out}`,
    },
    {
      cat: 'audio',
      title: '转 M4A / AAC 192k（苹果 / 移动端）',
      desc: '同等码率下音质优于 MP3，iOS/macOS 原生支持。',
      tags: ['AAC', 'M4A'],
      outTag: 'aac',
      outExt: 'm4a',
      build: (inp, out) => `ffmpeg -hide_banner -i ${inp} -vn -c:a aac -b:a 192k -movflags +faststart ${out}`,
    },
    {
      cat: 'audio',
      title: '转 Opus 64k（极致省体积 / 人声极佳）',
      desc: '语音/会议录音 48~64k 就非常清晰，音乐建议 96~128k；仅支持 8/12/16/24/48kHz。',
      tags: ['Opus', '超小体积'],
      outTag: 'opus',
      outExt: 'opus',
      build: (inp, out) => `ffmpeg -hide_banner -i ${inp} -vn -c:a libopus -b:a 64k -ar 48000 ${out}`,
    },
    {
      cat: 'audio',
      title: '转 FLAC 无损压缩',
      desc: '保留全部原始音频细节，体积通常只有 WAV 的一半左右。',
      tags: ['FLAC', '无损'],
      outTag: 'flac',
      outExt: 'flac',
      build: (inp, out) => `ffmpeg -hide_banner -i ${inp} -vn -c:a flac ${out}`,
    },
    {
      cat: 'audio',
      title: '转 ASR 语音识别标准格式（16kHz 单声道 WAV）',
      desc: 'Whisper / FunASR 等语音识别模型的标准输入规格。',
      tags: ['ASR', '16kHz', 'WAV'],
      outTag: 'asr16k',
      outExt: 'wav',
      build: (inp, out) => `ffmpeg -hide_banner -i ${inp} -vn -ar 16000 -ac 1 -c:a pcm_s16le ${out}`,
    },
    {
      cat: 'audio',
      title: '响度标准化（EBU R128 loudnorm）',
      desc: '统一音频响度到 -16 LUFS（播客/视频平台标准），解决声音忽大忽小。',
      tags: ['loudnorm', '音量'],
      outTag: 'norm',
      outExt: 'm4a',
      build: (inp, out) => `ffmpeg -hide_banner -i ${inp} -vn -af "loudnorm=I=-16:TP=-1.5:LRA=11" -c:a aac -b:a 192k ${out}`,
    },
    {
      cat: 'audio',
      title: '自动去除首尾与长静音',
      desc: '去掉低于 -45dB 且超过 0.4s 的静音段落，大幅缩短录音时长。',
      tags: ['去静音'],
      outTag: 'nosil',
      outExt: 'mp3',
      build: (inp, out) => `ffmpeg -hide_banner -i ${inp} -vn -af "silenceremove=start_periods=1:start_threshold=-45dB:stop_periods=-1:stop_duration=0.4:stop_threshold=-45dB" -c:a libmp3lame -b:a 192k ${out}`,
    },
    {
      cat: 'audio',
      title: '音频 1.5 倍速（不变调）',
      desc: 'atempo 单节点范围 0.5~2.0；若要 4 倍速可串接 atempo=2.0,atempo=2.0。',
      tags: ['倍速', 'atempo'],
      outTag: '1.5x',
      outExt: 'mp3',
      build: (inp, out) => `ffmpeg -hide_banner -i ${inp} -vn -af "atempo=1.5" -c:a libmp3lame -b:a 192k ${out}`,
    },
    {
      cat: 'audio',
      title: '提取左声道为单声道（右声道改 FR）',
      desc: '适合双语/双人分声道录音，把 FL 改成 FR 即提取右声道。',
      tags: ['声道提取', 'channelsplit'],
      outTag: 'left',
      outExt: 'mp3',
      build: (inp, out) => `ffmpeg -hide_banner -i ${inp} -filter_complex "[0:a]channelsplit=channels=FL[out]" -map "[out]" -c:a libmp3lame -b:a 192k ${out}`,
    },
    {
      cat: 'audio',
      title: '无损裁剪音频（-c:a copy）',
      desc: '极速截取指定时间段，不经过重编码。',
      tags: ['裁剪', '无损'],
      outTag: 'cut',
      keepExt: true,
      build: (inp, out) => `ffmpeg -hide_banner -ss 00:00:30 -to 00:02:00 -i ${inp} -vn -c:a copy ${out}`,
    },
  ];

  const stampNow = () => {
    const d = new Date();
    const p = (n) => (n < 10 ? '0' + n : '' + n);
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  };

  const CommandsPage = {
    name: 'CommandsPage',
    setup() {
      const cat = ref('all');
      const query = ref('');
      const inputName = ref('movie.mkv');
      const useTimestamp = ref(false);
      const audioGuideOpen = ref(false);

      const quote = (s) => `"${String(s || '').replace(/"/g, '\\"')}"`;

      const renderCmd = (item) => {
        const rawIn = (inputName.value || 'movie.mkv').trim() || 'movie.mkv';
        const base = baseNameOf(rawIn);
        const srcExt = extOf(rawIn) || 'mkv';
        const ext = item.keepExt ? srcExt : (item.outExt || srcExt);
        const suffix = useTimestamp.value ? stampNow() : (item.outTag || 'out');
        const outName = `${base}_${suffix}.${ext}`;
        return item.build(quote(rawIn), quote(outName));
      };

      const filtered = computed(() => {
        const q = query.value.trim().toLowerCase();
        return ITEMS.filter((it) => {
          if (cat.value !== 'all' && it.cat !== cat.value) return false;
          if (!q) return true;
          const hay = `${it.title} ${it.desc} ${(it.tags || []).join(' ')} ${renderCmd(it)}`.toLowerCase();
          return hay.includes(q);
        });
      });

      const copyCmd = async (item) => {
        const text = renderCmd(item);
        try {
          await navigator.clipboard.writeText(text);
          toast(`已复制：${item.title}`, 'ok');
        } catch (e) {
          toast('复制失败，请手动选中复制', 'warn');
        }
      };

      return {
        CATEGORIES,
        cat,
        query,
        inputName,
        useTimestamp,
        audioGuideOpen,
        filtered,
        renderCmd,
        copyCmd,
      };
    },
    template: `
      <div class="mp-cmdsheet">
        <div class="card">
          <div class="card-hd">
            <span>📖 常见 FFmpeg 命令速查（本地 ffmpeg.exe 专用）</span>
            <span class="tag ok">共 {{ filtered.length }} 条</span>
          </div>
          <div class="mp-hint-ok" style="margin:0 0 10px;">
            💡 本页命令面向<strong>本地完整版 ffmpeg.exe</strong>（支持 H.265 / NVENC / QSV / AMF / 全部滤镜），压 5GB~10GB 电影和批量音频请直接复制到本地终端运行。
          </div>
          <div class="mp-cs-guide" :class="{ open: audioGuideOpen }">
            <button type="button" class="mp-cs-guide-hd" @click="audioGuideOpen = !audioGuideOpen">
              <span class="mp-cs-guide-sum">
                <span>{{ audioGuideOpen ? '▾' : '▸' }}</span>
                <strong>音轨压缩省空间参考（1.5h 单轨）</strong>：
                TrueHD/DTS-HD/DTS 可省 600MB~2.5GB，AC3/AAC 直接 <code>-c:a copy</code>
              </span>
              <span class="mp-cs-guide-act">{{ audioGuideOpen ? '收起' : '展开详情' }}</span>
            </button>
            <div v-show="audioGuideOpen" class="mp-cs-guide-bd">
              <div class="mp-cs-tbl-wrap">
                <table class="mp-cs-tbl">
                  <thead>
                    <tr>
                      <th>原音轨类型</th>
                      <th>常见码率</th>
                      <th>1.5h 原体积</th>
                      <th>转 EAC3 640k<br><span class="muted">≈ 422 MB</span></th>
                      <th>转 EAC3 384k<br><span class="muted">≈ 253 MB</span></th>
                      <th>转 AAC 192k 双声道<br><span class="muted">≈ 127 MB</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td><b>TrueHD / DTS-HD MA</b></td>
                      <td>2000~4000 kbps</td>
                      <td>1.3 ~ 2.6 GB</td>
                      <td class="ok">省 900MB ~ 2.2GB</td>
                      <td class="ok">省 1.0 ~ 2.4GB</td>
                      <td class="ok">省 1.2 ~ 2.5GB</td>
                    </tr>
                    <tr>
                      <td><b>DTS</b>（常见 5~10G 片源）</td>
                      <td>~1509 kbps</td>
                      <td>约 995 MB</td>
                      <td class="ok">省 ~570 MB</td>
                      <td class="ok">省 ~740 MB</td>
                      <td class="ok">省 ~870 MB</td>
                    </tr>
                    <tr>
                      <td><b>AC3 5.1</b></td>
                      <td>448~640 kbps</td>
                      <td>295 ~ 422 MB</td>
                      <td class="muted">直接 copy</td>
                      <td>省 40~170 MB</td>
                      <td>省 170~295 MB</td>
                    </tr>
                    <tr>
                      <td><b>AAC / AC3 2.0</b></td>
                      <td>128~192 kbps</td>
                      <td>84 ~ 127 MB</td>
                      <td class="warn">会变大（copy）</td>
                      <td class="warn">会变大（copy）</td>
                      <td class="muted">直接 copy</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <div class="mp-cs-guide-tips">
                <div>• 先看音轨编码：<code>ffmpeg -hide_banner -i "{{ (inputName || 'movie.mkv').trim() || 'movie.mkv' }}"</code></div>
                <div style="padding-left:14px;">- 看到 <code>truehd</code> / <code>dts</code> / <code>pcm</code>：<b>非常值得压</b>，一条就能省几百 MB 到 2 GB 以上（双语两条再 <b>× 2</b>）；</div>
                <div style="padding-left:14px;">- 已经 <code>ac3</code> / <code>aac</code> / <code>eac3</code> 且码率不高：直接 <code>-c:a copy</code>，重编码省不了多少还白损音质。</div>
                <div>• 叠加进 H.265 命令：保留 5.1 环绕声把 <code>-c:a copy</code> 换成 <code>-c:a eac3 -b:a 384k</code>（或 <code>640k</code>）；仅电脑/手机耳机听换成 <code>-c:a aac -ac 2 -b:a 192k</code>。</div>
              </div>
            </div>
          </div>
          <div class="mp-cs-bar">
            <mp-seg v-model="cat" :options="CATEGORIES"></mp-seg>
            <div class="mp-cs-inputs">
              <label class="mp-cs-lbl">输入文件名
                <input v-model="inputName" class="input mp-cs-in" placeholder="movie.mkv" />
              </label>
              <label class="mp-cs-lbl">搜索
                <input v-model="query" class="input mp-cs-in" placeholder="x265 / 4K / 字幕 / opus…" />
              </label>
              <label class="mp-chk" title="开启后输出名自动带 yyyyMMddHHmmss 时间戳">
                <input type="checkbox" v-model="useTimestamp" /> 输出加时间戳
              </label>
            </div>
          </div>
        </div>

        <div class="mp-cs-grid">
          <div v-for="it in filtered" :key="it.title" class="card mp-cs-card">
            <div class="mp-cs-hd">
              <div class="mp-cs-title">{{ it.title }}</div>
              <button type="button" class="btn btn-sm btn-primary" @click="copyCmd(it)">复制命令</button>
            </div>
            <div class="mp-cs-desc">{{ it.desc }}</div>
            <div v-if="it.tags && it.tags.length" class="mp-cs-tags">
              <span v-for="tg in it.tags" :key="tg" class="tag info">{{ tg }}</span>
            </div>
            <pre class="mp-cmdbar-code mp-cs-code">{{ renderCmd(it) }}</pre>
          </div>
        </div>

        <div v-if="!filtered.length" class="card mp-empty-stage">
          <div class="mp-empty-title">没有找到匹配的命令</div>
          <div class="mp-empty-sub">换个关键词或切换到「全部」分类试试。</div>
        </div>
      </div>`,
  };

  window.MpCheatsheet = { CATEGORIES, ITEMS };
  G.CommandsPage = CommandsPage;
})();
