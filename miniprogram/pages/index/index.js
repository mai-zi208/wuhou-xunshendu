/**
 * index.js —— 首页（Tab 第 1 页）：天数/主题选择 → 调智能体规划行程后跳舆图；
 * 另有「最近观看」手风琴画廊、景点轮播与美食/风物志入口；tabBar 高亮需在 onShow 里 getTabBar().setData({selected:0})。
 * 未配置模型密钥时禁止生成路线，弹窗引导去「我的 → 智能体配置」；路线全部由 LLM 当场生成，不预设固定路线。
 * 规划链路：隐私与定位 → agent.planRoute（云函数→直连→离线兜底）→ 跳舆图 → agent.enrichRoute 后台补景。
 */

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

const CARD_W = 220;
const CARD_GAP = 24;

const heritageTop = heritage.items.slice(0, 6).map((it) => ({
  id: it.id,
  img: image.heritage(it),
  category: it.category,
  title: it.title,
  subtitle: it.subtitle
}));

const foodList = foods.map((f) => ({
  id: f.id,
  name: f.name,
  type: f.type,
  district: f.district,
  avg_price: f.avg_price,
  must_eat: !!f.must_eat,
  img: image.food(f)
}));

function totalStories() {
  let n = 0;
  [wzt, gen, extra].forEach((vol) => vol.forEach((g) => (n += (g.stories || []).length)));
  return n + dyn.countStories();
}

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
    this.setData({ netOk: app.globalData.netOk });
    this.syncSpots();
    this.syncRecent();
  },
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
  syncRecent() {
    const list = buildRecent().slice(0, 5);
    this.setData({
      recent: list,
      recentGallery: galleryItems(list, 0)
    });
  },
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
    // tab 页只能 switchTab，navigateTo 跳不了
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
    // 兜底闸门：隐私授权、定位、云函数任一环节无响应时，70 秒后强制复位，
    // 避免按钮永远停在「武后正在翻阅舆图」（时长大于 planRoute 自身的 60 秒超时）
    if (this._planGuard) clearTimeout(this._planGuard);
    this._planGuard = setTimeout(() => {
      this._planGuard = null;
      if (!this.data.planning) return;
      wx.hideLoading();
      this.setData({ planning: false });
      wx.showToast({ title: "规划超时，请再点一次", icon: "none", duration: 2500 });
    }, 70000);
    const base = {
      days: this.data.dayOpts[this.data.dayIdx],
      themes: this.data.themes
    };
    const done = (route, offline, reason, detail, activeOnly) => {
      if (this._planGuard) {
        clearTimeout(this._planGuard);
        this._planGuard = null;
      }
      wx.hideLoading();
      app.globalData.route = route;
      agent.saveRoute(route, { activeOnly: !!activeOnly });
      this.setData({ planning: false });
      const goMap = () => {
        wx.switchTab({
          url: "/pages/map/map",
          fail: () => {
            wx.reLaunch({ url: "/pages/map/map" });
          }
        });
      };
      if (offline && (reason === "llm" || reason === "config")) {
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
        // locQuiet：定位失败分支已给过针对性提示/弹窗，不再重复这条
        if (!opts.locationFallback || opts.locQuiet) return;
        wx.showToast({ title: "未获取定位，已按洛阳站起算", icon: "none", duration: 2500 });
      };
      wx.showLoading({ title: cont ? "接着原路线拟旨…" : "武后正在翻阅舆图…" });
      agent.planRoute(opts, (err, route, offline, reason, detail) => {
        if (offline || !route) {
          done(route, offline, reason, detail);
          tipFallback();
          return;
        }
        done(route, false, "", "", true);
        tipFallback();
        agent.enrichRoute(route, { days: opts.days, themes: opts.themes }, (e2, r2, added, why) => {
          const names = added || [];
          if (names.length) {
            r2.wzt_message = (r2.wzt_message || "") + " 路上朕还替你添了" + names.length + "处新景，顺路一观。";
          }
          // 引用比较：用户中途已切换路线时丢弃后台补景结果，别覆盖新路线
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
    const FALLBACK_LOC = { latitude: 34.6838, longitude: 112.4345 };
    const planAt = (loc, fallback, quiet) => {
      if (!fallback) app.globalData.location = loc;
      const active = app.globalData.route || agent.restoreActive();
      const cont = fallback ? null : agent.continueContext(active, loc);
      const opts = Object.assign({}, base, { location: loc });
      if (fallback) {
        opts.locationFallback = true;
        opts.locationLabel = "洛阳站";
        if (quiet) opts.locQuiet = true;
      }
      if (cont) {
        opts.baseRoute = cont.baseRoute;
        opts.visited = cont.visited;
        opts.currentSpot = cont.currentSpot;
        opts.continueMode = true;
      }
      run(opts, cont);
    };

    // 定位失败按原因分流：拒绝授权给「去设置」入口（微信拒绝后不再自动弹）；
    // 其余原因弹窗显示原始 errMsg，便于区分后台接口权限、隐私指引、系统定位开关。
    const locFail = (e) => {
      const m = String((e && e.errMsg) || "");
      const denied = m.indexOf("auth deny") >= 0 || m.indexOf("auth denied") >= 0 || m.indexOf("authorize") >= 0;
      if (denied) {
        wx.showModal({
          title: "定位权限未开启",
          content: "拟旨要按你当前位置定首站。可在设置里允许获取位置信息；不开启则按洛阳站起算。",
          confirmText: "去设置",
          cancelText: "按洛阳站",
          success: (r) => {
            if (!r.confirm) return planAt(FALLBACK_LOC, true, true);
            wx.openSetting({
              complete: (s) => {
                const granted = s && s.authSetting && s.authSetting["scope.userLocation"];
                granted ? askLocation() : planAt(FALLBACK_LOC, true, true);
              }
            });
          }
        });
        return;
      }
      // 系统层没定位能力：微信被禁止使用位置，或手机定位总开关关闭。
      // 这种错误不会弹系统授权框，必须引导到系统设置，否则每次都只能退回洛阳站。
      if (m.indexOf("LOCATIONSWITCHOFF") >= 0 || m.indexOf("NOCELL") >= 0) {
        wx.showModal({
          title: "手机定位未开启",
          content: "微信拿不到系统定位。请打开手机的「位置信息」总开关，并允许微信使用位置（部分安卓还需开启网络定位）。",
          confirmText: "去系统设置",
          cancelText: "按洛阳站",
          success: (r) => {
            if (!r.confirm) return planAt(FALLBACK_LOC, true, true);
            const open = wx.openAppAuthorizeSetting
              ? () => wx.openAppAuthorizeSetting({ fail: () => wx.openSetting() })
              : () => wx.openSetting();
            open();
            // 交还控制权给用户：必须复位 planning，否则回来再点会被 onPlan 的规划中守卫挡死
            this.setData({ planning: false });
            wx.showToast({ title: "开好定位后请重新点规划", icon: "none", duration: 2500 });
          }
        });
        return;
      }
      // 其余失败一律弹窗亮出原始 errMsg：真机与开发者工具的环境差异（后台接口权限、
      // 隐私指引、系统定位开关）只能靠这句话区分，之前静默兜底会让人误以为「定位没反应」。
      let hint = "";
      if ((e && e.errno === 112) || m.indexOf("privacy") >= 0 || m.indexOf("scope") >= 0) {
        hint = "隐私保护指引未声明「位置信息」：请到微信公众平台补全隐私指引。";
      } else if (m.indexOf("requiredPrivateInfos") >= 0) {
        hint = "「地理位置」接口未开通：请到公众平台「开发管理-接口设置」申请。";
      } else if (m.indexOf("system") >= 0 || m.indexOf("PERMISSION") >= 0) {
        hint = "微信本体没有系统定位权限：请在手机设置里允许微信使用位置。";
      }
      console.warn("[loc] getLocation failed", m, e);
      wx.showModal({
        title: "定位失败",
        content: (hint ? hint + "\n\n" : "") + "原始错误：" + (m || "无返回"),
        confirmText: "按洛阳站起算",
        showCancel: false,
        success: () => planAt(FALLBACK_LOC, true, true)
      });
    };

    // 真机上隐私授权没打通时 getLocation 的回调可能永不触发，加 10 秒保险
    const askLocation = () => {
      let settled = false;
      const guard = setTimeout(() => {
        if (settled) return;
        settled = true;
        wx.showToast({ title: "定位无响应，已按洛阳站起算", icon: "none", duration: 2500 });
        planAt(FALLBACK_LOC, true, true);
      }, 10000);
      const settleOk = (loc) => {
        if (settled) return;
        settled = true;
        clearTimeout(guard);
        planAt(loc, false);
      };
      const settleFail = (e) => {
        if (settled) return;
        settled = true;
        clearTimeout(guard);
        locFail(e);
      };
      wx.getLocation({ type: "gcj02", success: settleOk, fail: settleFail });
    };

    // __usePrivacyCheck__ 开启后，隐私接口必须先过握手，否则真机上被直接拦成 fail、
    // 连系统定位授权框都不会弹。本机的 privacy_agreed 只控制自建弹窗，不再阻断定位。
    // 握手只认第一次回调，并加 3 秒保险：回调不返回也照常定位，绝不让规划卡死。
    if (wx.requirePrivacyAuthorize) {
      let handshaked = false;
      const proceed = () => {
        if (handshaked) return;
        handshaked = true;
        clearTimeout(guard);
        askLocation();
      };
      const giveUp = () => {
        if (handshaked) return;
        handshaked = true;
        clearTimeout(guard);
        wx.showToast({ title: "未同意隐私说明，已按洛阳站起算", icon: "none", duration: 2500 });
        planAt(FALLBACK_LOC, true, true);
      };
      const guard = setTimeout(proceed, 3000);
      wx.requirePrivacyAuthorize({ success: proceed, fail: giveUp });
    } else {
      askLocation();
    }
  }
});
