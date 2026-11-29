// 首页：开场白、最近观看手风琴、景点轮播、美食与风物入口、天数/主题选择与「为我规划行程」。
// 规划链路：隐私与定位 → agent.planRoute（云函数 → 直连 → 离线兜底）→ 跳舆图 → agent.enrichRoute 后台补景。
// 数据来源：data/spots、三卷故事、food、heritage，以及本机沿路新景（utils/dyn.js）。
const app = getApp();
const agent = require("../../utils/agent");
const config = require("../../utils/config");
const image = require("../../utils/image");
const recent = require("../../utils/recent");
const spots = require("../../data/spots").spots;
const wzt = require("../../data/stories-wzt").spots;
const gen = require("../../data/stories-general").spots;
const extra = require("../../data/stories-extra").spots;
const foods = require("../../data/food").foods;
const heritage = require("../../data/heritage");
const dyn = require("../../utils/dyn");

// 线性轮播：卡片宽度与间距（rpx），用于把滚动距离换算成当前索引
const CARD_W = 220;
const CARD_GAP = 24;

// 风物志：首页只露前 6 条，其余进列表页看
const heritageTop = heritage.items.slice(0, 6).map((it) => ({
  id: it.id,
  img: image.heritage(it),
  category: it.category,
  title: it.title,
  subtitle: it.subtitle
}));

// 首页只展示轻量字段，避免把整份食话数据传到视图层
const foodList = foods.map((f) => ({
  id: f.id,
  name: f.name,
  type: f.type,
  district: f.district,
  avg_price: f.avg_price,
  must_eat: !!f.must_eat,
  img: image.food(f)
}));

// 三卷合计掌故数（含沿路新景）
function totalStories() {
  let n = 0;
  [wzt, gen, extra].forEach((vol) => vol.forEach((g) => (n += (g.stories || []).length)));
  return n + dyn.countStories();
}

// 最近观看：景点与美食掌故页的浏览记录
function buildRecent() {
  return recent.list().slice(0, 8).map((r) => {
    let cover = r.cover;
    if (!cover) {
      if (r.kind === "food") {
        const f = foods.find((x) => x.id === r.id);
        cover = f ? image.food(f) : image.peony();
      } else {
        const s = spots.find((x) => x.id === r.id) || dyn.byId(r.id);
        cover = s ? image.spot(s) : image.peony();
      }
    }
    return {
      key: r.kind + "-" + r.id,
      kind: r.kind,
      id: r.id,
      name: r.name || "",
      title: r.title || r.name || "掌故",
      meta: r.meta || (r.kind === "food" ? "食话" : "掌故"),
      img: cover
    };
  });
}

// 最近观看手风琴：总宽 694rpx（750 - 左右各 28rpx），展开一张、其余收成窄条
const GALLERY_TOTAL = 694;
const GALLERY_GAP = 12;
const GALLERY_COLLAPSED = 74;

function galleryItems(list, activeIdx) {
  const n = list.length;
  const actW = n ? GALLERY_TOTAL - (GALLERY_GAP + GALLERY_COLLAPSED) * (n - 1) : GALLERY_TOTAL;
  return list.map((r, i) => Object.assign({}, r, {
    active: i === activeIdx,
    w: i === activeIdx ? actW : GALLERY_COLLAPSED
  }));
}

