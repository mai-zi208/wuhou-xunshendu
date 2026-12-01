/**
 * ============================================================
 * map.js —— 舆图/地图页面逻辑
 * ============================================================
 *
 * 【这个页面是干什么的？】
 * 这是小程序的「地图页」（叫"舆图"是贴合武则天时代的古风叫法）。
 * 它有两种状态：
 *   1. 概览态：还没规划路线时，地图上把所有景点标成小圆点标记，
 *      页面下方列出历史行程，可以点开回看或删除。
 *   2. 路线态：智能体（utils/agent.js）规划好行程后，展示当天的
 *      时间轴（几点到哪个景点、站间怎么走、在哪吃饭）、地图上的
 *      路线折线、游览进度，还能画一张分享卡片图片保存或转发。
 * 路线态数据来自 agent 规划结果（app.globalData.route / 本机缓存
 * active_route），本页只负责「展示 + 微调」，不负责生成路线。
 *
 * 【关键概念】
 * - Page({...})：页面构造器。每个页面 js 都必须调用它注册页面，
 *   里面写 data（视图数据）、生命周期函数和各种事件处理函数。
 * - data 与 setData：data 里的字段会自动渲染到 wxml 模板；想更新
 *   视图必须调 this.setData({...})，直接给 this.data.xxx 赋值视图
 *   不会刷新（本项目里偶尔先直接改 route 对象内部字段、再整体
 *   setData，是为了复用同一份引用、少复制一层数据）。
 * - 页面生命周期：onLoad（进入页面，只执行一次）→ onShow（每次
 *   显示都执行，包括从别的页面返回）→ onReady（首次渲染完成）
 *   → onUnload（页面销毁）。本页只用了前两个。
 * - map 组件的 markers：地图标记数组，每项有 id、经纬度、图标和
 *   label（文字气泡）。本页把图标设成 1x1 的透明图，只用 label
 *   显示景点首字，做成「文字圆点」效果，省去了加载景点图片。
 * - map 组件的 polyline：折线数组，把一串经纬度点连成线，用来画
 *   游览路线。
 *
 * 【绘制约定】
 * 主折线只串景点，餐点单独用「餐」标记；直连折线先画出，
 * 再由 utils/path.js 异步替换为路网折线。
 *
 * 【和谁打交道？】
 * require 了景点/美食/掌故数据（data/ 目录）和坐标、路网、地理、
 * 图片、智能体等工具模块（utils/ 目录）；通过 app.globalData 读写
 * 当前路线（route）、网络状态（netOk）和安全区高度（safeTop/Bottom）。
 */

// require 是小程序的「导入」语法，把别的 js 文件导出的东西拿过来用。
// 下面依次导入本页需要的数据和工具模块：
const app = getApp();  // 拿到 app.js 实例，通过 app.globalData.xxx 读写全局共享数据
const spots = require("../../data/spots").spots;          // 基础景点列表（id、名称、所在区等）
const coords = require("../../utils/coords");              // 景点 id → [经度, 纬度] 的坐标表
const wzt = require("../../data/stories-wzt").spots;       // 掌故·武则天卷（第一人称讲解）
const gen = require("../../data/stories-general").spots;   // 掌故·通史卷
const extra = require("../../data/stories-extra").spots;   // 掌故·补充卷
const foods = require("../../data/food").foods;            // 美食推荐列表
const image = require("../../utils/image");                // 图片工具：牡丹装饰图、空白图标等
const agent = require("../../utils/agent");                // 智能体工具：掌故计数、游览进度、清理路线
const pathUtil = require("../../utils/path");              // 路网工具：把直连折线换成沿真实道路的折线
const dyn = require("../../utils/dyn");                    // 动态景点：后台沿路补充的新景点及其掌故
const geo = require("../../utils/geo");                    // 地理计算：外接框 bbox、地图缩放级别换算

// ============================================================
// 1. 模块级「查找表」：把数组转成对象，方便按 id 秒查
// ============================================================
// 为什么要建索引？后面画图时经常要「按 id 找景点/找美食」，
// 如果每次都遍历整个数组会很慢；先用 forEach 把 id 当键塞进对象，
// 之后 SPOT_BY_ID[id] 一步就能查到（对象键值查找几乎是 O(1)）。
const SPOT_BY_ID = {};
spots.forEach((s) => (SPOT_BY_ID[s.id] = s));
const FOOD_BY_ID = {};
foods.forEach((f) => (FOOD_BY_ID[f.id] = f));

// 基础景点 + 沿路新景：概览态画图时用，
// 把后台动态补充的景点（dyn.spots()）也拼进基础列表一起展示
function allSpots() {
  return spots.concat(dyn.spots());
}
// 按 id 查景点信息：先查基础数据，查不到再查动态景点；都没有返回 undefined
function spotById(id) {
  return SPOT_BY_ID[id] || dyn.byId(id);
}
// 按 id 取坐标，返回 [经度, 纬度] 数组（注意顺序是「经度在前」，
// 而 map 组件的 marker 用的是 { longitude, latitude } 两个字段，用的时候要对应好）：
// 动态景点自带 coords 数组时优先用它，否则回查静态坐标表 coords
function coordOf(id) {
  const d = dyn.byId(id);
  if (d && Array.isArray(d.coords)) return d.coords;
  return coords[id];
}

// ============================================================
// 2. 掌故索引：景点 id → 第一条掌故
// ============================================================
// 掌故索引：优先武则天卷，再通史卷、补充卷。
// 三卷按顺序遍历，!STORY_BY_SPOT[g.id] 保证「先来的赢」：
// 同一景点如果在武则天卷里已有掌故，后面两卷就不会覆盖它，
// 这样时间轴上展示给用户的永远是武则天第一人称的那条故事。
const STORY_BY_SPOT = {};
[wzt, gen, extra].forEach((vol) =>
  vol.forEach((g) => {
    const st = (g.stories || [])[0];
    if (st && !STORY_BY_SPOT[g.id]) STORY_BY_SPOT[g.id] = st;
  })
);

// ============================================================
// 3. 配色常量与通用小工具函数
// ============================================================
// 对应小程序整体的「水墨宣纸」古风配色，marker 标签和分享卡片里
// 反复用到，抽成常量避免色值散落各处、以后想改只改一处
const INK = "#1c1a17";      // 墨色：普通景点标签的底色
const PAPER = "#f6f1e6";    // 宣纸色：标签文字颜色
const PEONY = "#a3324f";    // 牡丹红：起点 / 第一站的标签底色
const GOLD = "#b8862b";     // 鎏金色：末站、餐点标签底色，也是路线折线的颜色
const HISTORY_KEY = "route_history";  // 历史行程写入本机缓存时用的键名

