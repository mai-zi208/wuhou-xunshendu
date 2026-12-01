/**
 * ============================================================
 * mine.js —— 个人中心页（「我的」）
 * ============================================================
 *
 * 【这个页面是干什么的？】
 * 小程序底部导航的第三个 tab。它干三件事：
 *   1. 把收藏过的内容（景点 / 美食 / 沿路新景）统一列出来，可以点进详情或取消收藏；
 *   2. 提供「自备大模型」配置入口：懂技术的用户可以填自己的接口地址 / 密钥 / 模型名，
 *      之后「拟旨」（路线规划）就会用用户自己的服务来生成路线；
 *   3. 展示网络状态，并有隐私说明页的入口（入口在模板里，跳 pages/privacy）。
 *
 * 【关键概念】
 * - Page({...}) / data / setData / 生命周期：和其他页面一样（详见 app.js、food.js 的注释）。
 * - getTabBar()：tabBar（底部导航）页面特有的方法，拿到底部栏实例，
 *   用它把「选中」状态同步到高亮的 tab 上。
 * - setData 的动态键：this.setData({ ["llm." + k]: 值 }) —— 用字符串拼出的
 *   "llm.baseUrl" 这种「路径」可以只更新嵌套对象里的某一个字段，不用整个替换。
 *
 * 【和谁打交道？】
 * - 本地缓存：fav_spots（统一收藏 id 列表）、fav_foods（旧版美食收藏，onShow 时并入后删除）、
 *   llm_config（模型配置，只存本机，绝不上传）。
 * - 全局数据：app.globalData 的 safeTop / safeBottom（布局安全区）、netOk（网络状态）。
 * - 数据模块：data/spots.js、data/food.js（按收藏 id 反查详情）；utils/dyn.js（沿路新景也查得到）。
 */

// 我的：统一收藏（景点 / 美食 / 沿路新景）、本机大模型配置、隐私说明入口。
// 收藏统一存 fav_spots；旧版美食收藏 fav_foods 在 onShow 时并入后删除。
// 模型配置只存本机 Storage，三项（baseUrl / apiKey / model）齐全才生效。

// ============================================================
// 1. 模块导入与常量
// ============================================================
// getApp()：拿 app.js 定义的全局实例，用来读 globalData 里的安全区高度和网络状态。
const app = getApp();
// dyn：「沿路新景」数据仓库（智能体临时存进本地缓存的动态景点），它也可能被收藏，所以要查它。
const dyn = require("../../utils/dyn");
// 内置静态数据：景点列表和美食列表，用来按收藏 id 反查名称等展示信息。
const spots = require("../../data/spots").spots;
const foods = require("../../data/food").foods;

// 本地缓存键名：收藏列表（景点和美食共用）与大模型配置。
const FAV_KEY = "fav_spots";
const LLM_KEY = "llm_config";
const TTS_KEY = "tts_config"; // 语音合成配置 { apiKey, voiceId }，同样只存本机

// 给两类数据各建一张「id → 对象」查找表（和 food.js 一样的「空间换时间」做法），
// 这样 normalizeFav 按 id 找详情时不用每次都遍历整个列表。
const SPOT_BY_ID = {};
spots.forEach((s) => (SPOT_BY_ID[s.id] = s));
const FOOD_BY_ID = {};
foods.forEach((f) => (FOOD_BY_ID[f.id] = f));

