/**
 * 左侧悬浮竖状天气条（宽屏 > 1800px 显示）
 * ------------------------------------------------------------------
 * 全部逻辑 + 样式都在本文件内，不改动页面任何既有代码：
 *   - 自己注入 <style>
 *   - 自己往 body 末尾挂一个 <aside>，走 fixed 定位，不参与页面布局
 *   - 数据来自 Open-Meteo（见 apis/weather.html），无需 key
 *   - 字号最小 12px
 */
(function () {
    "use strict";

    /* ============================ 城市定义 ============================ */
    // 想加城市：三个数组同步加一项即可，数量不限
    const PLACES = ["渝北", "万州"];
    const LATITUDES = [29.72365, 30.81601];
    const LONGITUDES = [106.62382, 108.37407];

    const CITIES = PLACES.map(function (name, i) {
        return {
            name: name,
            lat: LATITUDES[i],
            lon: LONGITUDES[i]
        };
    });

    /* ============================ 常量 ============================ */
    const NODE_ID = "wx-dock";
    const STYLE_ID = "wx-dock-style";
    const MIN_WIDTH = 1801;                          // 页面宽度大于 1800 才显示
    const CACHE_KEY = "wx-dock-cache-v1";
    const CACHE_TTL = 30 * 60 * 1000;               // 缓存 30 分钟
    const DAY_NAMES = ["今天", "明天", "后天"];

    /* ============================ WMO 天气码 ============================ */
    const WMO = {
        0: ["晴", "☀️"], 1: ["晴多云", "🌤️"], 2: ["多云", "⛅"], 3: ["阴", "☁️"],
        45: ["雾", "🌫️"], 48: ["雾凇", "🌫️"],
        51: ["毛毛雨", "🌦️"], 53: ["毛毛雨", "🌦️"], 55: ["毛毛雨", "🌧️"],
        56: ["轻冻雨", "🌧️"], 57: ["强冻雨", "🌧️"],
        61: ["小雨", "🌦️"], 63: ["中雨", "🌧️"], 65: ["大雨", "🌧️"],
        66: ["冻雨", "🌧️"], 67: ["强冻雨", "🌧️"],
        71: ["小雪", "🌨️"], 73: ["中雪", "🌨️"], 75: ["大雪", "❄️"], 77: ["雪粒", "🌨️"],
        80: ["小阵雨", "🌦️"], 81: ["中阵雨", "🌧️"], 82: ["强阵雨", "⛈️"],
        85: ["小阵雪", "🌨️"], 86: ["大阵雪", "❄️"],
        95: ["雷阵雨", "⛈️"], 96: ["雷冰雹", "⛈️"], 97: ["雷阵雨", "⛈️"], 99: ["雷冰雹", "⛈️"]
    };

    function wmo(code) {
        return WMO[code] || ["多云", "⛅"];   // 接口只给数字，必须有兜底
    }

    // 把天气码归类，用来决定小图标底色
    function tone(code) {
        if (code === 0 || code === 1) return "sun";
        if (code === 2) return "partly";
        if (code === 3) return "cloud";
        if (code >= 45 && code <= 48) return "fog";
        if (code >= 51 && code <= 67) return "rain";
        if ((code >= 71 && code <= 77) || (code >= 85 && code <= 86)) return "snow";
        if (code >= 80 && code <= 82) return "rain";
        if (code >= 95) return "storm";
        return "cloud";
    }

    /* ============================ 样式 ============================ */
    const CSS = `
#wx-dock{
    position:fixed;top:50%;width:104px;z-index:60;
    /* 贴着中间内容区左边缘外侧，但不会钻到内容底下 */
    left:clamp(8px,calc((100vw - 1490px)/2 - 162px),120px);
    display:flex;flex-direction:column;gap:6px;
    padding:12px 7px;
    border-radius:16px;
    background:linear-gradient(168deg,rgba(255,255,255,.95) 0%,rgba(247,251,255,.84) 100%);
    border:1px solid rgba(255,255,255,.85);
    box-shadow:0 20px 44px -22px rgba(16,44,80,.42),0 2px 10px rgba(16,44,80,.06),inset 0 1px 0 rgba(255,255,255,.9);
    -webkit-backdrop-filter:blur(16px) saturate(150%);
    backdrop-filter:blur(16px) saturate(150%);
    color:#26313f;
    font-family:"PingFang SC","Microsoft YaHei","Segoe UI",system-ui,sans-serif;
    font-size:12px;
    line-height:1.5;
    text-align:left;
    box-sizing:border-box;
    transform:translateY(-50%) translateX(-14px) scale(.98);
    opacity:0;visibility:hidden;pointer-events:none;
    transition:opacity .4s ease,transform .45s cubic-bezier(.22,.9,.3,1),visibility .4s;
    max-height:calc(100vh - 20px);
    overflow-y:auto;overscroll-behavior:contain;
    scrollbar-width:none;
}
#wx-dock.wx-in{
    opacity:1;visibility:visible;pointer-events:auto;
    transform:translateY(-50%) translateX(0) scale(1);
}
#wx-dock::-webkit-scrollbar{width:0;height:0}
@media (max-width:1800px){#wx-dock{display:none!important}}

/* ---- 顶部标题 ---- */
.wx-head{display:flex;align-items:center;gap:5px;padding:0 2px}
.wx-title{
    font-size:12px;font-weight:700;letter-spacing:.14em;
    background-image:linear-gradient(90deg,#008DFF,#30C5AF);
    -webkit-background-clip:text;background-clip:text;
    color:transparent;white-space:nowrap;
}
.wx-dot{
    flex:none;width:5px;height:5px;border-radius:50%;background:#30C5AF;
    box-shadow:0 0 0 3px rgba(48,197,175,.16);
    animation:wx-pulse 2.4s ease-in-out infinite;
}
@keyframes wx-pulse{
    0%,100%{box-shadow:0 0 0 3px rgba(48,197,175,.16)}
    50%{box-shadow:0 0 0 5px rgba(48,197,175,.06)}
}
.wx-refresh{
    margin-left:auto;width:20px;height:20px;padding:0;
    display:grid;place-items:center;
    border:0;background:transparent;color:#a4b2c4;
    font-size:14px;line-height:1;cursor:pointer;border-radius:50%;
    transition:color .2s,background .2s,transform .45s;
}
.wx-refresh:hover{color:#1f6feb;background:rgba(0,141,255,.1);transform:rotate(120deg)}
.wx-refresh.wx-spin{color:#1f6feb;animation:wx-spin 1s linear infinite}
@keyframes wx-spin{to{transform:rotate(360deg)}}

/* ---- 城市卡片 ---- */
.wx-card{padding:7px 0 6px;border-top:1px dashed rgba(125,152,184,.22);min-width:0}
.wx-card:first-child{border-top:0;padding-top:2px}
.wx-card:last-child{padding-bottom:2px}
.wx-city{display:flex;align-items:center;gap:5px;min-width:0}
.wx-pin{
    flex:0 0 3px;width:3px;height:12px;border-radius:2px;
    background:linear-gradient(180deg,#008DFF,#30C5AF);
}
.wx-city b{
    font-size:14px;font-weight:600;color:#22303f;letter-spacing:.02em;
    white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
}
.wx-cond{
    margin-left:auto;font-size:12px;font-weight:400;color:#8798ab;
    white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
}

/* ---- 实时 ---- */
.wx-now{display:flex;align-items:center;gap:7px;margin-top:6px}
.wx-bubble{
    flex:0 0 30px;width:30px;height:30px;border-radius:11px;
    display:grid;place-items:center;font-size:17px;line-height:1;
    box-shadow:inset 0 1px 0 rgba(255,255,255,.7),0 4px 10px -5px rgba(20,50,90,.45);
}
.wx-bubble[data-tone="sun"]{background:linear-gradient(150deg,#fff3c4,#ffcf5c)}
.wx-bubble[data-tone="partly"]{background:linear-gradient(150deg,#eaf3ff,#c3d9f5)}
.wx-bubble[data-tone="cloud"]{background:linear-gradient(150deg,#f0f4f9,#d7e1ed)}
.wx-bubble[data-tone="fog"]{background:linear-gradient(150deg,#edf1f4,#cdd8e0)}
.wx-bubble[data-tone="rain"]{background:linear-gradient(150deg,#e2efff,#aecbf2)}
.wx-bubble[data-tone="snow"]{background:linear-gradient(150deg,#f2f9ff,#d3e8ff)}
.wx-bubble[data-tone="storm"]{background:linear-gradient(150deg,#eae6ff,#c1b7f2)}
.wx-nowtext{min-width:0;flex:1}
.wx-temp{
    font-size:26px;font-weight:300;line-height:1.05;letter-spacing:-.02em;
    color:#1d2833;font-variant-numeric:tabular-nums;
}
.wx-sub{
    font-size:12px;color:#93a3b6;margin-top:6px;line-height:1.4;
    white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
}

/* ---- 三天预报（每天两行：名字+温度 / 图标+天气文字） ---- */
.wx-days{margin-top:6px;display:flex;flex-direction:column;gap:0}
.wx-day{
    display:flex;flex-direction:column;gap:1px;
    padding:3px 5px;border-radius:8px;
    transition:background .2s;
}
.wx-day:hover{background:rgba(0,141,255,.08)}
.wx-day-top{display:flex;align-items:baseline;justify-content:space-between;gap:4px}
.wx-day-n{font-size:12px;color:#7b8ca0;white-space:nowrap}
.wx-day-t{
    font-size:12px;font-variant-numeric:tabular-nums;
    color:#4a5867;white-space:nowrap;letter-spacing:.01em;
}
.wx-day-t .lo{font-weight:600;color:#e0453a}
.wx-day-t .hi{font-weight:400;color:#6f8fb8}
.wx-day-t .sep{color:#c3cedb;margin:0 2px}
.wx-day-bot{display:flex;align-items:center;gap:4px;min-width:0}
.wx-day-i{flex:none;font-size:13px;line-height:1}
.wx-day-c{
    font-size:12px;color:#8a99ac;
    white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
}

/* ---- 日出日落（竖排） ---- */
.wx-sun{
    display:flex;flex-direction:column;gap:2px;
    margin-top:6px;padding-top:6px;
    border-top:1px solid rgba(125,152,184,.14);
}
.wx-sun span{
    display:flex;align-items:center;gap:4px;
    font-size:12px;color:#8a99ac;white-space:nowrap;
}
.wx-sun i{font-style:normal;font-size:12px;line-height:1}
.wx-sun b{font-weight:500;color:#5d6d80;font-variant-numeric:tabular-nums}

/* ---- 骨架 / 错误 ---- */
.wx-sk{
    height:9px;border-radius:6px;margin:7px 2px;
    background:linear-gradient(90deg,rgba(140,168,200,.16) 0%,rgba(140,168,200,.34) 50%,rgba(140,168,200,.16) 100%);
    background-size:220% 100%;
    animation:wx-shimmer 1.2s ease-in-out infinite;
}
.wx-sk-l{width:62%}
.wx-sk-s{height:7px;width:46%;margin-top:4px}
@keyframes wx-shimmer{from{background-position:120% 0}to{background-position:-120% 0}}
.wx-err{font-size:12px;color:#c9564d;padding:4px 2px;line-height:1.5}

/* ---- 夜间模式 ---- */
body.dark-mode #wx-dock{
    background:linear-gradient(168deg,rgba(38,48,66,.94) 0%,rgba(24,32,46,.9) 100%);
    border-color:rgba(255,255,255,.07);
    box-shadow:0 20px 44px -22px rgba(0,0,0,.8),0 2px 10px rgba(0,0,0,.4),inset 0 1px 0 rgba(255,255,255,.05);
    color:#e2e8f0;
}
body.dark-mode .wx-title{background-image:linear-gradient(90deg,#7fd0ff,#5ee0c9)}
body.dark-mode .wx-refresh{color:#7f8ea3}
body.dark-mode .wx-refresh:hover{color:#8ec5ff;background:rgba(95,176,255,.14)}
body.dark-mode .wx-refresh.wx-spin{color:#8ec5ff}
body.dark-mode .wx-card{border-top-color:rgba(125,152,184,.18)}
body.dark-mode .wx-city b{color:#e8eef7}
body.dark-mode .wx-cond,
body.dark-mode .wx-day-n,
body.dark-mode .wx-day-c,
body.dark-mode .wx-sun span{color:#8fa1b8}
body.dark-mode .wx-day:hover{background:rgba(95,176,255,.1)}
body.dark-mode .wx-temp{color:#f1f6fc}
body.dark-mode .wx-sub{color:#7f8ea3}
body.dark-mode .wx-day-t{color:#d7e1ee}
body.dark-mode .wx-day-t .lo{color:#ff8d80}
body.dark-mode .wx-day-t .hi{color:#8ab6e8}
body.dark-mode .wx-day-t .sep{color:#455468}
body.dark-mode .wx-sun{border-top-color:rgba(125,152,184,.12)}
body.dark-mode .wx-sun b{color:#c3d2e4}
body.dark-mode .wx-bubble{filter:brightness(.86) saturate(.95)}
body.dark-mode .wx-sk{
    background:linear-gradient(90deg,rgba(120,150,190,.12) 0%,rgba(120,150,190,.26) 50%,rgba(120,150,190,.12) 100%);
    background-size:220% 100%;
}
body.dark-mode .wx-err{color:#ff8f86}
`;

    /* ============================ 工具函数 ============================ */
    function el(tag, cls, text) {
        const n = document.createElement(tag);
        if (cls) n.className = cls;
        if (text != null) n.textContent = text;
        return n;
    }

    function injectStyle() {
        if (document.getElementById(STYLE_ID)) return;
        const style = document.createElement("style");
        style.id = STYLE_ID;
        style.textContent = CSS;
        (document.head || document.documentElement).appendChild(style);
    }

    function timeHM(iso) {
        if (!iso) return "--:--";
        const m = /T(\d{2}:\d{2})/.exec(iso);
        return m ? m[1] : "--:--";
    }

    function round(v) {
        return (v == null || isNaN(v)) ? "--" : Math.round(v);
    }

    /* ============================ 请求 ============================ */
    async function fetchCity(city) {
        const url = "https://api.open-meteo.com/v1/forecast"
            + "?latitude=" + city.lat
            + "&longitude=" + city.lon
            + "&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m,is_day"
            + "&daily=weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset"
            + "&timezone=auto&forecast_days=3";
        const res = await fetch(url, { cache: "no-store" });
        if (!res.ok) {
            // 参数错时返回的也是正经 JSON：{"error":true,"reason":"..."}
            const err = await res.json().catch(function () { return {}; });
            throw new Error(err.reason || ("HTTP " + res.status));
        }
        return { city: city.name, data: await res.json() };
    }

    /* ============================ 缓存 ============================ */
    function readCache() {
        try {
            const raw = localStorage.getItem(CACHE_KEY);
            if (!raw) return null;
            const obj = JSON.parse(raw);
            if (!obj || !obj.ts || !Array.isArray(obj.rows)) return null;
            if (Date.now() - obj.ts > CACHE_TTL) return null;
            if (obj.rows.length !== CITIES.length) return null;
            return obj;
        } catch (e) {
            return null;
        }
    }

    function writeCache(rows) {
        try {
            localStorage.setItem(CACHE_KEY, JSON.stringify({ ts: Date.now(), rows: rows }));
        } catch (e) { /* 存不了就算了，只影响下次打开速度 */ }
    }

    /* ============================ 渲染 ============================ */
    const state = { loading: false, rows: null, ts: 0, error: "" };

    function buildCard(row, index) {
        const card = el("section", "wx-card");
        const d = row.data || {};
        const cur = d.current || {};
        const daily = d.daily || {};

        const cityHead = el("div", "wx-city");
        cityHead.appendChild(el("span", "wx-pin"));
        cityHead.appendChild(el("b", null, row.city));
        card.appendChild(cityHead);

        if (row.error) {
            cityHead.appendChild(el("span", "wx-cond", "离线"));
            card.appendChild(el("div", "wx-err", row.error));
            return card;
        }

        const code = cur.weather_code != null
            ? cur.weather_code
            : (daily.weather_code ? daily.weather_code[0] : undefined);
        const info = wmo(code);
        const isDay = cur.is_day !== 0;

        let icon = info[1];
        if (!isDay && (code === 0 || code === 1)) icon = "🌙";
        else if (!isDay && code === 2) icon = "☁️";

        cityHead.appendChild(el("span", "wx-cond", info[0]));

        // 实时温度
        const now = el("div", "wx-now");
        const bubble = el("div", "wx-bubble", icon);
        bubble.setAttribute("data-tone", tone(code));
        now.appendChild(bubble);

        const textBox = el("div", "wx-nowtext");
        textBox.appendChild(el("div", "wx-temp", round(cur.temperature_2m) + "°"));
        now.appendChild(textBox);
        card.appendChild(now);

        const subBits = [];
        if (cur.apparent_temperature != null) subBits.push("体感 " + round(cur.apparent_temperature) + "°");
        if (cur.wind_speed_10m != null) subBits.push("风 " + round(cur.wind_speed_10m));
        const sub = el("div", "wx-sub", subBits.join(" · ") || (d.timezone || ""));
        sub.title = subBits.join(" · ");
        card.appendChild(sub);

        // 三天预报（daily 里每一列都是按 daily.time 对齐的数组）
        const dates = daily.time || [];
        const days = el("div", "wx-days");
        dates.slice(0, 3).forEach(function (date, i) {
            const dayCode = daily.weather_code ? daily.weather_code[i] : code;
            const dayInfo = wmo(dayCode);
            const loVal = round(daily.temperature_2m_min ? daily.temperature_2m_min[i] : null);
            const hiVal = round(daily.temperature_2m_max ? daily.temperature_2m_max[i] : null);
            const rowEl = el("div", "wx-day");
            rowEl.title = date + " " + dayInfo[0] + " · 低温 " + loVal + "° / 高温 " + hiVal + "°";

            const top = el("div", "wx-day-top");
            top.appendChild(el("span", "wx-day-n", DAY_NAMES[i] || date));

            const temps = el("span", "wx-day-t");
            temps.appendChild(el("span", "lo", loVal + "°"));
            temps.appendChild(el("span", "sep", "/"));
            temps.appendChild(el("span", "hi", hiVal + "°"));
            top.appendChild(temps);
            rowEl.appendChild(top);

            const bot = el("div", "wx-day-bot");
            bot.appendChild(el("span", "wx-day-i", dayInfo[1]));
            bot.appendChild(el("span", "wx-day-c", dayInfo[0]));
            rowEl.appendChild(bot);

            days.appendChild(rowEl);
        });
        card.appendChild(days);

        // 今天日出日落：只给主城市（第一个）显示
        if (index === 0) {
            const sun = el("div", "wx-sun");
            const rise = el("span");
            rise.title = "日出";
            rise.appendChild(el("i", null, "🌅"));
            rise.appendChild(document.createTextNode("日出 "));
            rise.appendChild(el("b", null, timeHM(daily.sunrise && daily.sunrise[0])));
            const set = el("span");
            set.title = "日落";
            set.appendChild(el("i", null, "🌇"));
            set.appendChild(document.createTextNode("日落 "));
            set.appendChild(el("b", null, timeHM(daily.sunset && daily.sunset[0])));
            sun.appendChild(rise);
            sun.appendChild(set);
            card.appendChild(sun);
        }

        return card;
    }

    function buildSkeleton(city) {
        const card = el("section", "wx-card");
        const head = el("div", "wx-city");
        head.appendChild(el("span", "wx-pin"));
        head.appendChild(el("b", null, city.name));
        card.appendChild(head);
        card.appendChild(el("div", "wx-sk wx-sk-l"));
        card.appendChild(el("div", "wx-sk wx-sk-s"));
        card.appendChild(el("div", "wx-sk"));
        card.appendChild(el("div", "wx-sk wx-sk-s"));
        return card;
    }

    let bodyEl = null;
    let refreshBtn = null;

    function render() {
        if (!bodyEl) return;
        bodyEl.textContent = "";

        if (!state.rows || !state.rows.length) {
            // 首次加载 / 全失败
            CITIES.forEach(function (c) { bodyEl.appendChild(buildSkeleton(c)); });
            if (state.error && !state.loading) bodyEl.appendChild(el("div", "wx-err", state.error));
            return;
        }
        state.rows.forEach(function (row, i) { bodyEl.appendChild(buildCard(row, i)); });
        if (state.error) bodyEl.appendChild(el("div", "wx-err", state.error));
    }

    /* ============================ 加载 ============================ */
    function load(force) {
        if (state.loading) return;

        if (!force) {
            const cached = readCache();
            if (cached) {
                state.rows = cached.rows;
                state.ts = cached.ts;
                render();
                return;
            }
        }

        state.loading = true;
        state.error = "";
        if (refreshBtn) refreshBtn.classList.add("wx-spin");
        render();

        Promise.allSettled(CITIES.map(fetchCity)).then(function (results) {
            const rows = results.map(function (r, i) {
                if (r.status === "fulfilled") return r.value;
                return {
                    city: CITIES[i].name,
                    error: (r.reason && r.reason.message) || "天气获取失败"
                };
            });

            const allFailed = rows.every(function (r) { return !!r.error; });
            state.rows = rows;
            state.ts = Date.now();
            state.error = allFailed ? (rows[0].error || "天气获取失败") : "";
            state.loading = false;
            if (refreshBtn) refreshBtn.classList.remove("wx-spin");

            if (!allFailed) writeCache(rows);
            render();
        });
    }

    /* ============================ 初始化 ============================ */
    function init() {
        if (document.getElementById(NODE_ID)) return;

        injectStyle();

        const dock = document.createElement("aside");
        dock.id = NODE_ID;
        dock.setAttribute("role", "complementary");
        dock.setAttribute("aria-label", "城市天气");

        const head = el("div", "wx-head");
        head.appendChild(el("span", "wx-dot"));
        head.appendChild(el("span", "wx-title", "天气"));

        refreshBtn = el("button", "wx-refresh", "⟳");
        refreshBtn.type = "button";
        refreshBtn.title = "刷新天气";
        refreshBtn.setAttribute("aria-label", "刷新天气");
        refreshBtn.addEventListener("click", function () { load(true); });
        head.appendChild(refreshBtn);
        dock.appendChild(head);

        bodyEl = el("div", "wx-body");
        dock.appendChild(bodyEl);

        document.body.appendChild(dock);

        // 宽屏才出现，窄屏彻底不请求
        const mq = window.matchMedia("(min-width: " + MIN_WIDTH + "px)");
        function syncVisible() {
            if (mq.matches) {
                dock.classList.add("wx-in");
                if (!state.rows && !state.loading) load(false);
            } else {
                dock.classList.remove("wx-in");
            }
        }

        if (mq.addEventListener) mq.addEventListener("change", syncVisible);
        else if (mq.addListener) mq.addListener(syncVisible);
        window.addEventListener("resize", syncVisible, { passive: true });

        // 定时静默刷新（只在显示且页面可见时）
        setInterval(function () {
            if (mq.matches && !document.hidden) load(true);
        }, CACHE_TTL);

        syncVisible();
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", init);
    } else {
        init();
    }
})();
