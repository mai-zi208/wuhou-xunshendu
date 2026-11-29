// 舆图页：概览态（全部景点 marker + 历史行程）与路线态（时间轴、路网折线、游览进度、分享卡片）。
// 路线态数据来自 agent 规划结果（app.globalData.route / 本机 active_route）。
// 绘制约定：主折线只串景点，餐点单独用「餐」标记；直连折线先画出，再由 utils/path.js 异步替换为路网折线。
const app = getApp();
const spots = require("../../data/spots").spots;
const coords = require("../../utils/coords");
const wzt = require("../../data/stories-wzt").spots;
const gen = require("../../data/stories-general").spots;
const extra = require("../../data/stories-extra").spots;
const foods = require("../../data/food").foods;
const image = require("../../utils/image");
const agent = require("../../utils/agent");
const pathUtil = require("../../utils/path");
const dyn = require("../../utils/dyn");
const geo = require("../../utils/geo");

const SPOT_BY_ID = {};
spots.forEach((s) => (SPOT_BY_ID[s.id] = s));
const FOOD_BY_ID = {};
foods.forEach((f) => (FOOD_BY_ID[f.id] = f));

// 基础景点 + 沿路新景
function allSpots() {
  return spots.concat(dyn.spots());
}
function spotById(id) {
  return SPOT_BY_ID[id] || dyn.byId(id);
}
function coordOf(id) {
  const d = dyn.byId(id);
  if (d && Array.isArray(d.coords)) return d.coords;
  return coords[id];
}

// 掌故索引：优先武则天卷，再通史卷、补充卷
const STORY_BY_SPOT = {};
[wzt, gen, extra].forEach((vol) =>
  vol.forEach((g) => {
    const st = (g.stories || [])[0];
    if (st && !STORY_BY_SPOT[g.id]) STORY_BY_SPOT[g.id] = st;
  })
);

const INK = "#1c1a17";
const PAPER = "#f6f1e6";
const PEONY = "#a3324f";
const GOLD = "#b8862b";
const HISTORY_KEY = "route_history";