// ============================================================
// 2. normalizeFav：把一个收藏 id 变成可展示的列表项数据
// ============================================================
// 收藏统一存 fav_spots：景点与美食共用一个列表，只存 id；
// 这个函数负责按 id 归一化出展示需要的字段。
// 参数：id —— 收藏条目的编号。
// 返回：{ id, kind, name, meta }（kind 区分 spot/food，meta 是副标题那一小行）；
//       哪边都查不到（比如数据后来下架了）就返回 null，由调用方过滤掉。
function normalizeFav(id) {
  // 先查内置景点表，再查「沿路新景」（dyn.byId 见 utils/dyn.js）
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

// ============================================================
// 3. 页面定义：data 与 onLoad
// ============================================================
Page({
  // data：屏幕渲染的数据源（机制见 food.js 的注释）。
  data: {
    favs: [],                              // 归一化后的收藏列表 [{ id, kind, name, meta }, ...]
    llm: { baseUrl: "", apiKey: "", model: "" }, // 模型配置三项，同时也是表单的当前输入值
    llmOn: false,                          // 配置是否已齐全生效（控制界面上的「生效」标记）
    tts: { apiKey: "", voiceId: "" },      // 语音合成：百炼 Key + 选填音色 ID
    ttsOn: false,                          // 填了 Key 即生效
    netOk: true                            // 当前有无网络（从 globalData 同步过来显示）
  },
  // onLoad：页面创建时执行一次。
  // 这里只做一件事：把 app.js 量好的顶部 / 底部安全区高度注入 CSS 变量，
  // 页面样式用 var(--safe-top) 等引用它们，避免内容被状态栏、Home 条遮挡。
  onLoad() {
    this.setData({
      "--safe-top": app.globalData.safeTop + "px",
      "--safe-bottom": app.globalData.safeBottom + "px"
    });
  },

  // ============================================================
  // 4. onShow：每次页面可见都刷新收藏与配置
  // ============================================================
  // 为什么写在 onShow 而不是 onLoad？用户可能刚在景点 / 美食页收藏或取消后返回本页，
  // onShow 会再执行一遍，保证列表始终反映缓存的最新状态。
  onShow() {
    // 同步底部导航高亮：「我的」是第 3 个 tab（下标 2）。
    // getTabBar 只有 tabBar 页面才有；先用 typeof 判断它存在再调用，防止异常情况下报错。
    const bar = typeof this.getTabBar === "function" && this.getTabBar();
    if (bar) bar.setData({ selected: 2 });
    let ids = wx.getStorageSync(FAV_KEY) || [];
    // 兼容旧版美食收藏：并入统一收藏后清掉旧键。
    // 老版本把美食收藏单独存在 fav_foods；这里把旧数据合并进来（indexOf 判重避免重复），
    // 写回统一键并删除旧键 —— 相当于做一次性「数据迁移」，之后不再有此逻辑的负担。
    const legacyFoods = wx.getStorageSync("fav_foods") || [];
    if (legacyFoods.length) {
      legacyFoods.forEach((id) => { if (ids.indexOf(id) < 0) ids.push(id); });
      wx.setStorageSync(FAV_KEY, ids);
      wx.removeStorageSync("fav_foods");
    }
    // map 把每个 id 转成展示对象；filter(Boolean) 剔除查不到的（normalizeFav 返回的 null）。
    const favs = ids.map(normalizeFav).filter(Boolean);
    const llm = wx.getStorageSync(LLM_KEY) || { baseUrl: "", apiKey: "", model: "" };
    const tts = wx.getStorageSync(TTS_KEY) || { apiKey: "", voiceId: "" };
    this.setData({
      favs,
      llm,
      // 三项都填齐才算「生效」；!! 把判断结果强制转成布尔值。
      llmOn: !!(llm.baseUrl && llm.apiKey && llm.model),
      tts,
      ttsOn: !!tts.apiKey,
      netOk: app.globalData.netOk
    });
  },
  // ============================================================
  // 5. 大模型配置：输入 / 保存 / 清除（只写本机缓存，绝不上传）
  // ============================================================
  // onLlmInput：三个输入框打字时实时触发。
  // 每个输入框在模板里写了 data-k，标明自己对应哪个字段（baseUrl / apiKey / model）；
  // ["llm." + k] 是 setData 的「路径更新」写法，只改 llm 对象里对应的那一项。
  onLlmInput(e) {
    const k = e.currentTarget.dataset.k;
    this.setData({ ["llm." + k]: e.detail.value });
  },
  // saveLlm：点击「保存配置」。先校验三项是否齐全（缺一项就提示且不保存）；
  // 保存后，路线规划智能体（utils/agent.js）会优先用用户自己的模型服务来「拟旨」。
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
  // clearLlm：点击「清除」，删掉本机配置，界面表单也重置为空，
  // 之后路线规划回到默认的云端 / 本地兜底方式。
  clearLlm() {
    wx.removeStorageSync(LLM_KEY);
    this.setData({ llm: { baseUrl: "", apiKey: "", model: "" }, llmOn: false });
    wx.showToast({ title: "已清除，回到默认规划", icon: "none" });
  },
  // ============================================================
  // 5b. 语音合成配置（百炼 CosyVoice，供沿路新景配音用，见 utils/tts.js）
  // ============================================================
  // voiceId 选填：留空由 tts.js 自动复刻现有讲解音色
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
  // ============================================================
  // 6. 收藏列表：跳详情 / 取消收藏
  // ============================================================
  // goFav：点击列表项，按 kind 跳到对应详情页 —— 美食去 food 页，其余（景点 / 沿路新景）去 spot 页。
  // 三元表达式（条件 ? A : B）根据 kind 拼出不同的 URL。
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
  // unfav：点击列表项上的「取消收藏」。
  // 两步保持同步：① 从缓存数组里 filter 掉这个 id（filter 保留「不等于 id」的项）并写回；
  // ② 屏幕数据也同步移除 —— 注意屏幕上的 favs 是归一化对象，所以按 s.id 过滤。
  unfav(e) {
    const id = e.currentTarget.dataset.id;
    const ids = (wx.getStorageSync(FAV_KEY) || []).filter((x) => x !== id);
    wx.setStorageSync(FAV_KEY, ids);
    this.setData({ favs: this.data.favs.filter((s) => s.id !== id) });
    wx.showToast({ title: "已移出我的景点", icon: "none" });
  }
});
