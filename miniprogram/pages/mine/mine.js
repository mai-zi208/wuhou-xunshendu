/**
 * mine.js —— 我的：统一收藏（景点 / 美食 / 沿路新景）、本机大模型与语音配置、隐私说明入口。
 * 模型/语音密钥只存本机缓存、绝不上传；模型三项（baseUrl / apiKey / model）齐全才算生效。
 * tabBar 高亮需在 onShow 里 getTabBar().setData({selected:2})；旧版美食收藏 fav_foods 并入 fav_spots 后删除。
 */

const app = getApp();
const dyn = require("../../utils/dyn");
const spots = require("../../data/spots").spots;
const foods = require("../../data/food").foods;

const FAV_KEY = "fav_spots";
const LLM_KEY = "llm_config";
const TTS_KEY = "tts_config";

const SPOT_BY_ID = {};
spots.forEach((s) => (SPOT_BY_ID[s.id] = s));
const FOOD_BY_ID = {};
foods.forEach((f) => (FOOD_BY_ID[f.id] = f));

function normalizeFav(id) {
  const s = SPOT_BY_ID[id] || dyn.byId(id);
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
    tts: { apiKey: "", voiceId: "" },
    ttsOn: false,
    maskLlm: false,
    maskTts: false,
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
    const legacyFoods = wx.getStorageSync("fav_foods") || [];
    if (legacyFoods.length) {
      legacyFoods.forEach((id) => { if (ids.indexOf(id) < 0) ids.push(id); });
      wx.setStorageSync(FAV_KEY, ids);
      wx.removeStorageSync("fav_foods");
    }
    const favs = ids.map(normalizeFav).filter(Boolean);
    const llm = wx.getStorageSync(LLM_KEY) || { baseUrl: "", apiKey: "", model: "" };
    const tts = wx.getStorageSync(TTS_KEY) || { apiKey: "", voiceId: "" };
    this.setData({
      favs,
      llm,
      llmOn: !!(llm.baseUrl && llm.apiKey && llm.model),
      tts,
      ttsOn: !!tts.apiKey,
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
  // toggleMask：切换密钥的显示/隐藏。
  // 不用 input 的 password 属性——它会强制切到微信安全键盘并禁止粘贴；
  // 隐藏时改用掩码文本展示，显示时才是普通键盘输入框，保证长密钥可粘贴。
  toggleMask(e) {
    const k = e.currentTarget.dataset.k;
    if (k === "llm") this.setData({ maskLlm: !this.data.maskLlm });
    else if (k === "tts") this.setData({ maskTts: !this.data.maskTts });
  },
  onTtsInput(e) {
    const k = e.currentTarget.dataset.k;
    this.setData({ ["tts." + k]: e.detail.value });
  },
  saveTts() {
    const c = this.data.tts;
    if (!c.apiKey) {
      wx.showToast({ title: "请先填写百炼 API Key", icon: "none" });
      return;
    }
    wx.setStorageSync(TTS_KEY, { apiKey: c.apiKey.trim(), voiceId: (c.voiceId || "").trim() });
    this.setData({ "tts.apiKey": c.apiKey.trim(), "tts.voiceId": (c.voiceId || "").trim(), ttsOn: true });
    wx.showToast({ title: "已保存，沿路新景可配音", icon: "none" });
  },
  clearTts() {
    wx.removeStorageSync(TTS_KEY);
    this.setData({ tts: { apiKey: "", voiceId: "" }, ttsOn: false });
    wx.showToast({ title: "已清除语音密钥", icon: "none" });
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
  }
});