function distKm(a, b) {
  const R = 6371;
  const rad = (v) => (v * Math.PI) / 180;
  const dLat = rad(b.latitude - a.latitude);
  const dLng = rad(b.longitude - a.longitude);
  const h =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

function legText(a, b) {
  const d = distKm(a, b);
  if (d < 1.2) return "步行 " + Math.max(5, Math.round(d * 15)) + " 分钟";
  if (d < 5) return "地铁约 " + Math.max(10, Math.round(d * 6)) + " 分钟";
  return "打车约 " + Math.max(10, Math.round((d / 28) * 60) + 6) + " 分钟 · 约 " + Math.round(d * 2.2 + 8) + " 元";
}

function pad2(n) { return String(n).padStart(2, "0"); }
// 地图标记用景点首字，不再加载景点图片
function firstChar(name) {
  const s = String(name || "").trim();
  return s ? s.charAt(0) : "景";
}
function addMin(t, m) {
  const p = String(t || "09:00").split(":");
  let v = (+p[0] || 9) * 60 + (+p[1] || 0) + m;
  v = Math.min(v, 23 * 60 + 30);
  return pad2(Math.floor(v / 60)) + ":" + pad2(v % 60);
}

Page({
  data: {
    latitude: 34.66,
    longitude: 112.47,
    scale: 12,
    markers: [],
    spotTotal: spots.length,
    polyline: [],
    route: null,
    stops: [],
    timeline: [],
    tourNodes: [],
    dayTabs: [],
    dayIndex: 0,
    peony: "",
    shareImg: "",
    showShare: false,
    mapH: 420,
    netOk: true,
    history: [],
    pickerOpen: false,
    pickerList: [],
    touring: false,
    tourNo: 0
  },
  onLoad() {
    let h = 700;
    try {
      const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
      h = info.windowHeight || 700;
    } catch (e) {}
    this.setData({
      peony: image.peony(),
      mapH: Math.round(h * 0.52),
      "--safe-top": app.globalData.safeTop + "px",
      "--safe-bottom": app.globalData.safeBottom + "px"
    });
  },
  onShow() {
    const bar = typeof this.getTabBar === "function" && this.getTabBar();
    if (bar) bar.setData({ selected: 1 });
    this.setData({ netOk: app.globalData.netOk });
    const route = app.globalData.route;
    if (route && route.days && route.days.length) this.showRoute(route, true);
    else this.showOverview();
  },

  // ---- 概览：圆形景点图 + 历史行程 ----
  showOverview() {
    const list = allSpots().filter((s) => coordOf(s.id));
    this._markerSpotIds = {};
    const markers = list.map((s, i) => {
      this._markerSpotIds[i] = s.id;
      const c = coordOf(s.id);
      return {
        id: i,
        longitude: c[0],
        latitude: c[1],
        width: 1,
        height: 1,
        iconPath: image.blank(),
        label: {
          content: firstChar(s.name),
          fontSize: 12,
          color: PAPER,
          bgColor: INK,
          borderRadius: 12,
          padding: 6,
          textAlign: "center",
          anchorX: 0,
          anchorY: 0
        }
      };
    });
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
      history: this.loadHistory()
    });
  },
  loadHistory() {
    let list = [];
    try { list = wx.getStorageSync(HISTORY_KEY) || []; } catch (e) {}
    if (!Array.isArray(list)) list = [];
    return list
      .filter((h) => h && h.route && Array.isArray(h.route.days) && h.route.days.length)
      .map((h, i) => {
        const days = h.route.days;
        const total = days.reduce((a, d) => a + ((d.stops || []).length), 0);
        const names = ((days[0] || {}).stops || [])
          .map((s) => s.name || (spotById(s.spot_id) || {}).name || "")
          .filter(Boolean);
        const title = names.length
          ? names.slice(0, 3).join(" → ") + (names.length > 3 ? " 等" : "")
          : "神都行程";
        const dt = new Date(h.at || Date.now());
        const meta = (days.length > 1 ? days.length + " 日 · " : "") + total + " 站 · " +
          (dt.getMonth() + 1) + "月" + dt.getDate() + "日";
        return { key: h.sig || "h" + i, title, meta, route: h.route };
      });
  },
  openHistory(e) {
    const item = this.data.history[+e.currentTarget.dataset.i];
    if (!item || !item.route) return;
    app.globalData.route = item.route;
    try { wx.setStorageSync("active_route", item.route); } catch (err) {}
    this.setData({ dayIndex: 0, touring: false, tourNo: 0 });
    this.showRoute(item.route, false);
    wx.pageScrollTo({ scrollTop: this.data.mapH ? this.data.mapH * 0.4 : 260, duration: 200 });
  },
  delHistory(e) {
    const i = +e.currentTarget.dataset.i;
    const item = this.data.history[i];
    if (!item) return;
    wx.showModal({
      title: "删除这条行程？",
      content: "删除后不可恢复，当前路线不受影响。",
      confirmText: "删除",
      success: (r) => {
        if (!r.confirm) return;
        let list = [];
        try { list = wx.getStorageSync(HISTORY_KEY) || []; } catch (err) {}
        list = (list || []).filter((h) => (h && (h.sig || "") !== item.key));
        try { wx.setStorageSync(HISTORY_KEY, list); } catch (err) {}
        this.setData({ history: this.loadHistory() });
        wx.showToast({ title: "已删除", icon: "none" });
      }
    });
  },
  // ---- 路线展示 ----
  // 后台补景完成后刷新当前路线，保留当前日期与游览状态以外的视图
  refreshRoute(route, added) {
    if (!route || !Array.isArray(route.days) || !route.days.length) return;
    this.setData({ touring: false, tourNo: 0 });
    this.showRoute(route, true);
  },
  showRoute(route, keepDay) {
    if (!route || !Array.isArray(route.days) || !route.days.length) return this.showOverview();
    app.globalData.route = route;
    try { wx.setStorageSync("active_route", route); } catch (e) {}
    const idx = keepDay ? Math.min(this.data.dayIndex, route.days.length - 1) : 0;
    this.setData({
      route,
      dayIndex: idx,
      history: [],
      shareImg: "",
      pickerOpen: false
    }, () => this.buildDay(idx));
  },
  buildDay(idx) {
    const route = this.data.route;
    if (!route) return;
    const day = route.days[idx] || {};
    const raw = day.stops || [];
    // 出发点（仅首日展示）：线从当前位置起画
    const start = idx === 0 && route.start && isFinite(route.start.latitude) && isFinite(route.start.longitude)
      ? route.start : null;
    const stops = raw.map((st, i) => {
      const s = spotById(st.spot_id) || {};
      const story = STORY_BY_SPOT[st.spot_id] || dyn.storiesOf(st.spot_id)[0] || null;
      return {
        spot_id: st.spot_id,
        name: st.name || s.name || "",
        arrive: st.arrive || "",
        leave: st.leave || "",
        tip: (s.tips && s.tips[0]) || st.note || "",
        storyCount: (agent.storyCount[st.spot_id] || 0) + dyn.storiesOf(st.spot_id).length,
        storyTitle: story ? story.title : "",
        no: i + 1,
        isFirst: i === 0,
        isLast: i === raw.length - 1
      };
    });

    // 美食节点
    const meals = (day.meals || []).map((m) => {
      const f = FOOD_BY_ID[m.food_id] || {};
      const fc = f.coords || [];
      return {
        type: "meal",
        key: "meal-" + (m.food_id || "") + "-" + (m.time || ""),
        id: m.food_id || f.id || "",
        time: m.time || "12:30",
        name: f.name || "顺路美食",
        dishes: (f.dishes || []).join("、"),
        avg: f.avg_price || 0,
        hours: f.hours || "",
        addr: f.address || "",
        note: m.note || f.tips || "",
        longitude: fc[0] || 0,
        latitude: fc[1] || 0
      };
    });

    // 站点 + 美食按时间合并，站间交通段按站点顺序插入
    const blocks = [];
    stops.forEach((st, i) => blocks.push({ t: st.arrive || "", kind: "stop", i }));
    meals.forEach((m) => blocks.push({ t: m.time || "", kind: "meal", m }));
    blocks.sort((a, b) => String(a.t).localeCompare(String(b.t)));

    const legs = day.legs || [];
    const timeline = [];
    let prevStop = -1;
    blocks.forEach((b) => {
      if (b.kind === "meal") {
        timeline.push(b.m);
        return;
      }
      const i = b.i;
      if (prevStop >= 0) {
        const llm = legs[prevStop];
        let text = "";
        if (llm && llm.min) text = (llm.mode || "") + " " + llm.min + " 分钟";
        else {
          const a = coordOf(stops[prevStop].spot_id);
          const c = coordOf(stops[i].spot_id);
          if (a && c) text = legText({ latitude: a[1], longitude: a[0] }, { latitude: c[1], longitude: c[0] });
        }
        if (text) timeline.push({ type: "leg", key: "leg-" + prevStop, text });
      }
      timeline.push(Object.assign({ type: "stop", key: stops[i].spot_id + "-" + i }, stops[i]));
      prevStop = i;
    });

    // 出发段：从当前位置到首站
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

    // 地图 marker：圆形景点图 + 序号角标
    const pts = [];
    const markers = [];
    this._markerSpotIds = {};
    if (start) {
      pts.push({ longitude: start.longitude, latitude: start.latitude });
      markers.push({
        id: 900,
        longitude: start.longitude,
        latitude: start.latitude,
        width: 1,
        height: 1,
        iconPath: image.blank(),
        label: {
          content: "起",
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
      if (!c) return;
      pts.push({ longitude: c[0], latitude: c[1] });
      this._markerSpotIds[i] = st.spot_id;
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
    this._mealMarkerIds = {};
    meals.forEach((m, i) => {
      if (!m.longitude || !m.latitude) return;
      const mid = 950 + i;
      if (m.id) this._mealMarkerIds[mid] = m.id;
      markers.push({
        id: mid,
        longitude: m.longitude,
        latitude: m.latitude,
        width: 1,
        height: 1,
        iconPath: image.blank(),
        label: {
          content: "餐",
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

    const polyline = pts.length > 1
      ? [{ points: pts, color: GOLD + "FF", width: 4, dottedLine: false, arrowLine: true }]
      : [];

    // 主路线只串景点；用餐点单独用“餐”标记，不再把折线拉去餐厅
    const pathNodes = (start ? [{ longitude: start.longitude, latitude: start.latitude }] : []).concat(
      timeline
        .filter((x) => x.type === "stop")
        .map((x) => {
          const c = coordOf(x.spot_id) || [];
          return { longitude: c[0] || 0, latitude: c[1] || 0 };
        })
    ).filter((n) => n.longitude && n.latitude);
    const pathLegs = [];
    for (let i = 0; i < pathNodes.length - 1; i++) {
      const a = pathNodes[i];
      const b = pathNodes[i + 1];
      pathLegs.push({ o: a, d: b, mode: distKm(a, b) <= 1.8 ? "walking" : "driving" });
    }

    const dayTabs = route.days.length > 1
      ? route.days.map((d, i) => ({ i, label: "第" + (i + 1) + "日", on: i === idx }))
      : [];

    // 游览顺序：景点与美食按时间穿插
    const tourNodes = timeline
      .filter((x) => x.type === "stop" || x.type === "meal")
      .map((x) => x.type === "meal"
        ? { type: "food", id: x.id, key: x.key, name: x.name }
        : { type: "spot", id: x.spot_id, key: x.key, name: x.name })
      .filter((n) => n.id);

    const fitPoints = pts.slice();
    meals.forEach((m) => {
      if (m.longitude && m.latitude) fitPoints.push({ longitude: m.longitude, latitude: m.latitude });
    });
    const bb = geo.bbox(fitPoints);
    const scale = bb && fitPoints.length >= 2
      ? geo.mercatorZoom(Math.max(800, 1.6 * bb.spanM), 360, bb.center.lat)
      : 14;

    this.setData({
      stops,
      timeline,
      tourNodes,
      markers,
      polyline,
      dayTabs,
      dayIndex: idx,
      latitude: pts[0] ? pts[0].latitude : 34.66,
      longitude: pts[0] ? pts[0].longitude : 112.47,
      scale: scale,
      shareImg: ""
    }, () => {
      this.drawShare();
      this.fitRoute(fitPoints);
    });

    // 取路网折线：成功则替换直连，失败保持虚线直连
    const token = (this._pathToken || 0) + 1;
    this._pathToken = token;
    if (pathLegs.length) {
      pathUtil.routePaths(pathLegs, (paths) => {
        if (this._pathToken !== token) return;
        const lines = [];
        paths.forEach((p, i) => {
          const ok = p && p.length > 1;
          lines.push({
            points: ok ? p : [pathLegs[i].o, pathLegs[i].d],
            color: GOLD + "FF",
            width: 4,
            dottedLine: !ok,
            arrowLine: true
          });
        });
        this.setData({ polyline: lines });
      });
    }
  },
  // 按路线外接框自动缩放，避免老城内多个景点叠在一起
  fitRoute(points) {
    if (!points || points.length < 2 || typeof wx.createMapContext !== "function") return;
    try {
      if (!this._mapCtx) this._mapCtx = wx.createMapContext("map", this);
      this._mapCtx.includePoints({
        points: points.map((p) => ({ latitude: p.latitude, longitude: p.longitude })),
        padding: [90, 60, 90, 60]
      });
    } catch (e) {}
  },
  tapMarker(e) {
    const id = (this._markerSpotIds || {})[e.detail.markerId];
    if (id) return wx.navigateTo({ url: "/pages/spot/spot?id=" + id });
    const mealId = (this._mealMarkerIds || {})[e.detail.markerId];
    if (mealId) wx.navigateTo({ url: "/pages/food/food?id=" + mealId });
  },
  tapStop(e) {
    wx.navigateTo({ url: "/pages/spot/spot?id=" + e.currentTarget.dataset.id });
  },
  tapStory(e) {
    wx.navigateTo({ url: "/pages/spot/spot?id=" + e.currentTarget.dataset.id });
  },
  tapMeal(e) {
    const key = e.currentTarget.dataset.key;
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
    wx.showModal({ title: m.name, content: lines.join("\n"), showCancel: false, confirmText: "知道了" });
  },
  switchDay(e) {
    const i = +e.currentTarget.dataset.i;
    if (i === this.data.dayIndex) return;
    this.setData({ touring: false, tourNo: 0 });
    this.buildDay(i);
  },

  // ---- 取消 / 分享 / 存卡片 ----
  cancelRoute() {
    wx.showModal({
      title: "取消此次路线？",
      content: "取消后回到神都舆图，历史行程仍会保留。",
      confirmText: "取消路线",
      success: (r) => {
        if (!r.confirm) return;
        app.globalData.route = null;
        agent.clearActive();
        this.showOverview();
      }
    });
  },
  openShare() {
    if (!this.data.shareImg) {
      wx.showToast({ title: "卡片生成中，稍后再试", icon: "none" });
      return;
    }
    this.setData({ showShare: true });
  },
  closeShare() { this.setData({ showShare: false }); },
  noop() {},
  saveShare() {
    const path = this.data.shareImg;
    if (!path) return;
    wx.saveImageToPhotosAlbum({
      filePath: path,
      success: () => wx.showToast({ title: "已保存到相册", icon: "none" }),
      fail: (e) => {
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
  onShareAppMessage() {
    const route = this.data.route;
    const msg = {
      title: route && route.days ? "武后为你拟的神都行程" : "武后巡神都 · 神都舆图",
      path: "/pages/map/map"
    };
    if (this.data.shareImg) msg.imageUrl = this.data.shareImg;
    return msg;
  },

  // ---- 游览：景点与美食按时间顺序串起来 ----
  startTour() {
    const nodes = this.data.tourNodes || [];
    if (!nodes.length) return;
    const route = this.data.route;
    const progress = agent.loadProgress(route);
    const visited = (progress && progress.visited) || [];
    let idx = 0;
    if (this.data.touring) {
      idx = Math.min(this.data.tourNo - 1, nodes.length - 1);
    } else {
      const firstUnvisited = nodes.findIndex((n) => n.type === "spot" && visited.indexOf(n.id) < 0);
      if (firstUnvisited >= 0) idx = firstUnvisited;
    }
    const node = nodes[idx];
    this.setData({ touring: true, tourNo: idx + 1 });
    if (route) {
      agent.saveProgress(route, visited, node.type === "spot" ? node.id : ((progress && progress.current) || ""));
    }
    wx.showToast({ title: "开始游览 · 第 " + (idx + 1) + " 站", icon: "none" });
    this.navigateNode(node);
  },
  nextStop() {
    const nodes = this.data.tourNodes || [];
    const next = this.data.tourNo + 1;
    if (next > nodes.length) return;
    const route = this.data.route;
    const progress = agent.loadProgress(route);
    const visited = ((progress && progress.visited) || []).slice();
    const cur = nodes[this.data.tourNo - 1];
    if (cur && cur.type === "spot" && visited.indexOf(cur.id) < 0) visited.push(cur.id);
    const target = nodes[next - 1];
    if (route) {
      agent.saveProgress(route, visited, target.type === "spot" ? target.id : ((progress && progress.current) || ""));
    }
    this.setData({ tourNo: next });
    this.navigateNode(target);
  },
  navigateNode(node) {
    if (!node) return;
    wx.navigateTo({
      url: node.type === "food"
        ? "/pages/food/food?id=" + node.id
        : "/pages/spot/spot?id=" + node.id
    });
  },

  // ---- 节点删除 ----
  deleteStop(e) {
    const id = e.currentTarget.dataset.sid;
    const route = this.data.route;
    if (!route) return;
    const day = route.days[this.data.dayIndex];
    if (!day) return;
    day.stops = (day.stops || []).filter((s) => s.spot_id !== id);
    day.legs = [];
    const total = route.days.reduce((a, d) => a + ((d.stops || []).length), 0);
    if (!total) {
      app.globalData.route = null;
      agent.clearActive();
      this.showOverview();
      return;
    }
    this.persist(route);
    let idx = this.data.dayIndex;
    if (!(day.stops || []).length) {
      const found = route.days.findIndex((d) => (d.stops || []).length);
      idx = found >= 0 ? found : 0;
    }
    this.buildDay(idx);
    wx.showToast({ title: "已删除该站", icon: "none" });
  },

  // ---- 末尾加号添加景点 ----
  openAddSpot() {
    const route = this.data.route;
    if (!route) return;
    const used = {};
    route.days.forEach((d) => (d.stops || []).forEach((s) => (used[s.spot_id] = true)));
    const list = allSpots().filter((s) => !used[s.id]).map((s) => ({
      id: s.id, name: s.name, district: s.district, category: s.category
    }));
    this.setData({ pickerOpen: true, pickerList: list });
  },
  closeAddSpot() { this.setData({ pickerOpen: false }); },
  addSpot(e) {
    const id = e.currentTarget.dataset.id;
    const s = spotById(id);
    const route = this.data.route;
    if (!s || !route) return;
    const day = route.days[this.data.dayIndex];
    if (!day) return;
    const last = (day.stops || [])[(day.stops || []).length - 1];
    const arrive = last && last.leave ? addMin(last.leave, 30) : "09:00";
    const leave = addMin(arrive, 120);
    day.stops = (day.stops || []).concat([{
      spot_id: id, name: s.name, arrive: arrive, leave: leave, note: "手动添加"
    }]);
    day.legs = [];
    this.persist(route);
    this.setData({ pickerOpen: false });
    this.buildDay(this.data.dayIndex);
    wx.showToast({ title: "已加入 " + s.name, icon: "none" });
  },
  persist(route) {
    app.globalData.route = route;
    try { wx.setStorageSync("active_route", route); } catch (e) {}
  },
  rePlan() {
    wx.switchTab({ url: "/pages/index/index" });
  },

  // ---- 分享卡片 ----
  wrapText(ctx, text, maxW) {
    const lines = [];
    let line = "";
    for (const ch of String(text || "")) {
      if (ctx.measureText(line + ch).width > maxW && line) {
        lines.push(line);
        line = ch;
      } else line += ch;
    }
    if (line) lines.push(line);
    return lines;
  },
  drawShare() {
    const route = this.data.route;
    if (!route) return;
    const stops = this.data.stops || [];
    const W = 750;
    const H = 300 + stops.length * 96 + 260;
    wx.createSelectorQuery()
      .in(this)
      .select("#shareCanvas")
      .fields({ node: true, size: true })
      .exec((res) => {
        const canvas = res && res[0] && res[0].node;
        if (!canvas) return;
        const dpr = 2;
        canvas.width = W * dpr;
        canvas.height = H * dpr;
        const ctx = canvas.getContext("2d");
        ctx.scale(dpr, dpr);

        ctx.fillStyle = "#1c1a17";
        ctx.fillRect(0, 0, W, H);
        ctx.strokeStyle = "rgba(184,134,43,0.55)";
        ctx.lineWidth = 2;
        ctx.strokeRect(24, 24, W - 48, H - 48);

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

        let y = 268;
        stops.forEach((st, i) => {
          ctx.strokeStyle = "rgba(184,134,43,0.4)";
          ctx.lineWidth = 2;
          if (i < stops.length - 1) {
            ctx.beginPath();
            ctx.moveTo(70, y + 16);
            ctx.lineTo(70, y + 96);
            ctx.stroke();
          }
          ctx.fillStyle = i === 0 ? "#a3324f" : i === stops.length - 1 ? "#b8862b" : "#f6f1e6";
          ctx.beginPath();
          ctx.arc(70, y + 8, 9, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = "#d9b96a";
          ctx.font = "22px sans-serif";
          ctx.fillText((st.arrive || "") + " — " + (st.leave || ""), 100, y + 2);
          ctx.fillStyle = "#f6f1e6";
          ctx.font = "bold 30px serif";
          ctx.fillText(st.no + ". " + st.name, 100, y + 42);
          y += 96;
        });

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

        ctx.fillStyle = "rgba(246,241,230,0.45)";
        ctx.font = "22px sans-serif";
        ctx.fillText("长按识别小程序 · 让武后为你拟旨", 56, H - 56);

        wx.canvasToTempFilePath({
          canvas,
          success: (r) => this.setData({ shareImg: r.tempFilePath }),
          fail: () => {}
        });
      });
  }
});
