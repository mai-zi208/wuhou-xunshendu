/**
 * ============================================================
 * heritage.js —— 「风物」页（文化遗产条目列表）
 * ============================================================
 *
 * 【这个页面是干什么的？】
 * 展示 25 项洛阳文化条目，分四类：非遗技艺、河洛典故、镇馆之宝、风物民俗。
 * 用户可以：按分类筛选、点开某个条目看详情（手风琴式，一次只展开一个）、
 * 听「朕述」语音讲解、从条目里关联的景点标签跳到景点详情页。
 *
 * 【关键概念】
 * - Page({...}) / data / setData / 生命周期：详见 app.js 和 food.js 的注释，这里不重复。
 * - setData 的第二个回调参数：this.setData(数据, 回调函数) 会在「渲染完成后」执行回调。
 *   本页面用它保证：列表真的画到屏幕上之后，再执行「滚动定位到某条目」。
 * - this._focusId：挂在页面实例上的临时变量（不在 data 里、不参与渲染），
 *   用来把「进入时要自动展开哪一条」这个信息从 onLoad 传递到渲染完成之后。
 *
 * 【和谁打交道？】
 * - 数据模块：data/heritage.js（条目列表和 meta 信息）、data/spots.js（按 id 反查关联景点的名称）。
 * - 工具模块：utils/image（拼条目配图路径）、utils/voice（朕述播放器，和 food.js 同一套机制）。
 * - 本页不读写本地缓存、不碰 globalData —— 纯展示页。
 */

// 风物页：25 项洛阳风物（非遗技艺 / 河洛典故 / 镇馆之宝 / 风物民俗）。
// 支持分类筛选、条目展开、朕述播放；从首页卡片带 ?id= 进入时自动展开并滚动到对应条目。
// 数据来源：data/heritage.js；related 中的景点 id 用 data/spots.js 反查名称。

// ============================================================
// 1. 模块导入与常量
// ============================================================
// heritage 是整个数据模块（含 items 条目数组和 meta 说明信息）；spots 用来反查景点名称。
const heritage = require("../../data/heritage");
const spots = require("../../data/spots").spots;
const image = require("../../utils/image");
const voice = require("../../utils/voice");

// 建一张「景点 id → 景点名」查找表：条目里的 related 字段存的是景点 id，
// 展示时需要名称，提前建表查起来更快（和 food.js 的 SPOT_BY_ID 同样的「空间换时间」做法）。
const ID_BY_NAME = {};
spots.forEach((s) => (ID_BY_NAME[s.id] = s.name));

// 分类选项：首项「全部」+ 数据 meta 中的四类。
// concat 把两个数组拼成一个，对应页面顶部的分类筛选 tab。
const CATS = ["全部"].concat(heritage.meta.categories || []);