Page({
  data: {
    spots,
    railItems: [],
    foods: foodList,
    heritageTop,
    heritageTotal: heritage.items.length,
    heroImg: "",
    recent: [],
    recentGallery: [],
    totalStories: 0,
    dayOpts: ["半日", "1日", "2日", "3日"],
    dayIdx: 1,
    themeOpts: ["武周人文", "文明探源", "美食打卡", "夜游", "亲子"],
    themeList: [],
    themes: [],
    planning: false,
    netOk: true,
    activeIdx: 0,
    activeId: spots.length ? spots[0].id : ""
  },
  onLoad() {
    const win = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    // 每张卡片占用的横向距离（px），用于滚动时定位当前居中卡片
    this._unit = ((CARD_W + CARD_GAP) * win.windowWidth) / 750;
    this.syncThemes();
    this.setData({
      heroImg: image.hero(),
      "--safe-top": app.globalData.safeTop + "px",
      "--safe-bottom": app.globalData.safeBottom + "px"
    });
    this.syncSpots();
  },
  onShow() {
    const bar = typeof this.getTabBar === "function" && this.getTabBar();
    if (bar) bar.setData({ selected: 0 });
    // 从景点/美食页返回时刷新最近观看；沿路新景也要补进「神都景点」
    this.setData({ netOk: app.globalData.netOk });
    this.syncSpots();
    this.syncRecent();
  },
  // 基础景点 + 沿路新景：首页轮播与统计都以合并后的为准
  syncSpots() {
    const list = spots.concat(dyn.spots());
    let activeIdx = this.data.activeIdx;
    const hit = list.findIndex((s) => s.id === this.data.activeId);
    if (hit >= 0) activeIdx = hit;
    else if (!list[activeIdx]) activeIdx = 0;
    this.setData({
      spots: list,
      totalStories: totalStories(),
      activeIdx: activeIdx,
      activeId: list.length ? list[activeIdx].id : "",
      railItems: list.map((s) => ({
        id: s.id,
        name: s.name,
        must_see: !!s.must_see,
        img: image.spot(s)
      }))
    });
  },
  // 最近观看：最多取 5 条排成手风琴，默认展开最新一条
  syncRecent() {
    const list = buildRecent().slice(0, 5);
    this.setData({
      recent: list,
      recentGallery: galleryItems(list, 0)
    });
  },
  /* 手风琴画廊：点收起卡展开，点展开卡进详情 */
  onGalleryTap(e) {
    const i = +e.currentTarget.dataset.i;
    const item = this.data.recentGallery[i];
    if (!item) return;
    if (item.active) {
      this.goRecent(e);
      return;
    }
    this.setData({ recentGallery: galleryItems(this.data.recentGallery, i) });
  },
  /* 线性轮播：滚动时把最靠近左侧的卡片标为当前景点 */
  onRailScroll(e) {
    const list = this.data.spots || [];
    if (!this._unit || !list.length) return;
    const now = Date.now();
    if (now - (this._railTs || 0) < 80) return;
    this._railTs = now;
    const i = Math.max(0, Math.min(list.length - 1, Math.round(e.detail.scrollLeft / this._unit)));
    if (i === this.data.activeIdx) return;
    this.setData({ activeIdx: i, activeId: list[i].id });
  },
  // WXML 不支持函数调用，选中态在 JS 里预计算
  syncThemes() {
    const themeList = this.data.themeOpts
      ? this.data.themeOpts.map((t) => ({ t, on: this.data.themes.indexOf(t) >= 0 }))
      : [];
    this.setData({ themeList });
  },
  pickDay(e) { this.setData({ dayIdx: +e.currentTarget.dataset.i }); },
  toggleTheme(e) {
    const t = e.currentTarget.dataset.t;
    const themes = this.data.themes.slice();
    const i = themes.indexOf(t);
    i >= 0 ? themes.splice(i, 1) : themes.push(t);
    this.setData({ themes });
    this.syncThemes();
  },
  goSpot(e) {
    wx.navigateTo({ url: "/pages/spot/spot?id=" + e.currentTarget.dataset.id });
  },
  imgError(e) {
    const kind = e.currentTarget.dataset.kind;
    const i = +e.currentTarget.dataset.i;
    if (kind === "recent" && this.data.recentGallery[i]) {
      this.setData({ ["recentGallery[" + i + "].img"]: image.peony() });
    } else if (kind === "spot" && this.data.railItems[i]) {
      this.setData({ ["railItems[" + i + "].img"]: image.peony() });
    }
  },
  goFood(e) {
    wx.navigateTo({ url: "/pages/food/food?id=" + e.currentTarget.dataset.id });
  },
  goHeritage(e) {
    const id = (e && e.currentTarget && e.currentTarget.dataset.id) || "";
    wx.navigateTo({ url: "/pages/heritage/heritage" + (id ? "?id=" + id : "") });
  },
  goRecent(e) {
    const id = e.currentTarget.dataset.id;
    const kind = e.currentTarget.dataset.kind;
    if (!id) return;
    wx.navigateTo({
      url: kind === "food"
        ? "/pages/food/food?id=" + id
        : "/pages/spot/spot?id=" + id
    });
  },
  onPlan() {
    if (this.data.planning) return;
    // 没有模型配置时不生成路线，先引导用户填写
    if (!config.hasLLM()) {
      wx.showModal({
        title: "还没配置模型密钥",
        content: "拟旨需要调用大模型。请先到「我的 → 智能体配置」填写接口地址、密钥与模型名称。",
        confirmText: "去填写",
        cancelText: "取消",
        success: (r) => {
          if (r.confirm) wx.switchTab({ url: "/pages/mine/mine" });
        }
      });
      return;
    }
    this.setData({ planning: true });
    const base = {
      days: this.data.dayOpts[this.data.dayIdx],
      themes: this.data.themes
    };
    const done = (route, offline, reason, detail, activeOnly) => {
      wx.hideLoading();
      app.globalData.route = route;
      // 先出图时只写当前路线；补景完成后统一写历史，避免同一趟留两条
      agent.saveRoute(route, { activeOnly: !!activeOnly });
      this.setData({ planning: false });
      const goMap = () => {
        wx.switchTab({
          url: "/pages/map/map",
          fail: () => {
            // 个别基础库下回调内 switchTab 会静默失败，退而用 reLaunch
            wx.reLaunch({ url: "/pages/map/map" });
          }
        });
      };
      if (offline && (reason === "llm" || reason === "config")) {
        // 连不上 / 没配置：先出简版，再明确提醒去检查或填写
        const isConfig = reason === "config";
        goMap();
        setTimeout(() => {
          wx.showModal({
            title: isConfig ? "还没配置模型" : "模型连接失败",
            content:
              (isConfig
                ? "这次没能调用大模型，先给你出了离线简版。请到「我的 → 智能体配置」填写接口地址、密钥与模型名称。"
                : "这次没能连上模型，先给你出了离线简版。请到「我的 → 智能体配置」检查接口地址、密钥与模型名称是否正确。") +
              (detail ? "\n\n错误信息：" + detail : ""),
            confirmText: isConfig ? "去填写" : "去检查",
            cancelText: "先看简版",
            success: (r) => {
              if (r.confirm) wx.switchTab({ url: "/pages/mine/mine" });
            }
          });
        }, 400);
        return;
      }
      if (offline) {
        const tip =
          reason === "timeout" ? "模型响应超时，已出简版"
            : reason === "format" ? "模型输出不合规，已出简版"
              : "已出离线简版";
        wx.showToast({ title: tip, icon: "none" });
      }
      goMap();
    };
    const run = (opts, cont) => {
      const tipFallback = () => {
        if (!opts.locationFallback) return;
        wx.showToast({ title: "未获取定位，已按洛阳站起算", icon: "none", duration: 2500 });
      };
      wx.showLoading({ title: cont ? "接着原路线拟旨…" : "武后正在翻阅舆图…" });
      agent.planRoute(opts, (err, route, offline, reason, detail) => {
        if (offline || !route) {
          done(route, offline, reason, detail);
          tipFallback();
          return;
        }
        // 先出图，再后台补景；补完刷新当前舆图
        done(route, false, "", "", true);
        tipFallback();
        agent.enrichRoute(route, { days: opts.days, themes: opts.themes }, (e2, r2, added, why) => {
          const names = added || [];
          if (names.length) {
            r2.wzt_message = (r2.wzt_message || "") + " 路上朕还替你添了" + names.length + "处新景，顺路一观。";
          }
          // 用户已经切到别的路线/历史时，不覆盖当前舆图
          if (app.globalData.route !== route) return;
          agent.saveRoute(r2);
          app.globalData.route = r2;
          const pages = getCurrentPages();
          const top = pages[pages.length - 1];
          if (top && top.route === "pages/map/map" && typeof top.refreshRoute === "function") {
            top.refreshRoute(r2, names);
          }
          if (names.length) {
            wx.showToast({ title: "沿路新增：" + names.join("、"), icon: "none", duration: 3000 });
          }
        });
      });
    };
    // 定位失败或未同意隐私：退回洛阳站锚点，至少保证首站有锚定
    const FALLBACK_LOC = { latitude: 34.6838, longitude: 112.4345 };
    const planAt = (loc, fallback) => {
      if (!fallback) app.globalData.location = loc;
      const active = app.globalData.route || agent.restoreActive();
      // 兜底起点不参与续游判断，避免把“洛阳站”误当成就在原路线旁
      const cont = fallback ? null : agent.continueContext(active, loc);
      const opts = Object.assign({}, base, { location: loc });
      if (fallback) {
        opts.locationFallback = true;
        opts.locationLabel = "洛阳站";
      }
      if (cont) {
        opts.baseRoute = cont.baseRoute;
        opts.visited = cont.visited;
        opts.currentSpot = cont.currentSpot;
        opts.continueMode = true;
      }
      run(opts, cont);
    };

    let agreed = false;
    try { agreed = !!wx.getStorageSync("privacy_agreed"); } catch (e) {}
    if (!agreed) {
      planAt(FALLBACK_LOC, true);
      return;
    }
    wx.getLocation({
      type: "gcj02",
      success: (loc) => planAt(loc, false),
      fail: (e) => {
        const msg = e && e.errno === 112
          ? "隐私协议未声明 getLocation，请在小程序后台更新「用户隐私保护指引」"
          : (e && e.errMsg) || e;
        console.warn("[loc] getLocation failed", msg, e);
        planAt(FALLBACK_LOC, true);
      }
    });
  }
});
