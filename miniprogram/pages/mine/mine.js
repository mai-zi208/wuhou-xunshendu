const app = getApp();
const spots = require("../../data/spots").spots;
const foods = require("../../data/food").foods;

// 掌故总数：三卷合并，随数据增补自动变化
const storyCount = [
  require("../../data/stories-wzt"),
  require("../../data/stories-general"),
  require("../../data/stories-extra")
].reduce(
  (n, vol) => n + (vol.spots || []).reduce((m, g) => m + (g.stories || []).length, 0),
  0
);

const FAV_KEY = "fav_spots";
const LLM_KEY = "llm_config";

const SPOT_BY_ID = {};
spots.forEach((s) => (SPOT_BY_ID[s.id] = s));
const FOOD_BY_ID = {};
foods.forEach((f) => (FOOD_BY_ID[f.id] = f));

// 收藏统一存 fav_spots：景点与美食共用，按 id 归一化展示
function normalizeFav(id) {
  const s = SPOT_BY_ID[id];
  if (s) {
    return { id: id, kind: "spot", name: s.name, meta: s.district + " · " + s.visit.suggested_duration };
  }
  const f = FOOD_BY_ID[id];
  if (f) {
    return { id: id, kind: "food", name: f.name, meta: f.district + " · 人均 ¥" + f.avg_price };
  }
  return null;
}

Page({
  data: {
    favs: [],
    llm: { baseUrl: "", apiKey: "", model: "" },
    llmOn: false,
    netOk: true
  },
  onLoad() {
    this.setData({
      "--safe-top": app.globalData.safeTop + "px",
      "--safe-bottom": app.globalData.safeBottom + "px"
    });
  },
  onShow() {
    const bar = typeof this.getTabBar === "function" && this.getTabBar();
    if (bar) bar.setData({ selected: 2 });
    let ids = wx.getStorageSync(FAV_KEY) || [];
    // 兼容旧版美食收藏：并入统一收藏后清掉旧键
    const legacyFoods = wx.getStorageSync("fav_foods") || [];
    if (legacyFoods.length) {
      legacyFoods.forEach((id) => { if (ids.indexOf(id) < 0) ids.push(id); });
      wx.setStorageSync(FAV_KEY, ids);
      wx.removeStorageSync("fav_foods");
    }
    const favs = ids.map(normalizeFav).filter(Boolean);
    const llm = wx.getStorageSync(LLM_KEY) || { baseUrl: "", apiKey: "", model: "" };
    this.setData({
      favs,
      llm,
      llmOn: !!(llm.baseUrl && llm.apiKey && llm.model),
      netOk: app.globalData.netOk
    });
  },
  onLlmInput(e) {
    const k = e.currentTarget.dataset.k;
    this.setData({ ["llm." + k]: e.detail.value });
  },
  saveLlm() {
    const c = this.data.llm;
    if (!c.baseUrl || !c.apiKey || !c.model) {
      wx.showToast({ title: "三项都填齐才生效", icon: "none" });
      return;
    }
    wx.setStorageSync(LLM_KEY, c);
    this.setData({ llmOn: true });
    wx.showToast({ title: "已保存，拟旨将用你的服务", icon: "none" });
  },
  clearLlm() {
    wx.removeStorageSync(LLM_KEY);
    this.setData({ llm: { baseUrl: "", apiKey: "", model: "" }, llmOn: false });
    wx.showToast({ title: "已清除，回到默认规划", icon: "none" });
  },
  goFav(e) {
    const id = e.currentTarget.dataset.id;
    const kind = e.currentTarget.dataset.kind;
    if (!id) return;
    wx.navigateTo({
      url: kind === "food"
        ? "/pages/food/food?id=" + id
        : "/pages/spot/spot?id=" + id
    });
  },
  unfav(e) {
    const id = e.currentTarget.dataset.id;
    const ids = (wx.getStorageSync(FAV_KEY) || []).filter((x) => x !== id);
    wx.setStorageSync(FAV_KEY, ids);
    this.setData({ favs: this.data.favs.filter((s) => s.id !== id) });
    wx.showToast({ title: "已移出我的景点", icon: "none" });
  },
  about() {
    wx.showModal({
      title: "武后巡神都",
      content: "以武则天第一人称讲洛阳 " + spots.length + " 处景点、" + storyCount + " 段掌故与 " + foods.length + " 处美食食话；行程由智能体按你的位置当场规划。故事均标注出处与可信度，野史仅供一乐。",
      showCancel: false, confirmText: "知道了"
    });
  },
  openPrivacy() {
    if (wx.openPrivacyContract) {
      wx.openPrivacyContract({
        fail: () => wx.navigateTo({ url: "/pages/privacy/privacy" })
      });
    } else {
      wx.navigateTo({ url: "/pages/privacy/privacy" });
    }
  },
  openSources() {
    wx.showModal({
      title: "内容出处与可信度",
      content: "每条掌故均标注出处与可信度：高＝正史直证；中高/中＝史料互证或概括；低＝民间传说、小说演绎，界面以「坊间传闻」虚线框显式区分，仅供一乐。各景点「游园」页附资料来源链接，可复制查看原文。",
      showCancel: false, confirmText: "知道了"
    });
  }
});