// ============================================================
// 2. 页面定义：data 与 onLoad
// ============================================================
Page({
  data: {
    meta: heritage.meta, // 页面头部信息（标题、副标题等），数据文件直接提供
    cats: CATS,          // 顶部分类筛选选项（「全部」+ 四类）
    catIdx: 0,           // 当前选中的分类下标（0 = 「全部」）
    items: [],           // 当前分类下筛选并格式化好的条目列表（由 render 生成）
    total: 0,            // 当前列表的条目数
    openId: "",          // 当前展开的条目 id；空串表示全部收起（手风琴效果）
    playingId: "",       // 朕述正在播放的条目 id（用于高亮对应行）
    voicePlaying: false  // 音频是否正在播放（决定播放 / 暂停图标）
  },
  // onLoad：页面创建时执行一次。
  // 参数 q：URL 查询参数。从首页卡片进入时会带 ?id=xxx，
  // 意思是「进来后自动展开并滚动到那一条」。
  onLoad(q) {
    // 把目标 id 存到实例属性（不进 data，因为它不需要渲染），render 完成后由 focusFromEntry 消费。
    this._focusId = (q && q.id) || "";
    this.render();
  },
  // ============================================================
  // 3. render：按当前分类筛选 + 格式化，刷新屏幕
  // ============================================================
  // 这不是生命周期函数，是本页面自己定义的方法：首次进入（onLoad）和
  // 切换分类（pickCat）都会调用它。
  render() {
    const cat = this.data.cats[this.data.catIdx]; // 当前选中的分类名
    // filter 保留匹配分类的条目（「全部」则全通过）；
    // map 把原始数据整理成渲染需要的字段：补上图片路径 img、可选字段兜底空值；
    // related 里的景点 id 转成 { id, name }，查不到名字（不在景点库里）的过滤掉不显示。
    const list = heritage.items
      .filter((it) => cat === "全部" || it.category === cat)
      .map((it) => ({
        id: it.id,
        img: image.heritage(it),
        category: it.category,
        title: it.title,
        subtitle: it.subtitle,
        era: it.era,
        level: it.level,
        summary: it.summary,
        detail: it.detail,
        quote: it.quote,
        quote_source: it.quote_source,
        tags: it.tags || [],
        script: it.script || "",
        related: (it.related || []).map((id) => ({ id, name: ID_BY_NAME[id] || "" })).filter((x) => x.name)
      }));
    // this.audio：交给朕述播放器的播放列表（只要 id + title），挂在实例上不参与渲染。
    this.audio = list.map((it) => ({ id: it.id, title: it.title }));
    // setData 的第二个回调：等渲染完成后，再执行「从首页卡片进入时定位条目」
    // （滚动定位需要目标元素已经出现在页面上，所以必须等渲染完）。
    this.setData({ items: list, total: list.length }, () => this.focusFromEntry());
  },
  // ============================================================
  // 4. focusFromEntry：从首页卡片进入时自动展开并滚动定位
  // ============================================================
  // 从首页卡片进入时，展开对应条目并滚到它。
  // _focusId 用完即清空：保证这个「自动定位」行为每次进入只做一次，
  // 之后用户切分类时不会再被打断。
  focusFromEntry() {
    const id = this._focusId;
    if (!id) return; // 普通进入（URL 没带 id），什么都不做
    this._focusId = "";
    // some 判断当前列表里有没有这一条；没有（比如它属于别的分类）就放弃定位
    if (!this.data.items.some((it) => it.id === id)) return;
    this.setData({ openId: id }); // 展开它
    // setTimeout 120ms：给手风琴展开动画 / 布局一点时间，再滚动。
    // wx.pageScrollTo：把页面平滑滚到 CSS 选择器 "#it-xxx" 对应的元素
    // （duration 300 是动画毫秒数，offsetTop: -24 让目标往上留 24px 空隙，不至于顶到屏幕边缘）。
    setTimeout(() => {
      wx.pageScrollTo({ selector: "#it-" + id, duration: 300, offsetTop: -24 });
    }, 120);
  },
  // pickCat：点击分类 tab 切换分类。
  // 更新 catIdx 并把所有条目收起（openId 置空），然后在 setData 回调里重新渲染列表；
  // dataset 拿到的是字符串，前面 + 转成数字。
  pickCat(e) {
    this.setData({ catIdx: +e.currentTarget.dataset.i, openId: "" }, () => this.render());
  },
  // ============================================================
  // 5. 生命周期与朕述播放（与 food.js 同一套机制，可对照）
  // ============================================================
  // onShow：页面可见时订阅播放状态 —— 播放器状态一变就回调第一个函数，
  // 把「正在播的 id / 是否在播」同步到屏幕；播放失败时调第二个函数弹轻提示。
  onShow() {
    voice.bind((st) => this.setData({ playingId: st.id, voicePlaying: st.playing }), () => {
      wx.showToast({ title: "这段音频还没准备好", icon: "none" });
    });
  },
  // onHide：页面隐藏，只解绑不停音（避免多个页面同时响应播放事件）。
  onHide() { voice.unbind(); },
  // onUnload：页面销毁，解绑并停止播放。
  onUnload() { voice.unbind(); voice.stop(); },
  // playStory：点击条目上的小喇叭 → 在播放列表里找到下标，交给 voice.toggle
  // 做「播 / 停 / 切歌」；找不到对应条目就忽略。
  playStory(e) {
    const id = e.currentTarget.dataset.id;
    const i = (this.audio || []).findIndex((x) => x.id === id);
    if (i < 0) return;
    voice.toggle(this.audio, i);
  },

  // ============================================================
  // 6. 条目展开 / 收起与关联景点跳转
  // ============================================================
  // toggle：点击条目标题展开 / 收起详情。
  // 如果点的正是当前已展开的那条 → 置空收起；否则展开它 —— 天然实现「一次只展开一个」的手风琴效果。
  toggle(e) {
    const id = e.currentTarget.dataset.id;
    this.setData({ openId: this.data.openId === id ? "" : id });
  },
  // goSpot：点击条目详情里的关联景点标签 → 跳景点详情页（wx.navigateTo 见 food.js 注释）。
  goSpot(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    wx.navigateTo({ url: "/pages/spot/spot?id=" + id });
  }
});