// 干什么：算两个经纬度点之间的直线距离（单位：公里）。
// 用的是地理学经典的 Haversine 公式：把地球近似成球体，
// 由两点经纬度差算出球面距离。判断站间该「步行 / 地铁 / 打车」全靠它。
function distKm(a, b) {
  const R = 6371;  // 地球平均半径约 6371 公里
  const rad = (v) => (v * Math.PI) / 180;  // 小工具：角度 → 弧度（三角函数要用弧度）
  const dLat = rad(b.latitude - a.latitude);    // 纬度差
  const dLng = rad(b.longitude - a.longitude);  // 经度差
  // Haversine 核心式：h = sin²(Δlat/2) + cos(lat1)·cos(lat2)·sin²(Δlng/2)
  const h =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  // Math.min(1, ...) 防止浮点误差让 sqrt(h) 略大于 1，导致 asin 算出 NaN
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

// 干什么：根据两点距离生成一句交通提示文案，如「步行 8 分钟」
// 「打车约 15 分钟 · 约 20 元」。
// 阈值是经验值：1.2 公里内步行、5 公里内坐地铁、更远打车。
// Math.max(5, ...) / Math.max(10, ...) 是给时间设下限，
// 避免出现「步行 0 分钟」这种奇怪的显示。
function legText(a, b) {
  const d = distKm(a, b);
  if (d < 1.2) return "步行 " + Math.max(5, Math.round(d * 15)) + " 分钟";
  if (d < 5) return "地铁约 " + Math.max(10, Math.round(d * 6)) + " 分钟";
  return "打车约 " + Math.max(10, Math.round((d / 28) * 60) + 6) + " 分钟 · 约 " + Math.round(d * 2.2 + 8) + " 元";
}

// 把数字补成两位，如 9 → "09"，用来拼 "09:05" 这种时间字符串
function pad2(n) { return String(n).padStart(2, "0"); }
// 地图标记用景点首字，不再加载景点图片
// （取名字第一个字当图标文字，比如「龙门石窟」显示「龙」，省流量也好看）
function firstChar(name) {
  const s = String(name || "").trim();
  return s ? s.charAt(0) : "景";  // 名字为空时兜底显示「景」
}
// 干什么：给 "HH:MM" 格式的时间加 m 分钟，返回新的 "HH:MM"。
// 做法：把时、分拆开换算成「从 0 点起的总分钟数」，加完再折回时分。
// Math.min(v, 23*60+30) 是防止时间越过当天 23:30（景点都关门了）。
function addMin(t, m) {
  const p = String(t || "09:00").split(":");
  let v = (+p[0] || 9) * 60 + (+p[1] || 0) + m;
  v = Math.min(v, 23 * 60 + 30);
  return pad2(Math.floor(v / 60)) + ":" + pad2(v % 60);
}

// ============================================================
// 从这里开始是页面本体：Page({...}) 把 data、生命周期、事件函数
// 打包交给微信去调用。
// ============================================================
Page({
  // ----------------------------------------------------------
  // 4. data：页面视图数据
  // ----------------------------------------------------------
  // wxml 模板里 {{xxx}} 绑定的就是这里的字段。改数据必须用 setData，
  // 视图才会重新渲染。一次 setData 里多塞几个字段，比连着调好几次
  // 更省（每次 setData 都要在「逻辑层」和「渲染层」之间传一次数据）。
  data: {
    latitude: 34.66,             // 地图中心纬度，默认值对准洛阳老城（古称神都）
    longitude: 112.47,           // 地图中心经度
    scale: 12,                   // 地图缩放级别（约 1~20），12 级能看全城概览
    markers: [],                 // 地图标记数组，交给 <map> 组件渲染
    spotTotal: spots.length,     // 景点总数，概览态文案「共 N 处」用
    polyline: [],                // 地图折线数组（游览路线）
    route: null,                 // 当前展示的完整行程（含 days 多天数组）；null = 概览态
    stops: [],                   // 当天的景点站列表（时间轴里的「站」）
    timeline: [],                // 当天时间轴：站点 + 美食 + 交通段按时间穿插排好
    tourNodes: [],               // 游览序列（景点与美食按时间排好，供「下一站」跳转）
    dayTabs: [],                 // 多日行程的日期切换标签（单日游时为空）
    dayIndex: 0,                 // 当前展示的是第几天（从 0 开始）
    peony: "",                   // 牡丹装饰图的图片地址（utils/image 生成）
    shareImg: "",                // 分享卡片生成后的临时图片路径
    showShare: false,            // 是否弹出分享卡片浮层
    mapH: 420,                   // 地图区域高度（px），onLoad 里按屏幕实际高度算
    netOk: true,                 // 有没有网；断网时页面顶部会提示
    history: [],                 // 历史行程列表（概览态下方展示）
    pickerOpen: false,           // 「添加景点」选择弹层是否打开
    pickerList: [],              // 可添加的景点候选列表
    touring: false,              // 是否处于「游览中」模式
    tourNo: 0                    // 当前游览到第几站（从 1 开始；0 表示没在游览）
  },

  // ----------------------------------------------------------
  // 5. 生命周期
  // ----------------------------------------------------------
  // onLoad：页面第一次加载时触发，整个页面生命周期只跑一次。
  // 这里做「和屏幕尺寸有关」的一次性初始化。
  onLoad() {
    let h = 700;  // 窗口高度兜底值（拿不到真实值时按 700px 算）
    try {
      // 新 API wx.getWindowInfo() 优先，老基础库退回 wx.getSystemInfoSync()，
      // 和 app.js 里量屏幕的写法是同一套兼容思路
      const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
      h = info.windowHeight || 700;
    } catch (e) {}
    this.setData({
      peony: image.peony(),               // 牡丹装饰图（路径/base64），概览态顶部用
      mapH: Math.round(h * 0.52),         // 地图占屏幕高度的 52%，剩下留给下方内容
      // 把 app.js 量好的安全区高度以「CSS 变量」的形式塞进 data，
      // wxml 里绑定到根节点 style，让页面内容避开状态栏和底部横条
      "--safe-top": app.globalData.safeTop + "px",
      "--safe-bottom": app.globalData.safeBottom + "px"
    });
  },
  // onShow：每次页面显示时触发（包括从景点详情页返回、从后台切回）。
  // 这里根据全局有没有路线，决定展示「路线态」还是「概览态」。
  onShow() {
    // 本页是自定义 tabBar 的第 2 个标签（索引 1），每次显示时把
    // 底部导航栏高亮切到「舆图」上
    const bar = typeof this.getTabBar === "function" && this.getTabBar();
    if (bar) bar.setData({ selected: 1 });
    // 同步全局网络状态，断网提示条靠它显示
    this.setData({ netOk: app.globalData.netOk });
    const route = app.globalData.route;
    // 有有效路线就画路线（keepDay=true 表示保留用户上次看的那一天），
    // 没有就回到概览态
    if (route && route.days && route.days.length) this.showRoute(route, true);
    else this.showOverview();
  },

  // ----------------------------------------------------------
  // 6. 概览态：圆形景点图 + 历史行程
  // ----------------------------------------------------------
  // 干什么：把全部景点画成地图上的文字圆点，并清空路线态的数据。
  // 什么时候触发：onShow 发现没有路线时调用。
  showOverview() {
    // 只保留「查得到坐标」的景点，避免坐标缺失导致 marker 画在 (0,0)
    const list = allSpots().filter((s) => coordOf(s.id));
    // _markerSpotIds 是挂在 this 上的私有映射（不放进 data，视图用不到它）：
    // marker 的 id（数组下标）→ 景点 id，点标记时靠它反查是哪个景点
    this._markerSpotIds = {};
    const markers = list.map((s, i) => {
      this._markerSpotIds[i] = s.id;
      const c = coordOf(s.id);
      return {
        id: i,                    // marker 在本页地图内唯一即可，用数组下标
        longitude: c[0],          // 注意 coordOf 返回 [经度, 纬度]
        latitude: c[1],
        width: 1,                 // 图标宽高设成 1 像素（几乎不可见）
        height: 1,
        iconPath: image.blank(),  // 用透明空白图占位——真正显示的是下面的 label
        label: {
          content: firstChar(s.name),  // 标签文字 = 景点名首字，如「龙」
          fontSize: 12,
          color: PAPER,                // 宣纸色文字
          bgColor: INK,                // 墨色圆底 → 看起来像个「文字小圆点」
          borderRadius: 12,            // 圆角拉满 → 圆形
          padding: 6,
          textAlign: "center",
          anchorX: 0,               // 标签相对 marker 点的偏移，0/0 = 正中央
          anchorY: 0
        }
      };
    });
    // 一次性 setData 多个字段：既更新标记，又把路线态的所有数据清零，
    // 相当于「回到初始视图」
    this.setData({
      markers,
      spotTotal: allSpots().length,
      polyline: [],
      route: null,
      stops: [],
      timeline: [],
      tourNodes: [],
      dayTabs: [],
      dayIndex: 0,
      latitude: 34.66,
      longitude: 112.47,
      scale: 12,
      touring: false,
      tourNo: 0,
      history: this.loadHistory()   // 顺便刷新历史行程列表
    });
  },
  // 干什么：读本机缓存里的历史行程，加工成页面可直接渲染的列表。
  // 返回：每项 { key 唯一键, title 标题, meta 概要文案, route 原始路线 }
  loadHistory() {
    let list = [];
    try { list = wx.getStorageSync(HISTORY_KEY) || []; } catch (e) {}
    // 缓存可能被改坏，先确保是数组再处理
    if (!Array.isArray(list)) list = [];
    return list
      // 过滤掉缺 days 的坏记录
      .filter((h) => h && h.route && Array.isArray(h.route.days) && h.route.days.length)
      .map((h, i) => {
        const days = h.route.days;
        // 总站点数 = 每天 stops 数量之和
        const total = days.reduce((a, d) => a + ((d.stops || []).length), 0);
        // 标题取第一天的前 3 个景点名拼成「A → B → C」，超过 3 个加「 等」
        const names = ((days[0] || {}).stops || [])
          .map((s) => s.name || (spotById(s.spot_id) || {}).name || "")
          .filter(Boolean);
        const title = names.length
          ? names.slice(0, 3).join(" → ") + (names.length > 3 ? " 等" : "")
          : "神都行程";
        // 概要：「2 日 · 8 站 · 11月30日」这样的文案
        const dt = new Date(h.at || Date.now());  // h.at 是保存时的时间戳
        const meta = (days.length > 1 ? days.length + " 日 · " : "") + total + " 站 · " +
          (dt.getMonth() + 1) + "月" + dt.getDate() + "日";
        // key 优先用保存时的签名 sig，没有就用下标兜底，保证列表渲染 key 唯一
        return { key: h.sig || "h" + i, title, meta, route: h.route };
      });
  },
  // 干什么：点击某条历史行程，把它重新载入并展示。
  // 触发：wxml 里历史列表的点击事件；e 是事件对象，
  // e.currentTarget.dataset.i 是列表下标（dataset 取出来的值都是字符串，
  // 前面的 + 号把它转成数字）。
  openHistory(e) {
    const item = this.data.history[+e.currentTarget.dataset.i];
    if (!item || !item.route) return;
    // 写回全局 + 本机缓存，让别的页面（首页等）也认这条路线
    app.globalData.route = item.route;
    try { wx.setStorageSync("active_route", item.route); } catch (err) {}
    // 从历史打开时回到第 1 天、退出游览模式
    this.setData({ dayIndex: 0, touring: false, tourNo: 0 });
    this.showRoute(item.route, false);
    // 自动往下滚一点，让用户直接看到路线内容而不是地图顶部
    // （wx.pageScrollTo 是整页滚动 API，duration 单位毫秒）
    wx.pageScrollTo({ scrollTop: this.data.mapH ? this.data.mapH * 0.4 : 260, duration: 200 });
  },
  // 干什么：删除一条历史行程（先弹窗二次确认，防误删）。
  // 触发：历史列表上的删除按钮点击
  delHistory(e) {
    const i = +e.currentTarget.dataset.i;
    const item = this.data.history[i];
    if (!item) return;
    // wx.showModal 是系统模态弹窗，success 回调里 r.confirm 表示用户点了确定
    wx.showModal({
      title: "删除这条行程？",
      content: "删除后不可恢复，当前路线不受影响。",
      confirmText: "删除",
      success: (r) => {
        if (!r.confirm) return;  // 点了取消就什么都不做
        // 重新读一遍缓存（以磁盘上的最新数据为准），把这条过滤掉再写回去
        let list = [];
        try { list = wx.getStorageSync(HISTORY_KEY) || []; } catch (err) {}
        list = (list || []).filter((h) => (h && (h.sig || "") !== item.key));
        try { wx.setStorageSync(HISTORY_KEY, list); } catch (err) {}
        this.setData({ history: this.loadHistory() });  // 刷新列表视图
        wx.showToast({ title: "已删除", icon: "none" });  // 轻提示，约 1.5 秒自动消失
      }
    });
  },

  // ----------------------------------------------------------
  // 7. 路线态展示
  // ----------------------------------------------------------
  // 干什么：后台补景完成后刷新当前路线。
  // 参数：route 最新路线；added 是新增景点（本页没用到，保留接口）。
  // 后台补景完成后刷新当前路线，保留当前日期与游览状态以外的视图
  refreshRoute(route, added) {
    if (!route || !Array.isArray(route.days) || !route.days.length) return;
    this.setData({ touring: false, tourNo: 0 });  // 路线变了，游览进度清零重来
    this.showRoute(route, true);                  // keepDay=true：停留在用户当前看的那天
  },
  // 干什么：进入/刷新「路线态」的总入口。
  // 参数：route 完整行程；keepDay 是否保留当前 dayIndex（false = 回到第 1 天）。
  // 做了什么：校验路线 → 写全局与缓存 → setData 路线 → 回调里 buildDay 画当天。
  showRoute(route, keepDay) {
    // 路线无效就退回概览态（return 把 showOverview 的返回值传出去）
    if (!route || !Array.isArray(route.days) || !route.days.length) return this.showOverview();
    app.globalData.route = route;
    try { wx.setStorageSync("active_route", route); } catch (e) {}
    // Math.min 防止原来停在第 3 天、新路线只有 2 天时下标越界
    const idx = keepDay ? Math.min(this.data.dayIndex, route.days.length - 1) : 0;
    // setData 的第二个参数是「渲染完成后的回调」：等视图更新完再 buildDay，
    // 保证 buildDay 里读 this.data.route 时已经是新数据
    this.setData({
      route,
      dayIndex: idx,
      history: [],      // 进入路线态就不需要历史列表了
      shareImg: "",     // 旧分享卡片作废，等 buildDay 末尾重新生成
      pickerOpen: false
    }, () => this.buildDay(idx));
  },
  // 干什么：本页最核心的函数——把「第 idx 天」的原始路线加工成
  // 视图需要的全部数据：站点列表、时间轴、地图标记、折线、日期标签、
  // 游览序列，最后一次性 setData 渲染，并异步请求路网折线。
  // 触发：showRoute 的 setData 回调、switchDay 切日期、增删站点之后。
  buildDay(idx) {
    const route = this.data.route;
    if (!route) return;
    const day = route.days[idx] || {};
    const raw = day.stops || [];   // 当天的原始站点数组（智能体规划出来的）
    // 出发点（仅首日展示）：线从当前位置起画。
    // isFinite 用来确认起终点经纬度是有效数字（没定位到时可能是 NaN）
    const start = idx === 0 && route.start && isFinite(route.start.latitude) && isFinite(route.start.longitude)
      ? route.start : null;
    // 把原始站点加工成模板要用的字段（补名称、贴士、掌故数等）
    const stops = raw.map((st, i) => {
      const s = spotById(st.spot_id) || {};
      // 掌故：先查武则天卷索引，再查动态景点自带的掌故
      const story = STORY_BY_SPOT[st.spot_id] || dyn.storiesOf(st.spot_id)[0] || null;
      return {
        spot_id: st.spot_id,
        name: st.name || s.name || "",
        arrive: st.arrive || "",     // 到达时间 "HH:MM"
        leave: st.leave || "",       // 离开时间 "HH:MM"
        // 贴士：优先用景点数据的第一条提示，其次用规划时的备注
        tip: (s.tips && s.tips[0]) || st.note || "",
        // 掌故条数 = 静态卷里的条数 + 动态补充的条数，模板上显示「X 个掌故」
        storyCount: (agent.storyCount[st.spot_id] || 0) + dyn.storiesOf(st.spot_id).length,
        storyTitle: story ? story.title : "",
        no: i + 1,                   // 第几站（从 1 开始，给人看的序号）
        isFirst: i === 0,            // 是否首站（标记底色用牡丹红）
        isLast: i === raw.length - 1 // 是否末站（底色用鎏金）
      };
    });

    // 美食节点：把规划结果里的 meals 和美食数据表联查，补全展示字段
    const meals = (day.meals || []).map((m) => {
      const f = FOOD_BY_ID[m.food_id] || {};
      const fc = f.coords || [];   // 美食坐标 [经度, 纬度]
      return {
        type: "meal",              // 时间轴模板靠 type 区分「站 / 餐 / 交通段」
        // key 是列表渲染用的唯一键：美食 id + 时间，避免同一餐厅吃两顿撞 key
        key: "meal-" + (m.food_id || "") + "-" + (m.time || ""),
        id: m.food_id || f.id || "",
        time: m.time || "12:30",   // 没给时间就默认午饭点
        name: f.name || "顺路美食",
        dishes: (f.dishes || []).join("、"),  // 招牌菜拼成一行
        avg: f.avg_price || 0,     // 人均消费
        hours: f.hours || "",      // 营业时间
        addr: f.address || "",     // 地址
        note: m.note || f.tips || "",
        longitude: fc[0] || 0,     // 0 表示坐标未知，后面画图时会跳过
        latitude: fc[1] || 0
      };
    });

    // 站点 + 美食按时间合并，站间交通段按站点顺序插入。
    // 做法：先把两类节点都装进 blocks（各带排序用的时间 t），再排序。
    // "HH:MM" 这种格式直接比字典序就等于比时间先后，
    // 所以用 localeCompare 排字符串就够了，不用换算成分钟数。
    const blocks = [];
    stops.forEach((st, i) => blocks.push({ t: st.arrive || "", kind: "stop", i }));
    meals.forEach((m) => blocks.push({ t: m.time || "", kind: "meal", m }));
    blocks.sort((a, b) => String(a.t).localeCompare(String(b.t)));

    // 按排好的顺序生成时间轴 timeline：每两个相邻站点之间插一段交通提示
    const legs = day.legs || [];   // 智能体算好的站间交通（mode 方式 / min 分钟）
    const timeline = [];
    let prevStop = -1;             // 上一个站点的下标，-1 表示还没有
    blocks.forEach((b) => {
      if (b.kind === "meal") {
        timeline.push(b.m);        // 美食节点直接入列
        return;
      }
      const i = b.i;
      if (prevStop >= 0) {
        // 有上一站 → 先补一段交通文案，再放当前站
        const llm = legs[prevStop];
        let text = "";
        if (llm && llm.min) text = (llm.mode || "") + " " + llm.min + " 分钟";
        else {
          // 智能体没算交通时，本地兜底：用直线距离估一句 legText。
          // 注意 coordOf 返回 [经度, 纬度]，要手动映射成 { latitude, longitude }
          const a = coordOf(stops[prevStop].spot_id);
          const c = coordOf(stops[i].spot_id);
          if (a && c) text = legText({ latitude: a[1], longitude: a[0] }, { latitude: c[1], longitude: c[0] });
        }
        if (text) timeline.push({ type: "leg", key: "leg-" + prevStop, text });
      }
      // Object.assign 把 type/key 合并进站点对象，生成时间轴里的 stop 节点
      timeline.push(Object.assign({ type: "stop", key: stops[i].spot_id + "-" + i }, stops[i]));
      prevStop = i;
    });

    // 出发段：从当前位置到首站（unshift 插到时间轴最前面）
    if (start) {
      const c0 = stops[0] ? coordOf(stops[0].spot_id) : null;
      let text = "从当前位置出发";
      if (c0) {
        text += " · " + legText(
          { latitude: start.latitude, longitude: start.longitude },
          { latitude: c0[1], longitude: c0[0] }
        );
      }
      timeline.unshift({ type: "start", key: "start", text: text });
    }

    // 地图 marker：圆形景点图 + 序号角标。
    // pts 收集折线要用的坐标点，markers 收集地图标记。
    // 注意 marker 的 id 分段规划：起点固定 900、景点用下标 0,1,2...、
    // 餐点用 950+i，互不撞号，tapMarker 才能靠 id 反查类型。
    const pts = [];
    const markers = [];
    this._markerSpotIds = {};
    if (start) {
      pts.push({ longitude: start.longitude, latitude: start.latitude });
      markers.push({
        id: 900,   // 专用 id，避开景点下标 0..n 和餐点 950+
        longitude: start.longitude,
        latitude: start.latitude,
        width: 1,
        height: 1,
        iconPath: image.blank(),
        label: {
          content: "起",               // 起点标「起」字，牡丹红底
          fontSize: 12,
          color: PAPER,
          bgColor: PEONY,
          borderRadius: 12,
          padding: 6,
          textAlign: "center",
          anchorX: 0,
          anchorY: 0
        }
      });
    }
    stops.forEach((st, i) => {
      const c = coordOf(st.spot_id);
      if (!c) return;                  // 查不到坐标的站直接跳过，不画标记也不入折线
      pts.push({ longitude: c[0], latitude: c[1] });
      this._markerSpotIds[i] = st.spot_id;  // 记下 marker id → 景点 id 的映射
      markers.push({
        id: i,
        longitude: c[0],
        latitude: c[1],
        width: 1,
        height: 1,
        iconPath: image.blank(),
        label: {
          content: firstChar(st.name),
          fontSize: 12,
          color: PAPER,
          // 首站牡丹红、末站鎏金、中间墨色，一眼看出行程起承转合
          bgColor: st.isFirst ? PEONY : st.isLast ? GOLD : INK,
          borderRadius: 12,
          padding: 6,
          textAlign: "center",
          anchorX: 0,
          anchorY: 0
        }
      });
    });

    // 用餐点单独标记，避免折线绕去餐厅却不显示原因
    this._mealMarkerIds = {};   // 餐点 marker id → 美食 id 的映射（tapMarker 反查用）
    meals.forEach((m, i) => {
      if (!m.longitude || !m.latitude) return;  // 坐标未知的餐点不画
      const mid = 950 + i;                      // 餐点 id 从 950 起，避开景点和起点
      if (m.id) this._mealMarkerIds[mid] = m.id;
      markers.push({
        id: mid,
        longitude: m.longitude,
        latitude: m.latitude,
        width: 1,
        height: 1,
        iconPath: image.blank(),
        label: {
          content: "餐",                        // 统一标「餐」字，鎏金底
          fontSize: 12,
          color: PAPER,
          bgColor: GOLD,
          borderRadius: 12,
          padding: 6,
          textAlign: "center",
          anchorX: 0,
          anchorY: 0
        }
      });
    });

    // 先画一条「直连折线」应急：把 pts 里的点按顺序连起来。
    // color 是 8 位十六进制 #RRGGBBAA，GOLD + "FF" 即鎏金色 + 完全不透明；
    // arrowLine: true 让线上带箭头，指示游览方向。
    const polyline = pts.length > 1
      ? [{ points: pts, color: GOLD + "FF", width: 4, dottedLine: false, arrowLine: true }]
      : [];

    // 主路线只串景点；用餐点单独用“餐”标记，不再把折线拉去餐厅
    // pathNodes：给「路网折线」用的节点序列（起点 + 按时间轴排好的景点）
    const pathNodes = (start ? [{ longitude: start.longitude, latitude: start.latitude }] : []).concat(
      timeline
        .filter((x) => x.type === "stop")
        .map((x) => {
          const c = coordOf(x.spot_id) || [];
          return { longitude: c[0] || 0, latitude: c[1] || 0 };
        })
    ).filter((n) => n.longitude && n.latitude);  // 再过滤一次坐标无效的
    // 把相邻节点两两配对成「路段」，短距离按步行、长距离按驾车去查路网
    const pathLegs = [];
    for (let i = 0; i < pathNodes.length - 1; i++) {
      const a = pathNodes[i];
      const b = pathNodes[i + 1];
      pathLegs.push({ o: a, d: b, mode: distKm(a, b) <= 1.8 ? "walking" : "driving" });
    }

    // 多日游才生成日期切换标签，单日游 dayTabs 为空、模板不渲染
    const dayTabs = route.days.length > 1
      ? route.days.map((d, i) => ({ i, label: "第" + (i + 1) + "日", on: i === idx }))
      : [];

    // 游览顺序：景点与美食按时间穿插。
    // 从时间轴里挑出「站」和「餐」两类节点，统一成 { type, id, key, name }，
    // 供 startTour / nextStop 按顺序一站站跳详情页用
    const tourNodes = timeline
      .filter((x) => x.type === "stop" || x.type === "meal")
      .map((x) => x.type === "meal"
        ? { type: "food", id: x.id, key: x.key, name: x.name }
        : { type: "spot", id: x.spot_id, key: x.key, name: x.name })
      .filter((n) => n.id);  // id 为空的节点没法跳转，剔除

    // fitPoints：地图「自动缩放到刚好框住全程」时要包含的所有点
    // （景点 + 起点 + 餐点），比只按景点算更完整
    const fitPoints = pts.slice();
    meals.forEach((m) => {
      if (m.longitude && m.latitude) fitPoints.push({ longitude: m.longitude, latitude: m.latitude });
    });
    // 先算这些点的外接框 bbox，再按框的跨度估算合适的缩放级别；
    // 点太少（<2）或算不出外接框时用 14 级兜底
    const bb = geo.bbox(fitPoints);
    const scale = bb && fitPoints.length >= 2
      ? geo.mercatorZoom(Math.max(800, 1.6 * bb.spanM), 360, bb.center.lat)
      : 14;

    // 一次性把当天所有视图数据塞进 setData（合并成一次跨层通信，
    // 比分开调十次 setData 快得多）。
    // 第二个参数是渲染完成回调：等地图按新数据画完，再去生成分享卡片、
    // 让地图视野自动框住整条路线。
    this.setData({
      stops,
      timeline,
      tourNodes,
      markers,
      polyline,
      dayTabs,
      dayIndex: idx,
      latitude: pts[0] ? pts[0].latitude : 34.66,    // 地图中心先对准第一站
      longitude: pts[0] ? pts[0].longitude : 112.47,
      scale: scale,
      shareImg: ""
    }, () => {
      this.drawShare();
      this.fitRoute(fitPoints);
    });

    // 取路网折线：成功则替换直连，失败保持虚线直连。
    // token 是「异步竞态保护」：用户快速切日期时会发起多次路网请求，
    // 回调里比对 this._pathToken 是否还是本次的 token，
    // 不是就说明界面已经切走了，直接丢弃这次旧结果，防止旧路线覆盖新路线。
    const token = (this._pathToken || 0) + 1;
    this._pathToken = token;
    if (pathLegs.length) {
      // pathUtil.routePaths 异步请求每个路段沿真实道路的点串
      pathUtil.routePaths(pathLegs, (paths) => {
        if (this._pathToken !== token) return;
        const lines = [];
        paths.forEach((p, i) => {
          // 某段取到路网点（>1 个）就用路网折线；取不到就退回直连并画成虚线，
          // 用户能直观看出「这段是估算的直线」
          const ok = p && p.length > 1;
          lines.push({
            points: ok ? p : [pathLegs[i].o, pathLegs[i].d],
            color: GOLD + "FF",
            width: 4,
            dottedLine: !ok,
            arrowLine: true
          });
        });
        // 只更新 polyline 一个字段，这是 setData 的「局部更新」思路；
        // 更细的写法如 setData({ "days[0].stops": ... }) 可以只改嵌套字段、
        // 少传整棵数据树，本页因为每次都是整天重算，所以整体替换 polyline 即可
        this.setData({ polyline: lines });
      });
    }
  },
  // ----------------------------------------------------------
  // 8. 地图视野与点击跳转
  // ----------------------------------------------------------
  // 干什么：按路线外接框自动缩放地图，让全程刚好填满可视区域。
  // 按路线外接框自动缩放，避免老城内多个景点叠在一起。
  // wx.createMapContext 是「地图组件上下文」API，拿到 <map> 实例后
  // 就能命令式地操作地图（这里用 includePoints 框选一批点）。
  fitRoute(points) {
    // 少于 2 个点没有「框」可言；老基础库可能没有这个 API，直接跳过
    if (!points || points.length < 2 || typeof wx.createMapContext !== "function") return;
    try {
      // 上下文对象创建一次就缓存到 this._mapCtx，后面复用，避免反复创建
      if (!this._mapCtx) this._mapCtx = wx.createMapContext("map", this);
      // includePoints：把视野缩放到刚好包含这些点；
      // padding 是 [上, 右, 下, 左] 四边留白（px），给顶部标题和底部内容让位
      this._mapCtx.includePoints({
        points: points.map((p) => ({ latitude: p.latitude, longitude: p.longitude })),
        padding: [90, 60, 90, 60]
      });
    } catch (e) {}
  },
  // 干什么：点地图上的标记 → 跳对应景点/美食详情页。
  // 触发：<map> 组件的 bindmarkertap 事件；
  // e.detail.markerId 是微信回传的 marker 的 id。
  tapMarker(e) {
    // 先用前面存好的两张映射表反查：是景点？还是餐点？
    const id = (this._markerSpotIds || {})[e.detail.markerId];
    // wx.navigateTo 是「保留当前页、打开新页」的跳转，url 带查询参数
    if (id) return wx.navigateTo({ url: "/pages/spot/spot?id=" + id });
    const mealId = (this._mealMarkerIds || {})[e.detail.markerId];
    if (mealId) wx.navigateTo({ url: "/pages/food/food?id=" + mealId });
  },
  // 干什么：点时间轴里的站点 → 跳景点详情页。
  // 触发：wxml 里站点节点的点击；景点 id 通过 data-id 属性传进来
  tapStop(e) {
    wx.navigateTo({ url: "/pages/spot/spot?id=" + e.currentTarget.dataset.id });
  },
  // 干什么：点站点下的掌故标题 → 同样跳景点详情页（看掌故全文）
  tapStory(e) {
    wx.navigateTo({ url: "/pages/spot/spot?id=" + e.currentTarget.dataset.id });
  },
  // 干什么：点时间轴里的美食节点 → 跳美食详情页；
  // 没有对应美食数据时兜底用弹窗展示信息。
  tapMeal(e) {
    const key = e.currentTarget.dataset.key;
    // 用 key 在时间轴里找回这个餐点节点对象
    const m = (this.data.timeline || []).find((x) => x.type === "meal" && x.key === key);
    if (!m) return;
    if (m.id) return wx.navigateTo({ url: "/pages/food/food?id=" + m.id });
    // 兜底：没有对应美食数据时仍用弹窗展示
    const lines = [];
    if (m.time) lines.push("时间：" + m.time);
    if (m.dishes) lines.push("招牌：" + m.dishes);
    if (m.avg) lines.push("人均：约 ¥" + m.avg);
    if (m.hours) lines.push("营业：" + m.hours);
    if (m.addr) lines.push("地址：" + m.addr);
    if (m.note) lines.push("贴士：" + m.note);
    // showCancel: false 只要一个确定按钮
    wx.showModal({ title: m.name, content: lines.join("\n"), showCancel: false, confirmText: "知道了" });
  },
  // 干什么：切换查看多日游的另一天。
  // 触发：日期标签的点击。切天要退出游览模式，再重画那一天。
  switchDay(e) {
    const i = +e.currentTarget.dataset.i;
    if (i === this.data.dayIndex) return;  // 点的就是当前天，什么都不做
    this.setData({ touring: false, tourNo: 0 });
    this.buildDay(i);
  },

  // ----------------------------------------------------------
  // 9. 取消 / 分享 / 存卡片
  // ----------------------------------------------------------
  // 干什么：作废当前路线、回到概览态（先弹窗确认）。
  // 触发：路线态里「取消路线」按钮
  cancelRoute() {
    wx.showModal({
      title: "取消此次路线？",
      content: "取消后回到神都舆图，历史行程仍会保留。",
      confirmText: "取消路线",
      success: (r) => {
        if (!r.confirm) return;
        app.globalData.route = null;   // 清掉全局路线
        agent.clearActive();           // 让 agent 模块也清掉「当前激活路线」相关状态
        this.showOverview();           // 视图回到概览态
      }
    });
  },
  // 干什么：打开分享卡片浮层。卡片是异步画的（见 drawShare），
  // 还没画好时先提示用户等一下
  openShare() {
    if (!this.data.shareImg) {
      wx.showToast({ title: "卡片生成中，稍后再试", icon: "none" });
      return;
    }
    this.setData({ showShare: true });
  },
  closeShare() { this.setData({ showShare: false }); },
  // 空函数：绑在浮层遮罩的 catchtap 上，用来「吃掉」点击事件，
  // 防止点卡片本体时冒泡到遮罩把浮层关了
  noop() {},
  // 干什么：把画好的分享卡片保存到手机相册。
  // 触发：分享浮层里的「保存」按钮
  saveShare() {
    const path = this.data.shareImg;
    if (!path) return;
    // wx.saveImageToPhotosAlbum 需要用户授权「相册」权限
    wx.saveImageToPhotosAlbum({
      filePath: path,
      success: () => wx.showToast({ title: "已保存到相册", icon: "none" }),
      fail: (e) => {
        // 失败原因里带 auth/deny 字样 = 用户拒绝过授权，
        // 这时引导他去设置页重新打开权限（wx.openSetting 打开小程序设置页）
        if (e && /auth|deny/i.test(e.errMsg || "")) {
          wx.showModal({
            title: "需要相册权限",
            content: "请在设置中允许保存图片到相册",
            confirmText: "去设置",
            success: (r) => { if (r.confirm) wx.openSetting(); }
          });
        } else {
          wx.showToast({ title: "保存失败", icon: "none" });
        }
      }
    });
  },
  // 干什么：微信右上角「···→ 转发」时由微信自动调用，
  // 返回转发给好友的卡片信息（标题、落地页、配图）。
  // 这是页面的分享钩子函数，不是我们自己调的。
  onShareAppMessage() {
    const route = this.data.route;
    const msg = {
      title: route && route.days ? "武后为你拟的神都行程" : "武后巡神都 · 神都舆图",
      path: "/pages/map/map"
    };
    // 分享卡片画好了就带上它当封面，没好就用微信默认的页面截图
    if (this.data.shareImg) msg.imageUrl = this.data.shareImg;
    return msg;
  },

  // ----------------------------------------------------------
  // 10. 游览模式：景点与美食按时间顺序串起来
  // ----------------------------------------------------------
  // 干什么：开始/继续「游览」——定位到该去的那一站并跳详情页。
  // 触发：路线态底部的「开始游览」按钮。
  // 进度存在 agent 模块（loadProgress/saveProgress），visited 是已逛过的景点 id 列表。
  startTour() {
    const nodes = this.data.tourNodes || [];
    if (!nodes.length) return;
    const route = this.data.route;
    const progress = agent.loadProgress(route);
    const visited = (progress && progress.visited) || [];
    let idx = 0;
    if (this.data.touring) {
      // 已经在游览中：停在当前站（Math.min 防止站数变少后下标越界）
      idx = Math.min(this.data.tourNo - 1, nodes.length - 1);
    } else {
      // 第一次开始：找「第一个还没逛过的景点」作为目标站，
      // 让重进小程序的用户能从上次断点继续
      const firstUnvisited = nodes.findIndex((n) => n.type === "spot" && visited.indexOf(n.id) < 0);
      if (firstUnvisited >= 0) idx = firstUnvisited;
    }
    const node = nodes[idx];
    // tourNo 从 1 开始计数（0 表示没在游览）
    this.setData({ touring: true, tourNo: idx + 1 });
    if (route) {
      // 保存进度：如果当前目标是景点就把它记为 current；
      // 是餐点就沿用原来的 current，避免「正在逛哪个景点」被清空
      agent.saveProgress(route, visited, node.type === "spot" ? node.id : ((progress && progress.current) || ""));
    }
    wx.showToast({ title: "开始游览 · 第 " + (idx + 1) + " 站", icon: "none" });
    this.navigateNode(node);
  },
  // 干什么：游览下一站——把当前站标记为「已逛」，前进一站并跳转。
  // 触发：详情页/游览条上的「下一站」按钮
  nextStop() {
    const nodes = this.data.tourNodes || [];
    const next = this.data.tourNo + 1;
    if (next > nodes.length) return;  // 已是最后一站，不再前进
    const route = this.data.route;
    const progress = agent.loadProgress(route);
    // .slice() 复制一份 visited 再改，避免直接改到 progress 里的原数组
    const visited = ((progress && progress.visited) || []).slice();
    const cur = nodes[this.data.tourNo - 1];
    // 当前站是景点且没记录过 → 加入已逛列表
    if (cur && cur.type === "spot" && visited.indexOf(cur.id) < 0) visited.push(cur.id);
    const target = nodes[next - 1];
    if (route) {
      agent.saveProgress(route, visited, target.type === "spot" ? target.id : ((progress && progress.current) || ""));
    }
    this.setData({ tourNo: next });
    this.navigateNode(target);
  },
  // 干什么：按节点类型跳到景点页或美食页（startTour/nextStop 共用的收尾动作）
  navigateNode(node) {
    if (!node) return;
    wx.navigateTo({
      url: node.type === "food"
        ? "/pages/food/food?id=" + node.id
        : "/pages/spot/spot?id=" + node.id
    });
  },

  // ----------------------------------------------------------
  // 11. 节点删除
  // ----------------------------------------------------------
  // 干什么：把某一站从当天行程里删掉，并重画路线。
  // 触发：时间轴站点上的删除按钮；景点 id 由 data-sid 传入
  deleteStop(e) {
    const id = e.currentTarget.dataset.sid;
    const route = this.data.route;
    if (!route) return;
    const day = route.days[this.data.dayIndex];
    if (!day) return;
    // 直接改 route 对象内部（它和 globalData.route 是同一份引用），
    // filter 生成不含该站的新数组
    day.stops = (day.stops || []).filter((s) => s.spot_id !== id);
    day.legs = [];   // 站变了，原来算好的站间交通作废，清空后由本地兜底重算
    // 全行程一站不剩了 → 等于取消路线，回概览态
    const total = route.days.reduce((a, d) => a + ((d.stops || []).length), 0);
    if (!total) {
      app.globalData.route = null;
      agent.clearActive();
      this.showOverview();
      return;
    }
    this.persist(route);   // 改动写回全局 + 本机缓存
    // 如果删空了当前这天，自动切到还有站点的那一天
    let idx = this.data.dayIndex;
    if (!(day.stops || []).length) {
      const found = route.days.findIndex((d) => (d.stops || []).length);
      idx = found >= 0 ? found : 0;
    }
    this.buildDay(idx);    // 重画
    wx.showToast({ title: "已删除该站", icon: "none" });
  },

  // ----------------------------------------------------------
  // 12. 末尾加号添加景点
  // ----------------------------------------------------------
  // 干什么：打开「添加景点」弹层，列出还没排进行程的景点。
  // 触发：时间轴末尾的「＋」按钮
  openAddSpot() {
    const route = this.data.route;
    if (!route) return;
    // used 记录所有天里已用过的景点 id，避免重复添加
    const used = {};
    route.days.forEach((d) => (d.stops || []).forEach((s) => (used[s.spot_id] = true)));
    // 候选列表 = 全部景点 - 已用景点，只挑弹层要展示的字段，数据更轻
    const list = allSpots().filter((s) => !used[s.id]).map((s) => ({
      id: s.id, name: s.name, district: s.district, category: s.category
    }));
    this.setData({ pickerOpen: true, pickerList: list });
  },
  closeAddSpot() { this.setData({ pickerOpen: false }); },
  // 干什么：把选中的景点追加到当天行程末尾。
  // 触发：弹层里某条景点的点击；景点 id 由 data-id 传入
  addSpot(e) {
    const id = e.currentTarget.dataset.id;
    const s = spotById(id);
    const route = this.data.route;
    if (!s || !route) return;
    const day = route.days[this.data.dayIndex];
    if (!day) return;
    // 到达时间：排在最后一站之后，离站时间 + 30 分钟路程；
    // 当天没有站了就从 09:00 开始；游览时长统一给 2 小时
    const last = (day.stops || [])[(day.stops || []).length - 1];
    const arrive = last && last.leave ? addMin(last.leave, 30) : "09:00";
    const leave = addMin(arrive, 120);
    day.stops = (day.stops || []).concat([{
      spot_id: id, name: s.name, arrive: arrive, leave: leave, note: "手动添加"
    }]);
    day.legs = [];   // 同 deleteStop：站序变了，交通段作废重算
    this.persist(route);
    this.setData({ pickerOpen: false });
    this.buildDay(this.data.dayIndex);   // 重画当天
    wx.showToast({ title: "已加入 " + s.name, icon: "none" });
  },
  // 干什么：把当前路线写回全局黑板 + 本机缓存（改完 route 都要调它）
  persist(route) {
    app.globalData.route = route;
    try { wx.setStorageSync("active_route", route); } catch (e) {}
  },
  // 干什么：重新规划——跳回首页（tabBar 页要用 switchTab，navigateTo 跳不了）
  rePlan() {
    wx.switchTab({ url: "/pages/index/index" });
  },

  // ----------------------------------------------------------
  // 13. 分享卡片绘制（Canvas 2D）
  // ----------------------------------------------------------
  // 干什么：按像素宽度把长文本逐字折行，返回行数组。
  // 为什么要逐字量？canvas 的 fillText 不会自动换行，
  // 而中文字宽不固定，只能用 ctx.measureText 一个字一个字试。
  // 参数：ctx 画布上下文；text 原文；maxW 每行最大宽度（px）
  wrapText(ctx, text, maxW) {
    const lines = [];
    let line = "";
    for (const ch of String(text || "")) {
      // 加上这个字就超宽了，且当前行已有内容 → 先把当前行收走，新行从这个字开始
      if (ctx.measureText(line + ch).width > maxW && line) {
        lines.push(line);
        line = ch;
      } else line += ch;
    }
    if (line) lines.push(line);  // 收尾：最后一行别忘了收进数组
    return lines;
  },
  // 干什么：在隐藏的 canvas 上画一张「行程分享卡片」长图，
  // 画完转成临时图片路径存进 shareImg，供浮层预览、保存相册、转发封面。
  // 触发：buildDay 渲染完成的回调里（路线一变就重画）。
  drawShare() {
    const route = this.data.route;
    if (!route) return;
    const stops = this.data.stops || [];
    const W = 750;                          // 卡片宽：750px 正好是常见设计稿宽
    const H = 300 + stops.length * 96 + 260; // 卡片高：头部 300 + 每站 96 + 尾部 260
    // wx.createSelectorQuery 是「查询页面节点」的 API：
    // .in(this) 限定在本页面找，.select 按 id 选中 canvas 节点，
    // .fields({ node: true }) 要求返回真正的 canvas 组件实例，
    // .exec 执行查询，结果在异步回调里给出
    wx.createSelectorQuery()
      .in(this)
      .select("#shareCanvas")
      .fields({ node: true, size: true })
      .exec((res) => {
        const canvas = res && res[0] && res[0].node;
        if (!canvas) return;
        // dpr（设备像素比）= 2：画布实际像素放大 2 倍再缩着画，
        // 这样在高清屏上导出的图不会发虚
        const dpr = 2;
        canvas.width = W * dpr;
        canvas.height = H * dpr;
        const ctx = canvas.getContext("2d");
        ctx.scale(dpr, dpr);  // 之后所有坐标都按 750 宽的「逻辑像素」写，省心

        // ① 底色 + 描边框：墨色铺满，内嵌一圈半透明鎏金细边框
        ctx.fillStyle = "#1c1a17";
        ctx.fillRect(0, 0, W, H);
        ctx.strokeStyle = "rgba(184,134,43,0.55)";
        ctx.lineWidth = 2;
        ctx.strokeRect(24, 24, W - 48, H - 48);

        // ② 头部文案：小标语 + 大标题 + 行程概要
        // fillText(文字, x, y) 的 y 是文字基线位置
        ctx.fillStyle = "#d9b96a";
        ctx.font = "22px sans-serif";
        ctx.fillText("以朕之名 · 游你之洛阳", 56, 88);
        ctx.fillStyle = "#f6f1e6";
        ctx.font = "bold 54px serif";
        ctx.fillText("武后巡神都", 56, 156);
        ctx.fillStyle = "rgba(246,241,230,0.6)";
        ctx.font = "24px sans-serif";
        const dayTip = route.days.length > 1 ? "第 " + (this.data.dayIndex + 1) + " 日 · " : "今日行程 · ";
        ctx.fillText(dayTip + stops.length + " 站 · 智能体当场拟旨", 56, 204);

        // ③ 站点列表：每站画一个时间轴圆点 + 连接竖线 + 时间 + 站名，
        //    y 是每站的起始纵坐标，画完一站下移 96
        let y = 268;
        stops.forEach((st, i) => {
          ctx.strokeStyle = "rgba(184,134,43,0.4)";
          ctx.lineWidth = 2;
          if (i < stops.length - 1) {  // 不是最后一站才画向下的连接线
            ctx.beginPath();
            ctx.moveTo(70, y + 16);
            ctx.lineTo(70, y + 96);
            ctx.stroke();
          }
          // 圆点配色和地图 marker 一致：首站牡丹红、末站鎏金、中间宣纸色
          ctx.fillStyle = i === 0 ? "#a3324f" : i === stops.length - 1 ? "#b8862b" : "#f6f1e6";
          ctx.beginPath();
          ctx.arc(70, y + 8, 9, 0, Math.PI * 2);  // arc(圆心x, 圆心y, 半径, 起始角, 结束角)
          ctx.fill();
          ctx.fillStyle = "#d9b96a";
          ctx.font = "22px sans-serif";
          ctx.fillText((st.arrive || "") + " — " + (st.leave || ""), 100, y + 2);
          ctx.fillStyle = "#f6f1e6";
          ctx.font = "bold 30px serif";
          ctx.fillText(st.no + ". " + st.name, 100, y + 42);
          y += 96;
        });

        // ④ 武后心语：把 route.wzt_message 折行后最多画 3 行（slice 截断防溢出）
        y += 8;
        ctx.fillStyle = "#d9b96a";
        ctx.font = "20px sans-serif";
        ctx.fillText("武 后 心 语", 56, y);
        y += 36;
        ctx.fillStyle = "rgba(246,241,230,0.85)";
        ctx.font = "26px serif";
        const lines = this.wrapText(ctx, "“" + (route.wzt_message || "") + "”", W - 112).slice(0, 3);
        lines.forEach((ln) => {
          ctx.fillText(ln, 56, y);
          y += 40;
        });

        // ⑤ 底部引导语
        ctx.fillStyle = "rgba(246,241,230,0.45)";
        ctx.font = "22px sans-serif";
        ctx.fillText("长按识别小程序 · 让武后为你拟旨", 56, H - 56);

        // ⑥ 把画布导出成临时图片文件，路径存进 shareImg 供预览/保存/转发用
        // （fail 留空：画卡片失败不影响主流程，静默忽略即可）
        wx.canvasToTempFilePath({
          canvas,
          success: (r) => this.setData({ shareImg: r.tempFilePath }),
          fail: () => {}
        });
      });
  }
});
