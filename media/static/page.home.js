/* 首页：统一媒体入口（智能识别文件类型自动跳对应工作台）+ 能力矩阵 + 引擎状态。
   依赖 MpCore，末尾自注册 window.myComponents.HomePage。 */
(function () {
  'use strict';

  const { computed } = Vue;
  const {
    engineState, ping, dispatchFiles, detectMediaKind, toast, formatBytes,
  } = window.MpCore;
  const G = (window.myComponents = window.myComponents || {});

  const HomePage = {
    name: 'HomePage',
    emits: ['go'],
    setup(props, { emit }) {
      const onDropFiles = (files) => {
        if (!files || !files.length) return;
        const res = dispatchFiles(files);
        if (!res) return;
        const { target, counts } = res;
        const labels = { video: '视频', audio: '音频', image: '图片', console: '其他(CLI)' };
        const parts = Object.keys(counts)
          .filter((k) => counts[k] > 0)
          .map((k) => `${counts[k]} 个${labels[k]}`);
        if (parts.length > 1) {
          toast(`已按类型自动分流：${parts.join('，')}`, 'ok', 4200);
        }
        if (target) emit('go', target);
      };

      const warmUp = async () => {
        try {
          await ping();
          toast('FFmpeg wasm 引擎就绪', 'ok');
        } catch (e) {
          toast(e.message || '引擎预热失败', 'warn');
        }
      };

      const engineText = computed(() => {
        if (engineState.status === 'ready') {
          const p = engineState.wasmPlain ? formatBytes(engineState.wasmPlain) : '';
          const w = engineState.wasmWire ? formatBytes(engineState.wasmWire) : '';
          if (engineState.wasmGz && p && w && p !== w) {
            return `就绪（引擎 ${p} · 传输 ${w}）`;
          }
          return `就绪${p ? '（' + p + '）' : ''}`;
        }
        if (engineState.status === 'loading') return '正在加载 wasm 引擎…';
        if (engineState.status === 'error') return '加载失败：' + engineState.error;
        return '待命（首次处理时自动加载，或点右侧预热）';
      });

      const cards = [
        {
          route: 'video',
          icon: '🎬',
          title: '视频工作台',
          desc: '剪辑区间、H.264 软编压制、无损转封装、旋转翻转倍速、提取音频、转 GIF/WebP 动图、截图与字幕封装。',
          tags: ['MP4/MOV/MKV/WebM', 'libx264', '-c copy', 'concat'],
        },
        {
          route: 'audio',
          icon: '🎵',
          title: '音频工作台',
          desc: '波形拖拽裁剪与循环试听、MP3/AAC/Opus/FLAC/WAV/OGG 互转、ASR 16k 预设、响度拉齐、去静音、合并与混音。',
          tags: ['波形裁剪', 'amix 混音', 'MP3 秒合并', 'loudnorm'],
        },
        {
          route: 'image',
          icon: '🖼️',
          title: '图片工作台',
          desc: '可视化拖拽框选裁剪、WebP/PNG/JPG/AVIF/JXL 解码转换、无损压缩、缩放旋转、横向/纵向拼图与多图合成动图。',
          tags: ['框选裁剪', 'libwebp', 'hstack/vstack 拼图', 'GIF/APNG'],
        },
        {
          route: 'console',
          icon: '⌨️',
          title: 'CLI 实验室',
          desc: '全功能 FFmpeg 命令行沙盒，支持多文件虚拟路径、内置常用命令模板、实时日志流与自定义滤镜链。',
          tags: ['自定义 args', 'filter_complex', 'MEMFS', '实时日志'],
        },
      ];

      return {
        engineState,
        engineText,
        cards,
        onDropFiles,
        warmUp,
      };
    },
    template: `
      <div class="mp-home">
        <section class="mp-hero card">
          <div class="mp-hero-top">
            <div>
              <h1 class="mp-hero-title">本地音视频与图片工作台</h1>
              <p class="mp-hero-sub">基于 FFmpeg 6.1.2 WebAssembly（多线程 pthreads）· 文件不离开浏览器 · 零上传</p>
            </div>
            <div class="mp-hero-engine">
              <span class="mp-dot" :class="'is-' + engineState.status"></span>
              <span class="mp-engine-txt">{{ engineText }}</span>
              <button v-if="engineState.status !== 'ready'" type="button" class="btn btn-sm"
                :disabled="engineState.status === 'loading'" @click="warmUp">
                {{ engineState.status === 'loading' ? '加载中…' : '预热引擎' }}
              </button>
            </div>
          </div>

          <mp-dropzone
            title="拖入任意视频、音频或图片开始处理"
            sub="自动识别第 1 个文件的媒体类型并进入对应工作台；支持多选与批量"
            @files="onDropFiles">
          </mp-dropzone>
        </section>

        <section class="mp-grid-4">
          <button v-for="c in cards" :key="c.route" type="button" class="card mp-entry-card" @click="$emit('go', c.route)">
            <div class="mp-entry-icon">{{ c.icon }}</div>
            <div class="mp-entry-title">{{ c.title }}</div>
            <div class="mp-entry-desc">{{ c.desc }}</div>
            <div class="mp-entry-tags">
              <span v-for="t in c.tags" :key="t" class="tag">{{ t }}</span>
            </div>
          </button>
        </section>

        <section class="card mp-cap-card">
          <div class="card-hd"><span>当前 wasm 构建能力清单</span></div>
          <div class="mp-cap-grid">
            <div class="mp-cap-col">
              <div class="mp-cap-title">🎬 视频</div>
              <div class="mp-cap-row"><b>容器：</b>MP4 / MOV / MKV / WebM / AVI / FLV / MPEG-TS / M4V</div>
              <div class="mp-cap-row"><b>解码：</b>H.264 / H.265(HEVC) / VP8 / VP9 / AV1 / MPEG-1·2·4 / ProRes / DNxHD / Theora</div>
              <div class="mp-cap-row"><b>编码：</b>libx264 (H.264 软编) / MPEG-4 / MPEG-2 / MPEG-1 / H.263 / rawvideo</div>
              <div class="mp-cap-row"><b>字幕：</b>SRT / ASS / WebVTT / MOV_TEXT 软字幕封装（-c copy）</div>
            </div>
            <div class="mp-cap-col">
              <div class="mp-cap-title">🎵 音频</div>
              <div class="mp-cap-row"><b>解码：</b>PCM 全系列 / MP3 / AAC / Opus / FLAC / Vorbis / AMR-NB·WB / WMA</div>
              <div class="mp-cap-row"><b>编码：</b>PCM / MP3 (libmp3lame) / AAC / Opus (libopus) / FLAC / Vorbis / WMA v2 / AIFF / AU</div>
              <div class="mp-cap-row"><b>滤镜：</b>loudnorm / silenceremove / atempo / volume / amix / concat / highpass / lowpass / acompressor</div>
            </div>
            <div class="mp-cap-col">
              <div class="mp-cap-title">🖼️ 图片</div>
              <div class="mp-cap-row"><b>解码：</b>PNG / JPG / WebP / GIF / APNG / AVIF / JPEG XL / BMP / TIFF / TGA / QOI / ICO / HDR / EXR</div>
              <div class="mp-cap-row"><b>编码：</b>PNG / JPG / WebP (libwebp) / GIF / APNG / BMP / TIFF / TGA / QOI / ICO</div>
              <div class="mp-cap-row"><b>拼图与动图：</b>hstack / vstack 任意尺寸对齐拼图、区域框选 crop、缩放旋转</div>
            </div>
          </div>
        </section>
      </div>`,
  };

  G.HomePage = HomePage;
})();
