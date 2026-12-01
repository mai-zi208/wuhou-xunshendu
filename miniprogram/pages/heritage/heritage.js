/**
 * heritage.js —— 风物页：25 项洛阳风物（非遗技艺 / 河洛典故 / 镇馆之宝 / 风物民俗），支持分类筛选、条目展开、朕述播放。
 * 从首页卡片带 ?id= 进入时自动展开并滚动到对应条目。
 * voice 是全局音频：onHide 要 unbind、onUnload 要 unbind+stop，否则页面关了声音还在响。
 */

const heritage = require("../../data/heritage");
const spots = require("../../data/spots").spots;
const image = require("../../utils/image");
const voice = require("../../utils/voice");

const ID_BY_NAME = {};
spots.forEach((s) => (ID_BY_NAME[s.id] = s.name));

const CATS = ["全部"].concat(heritage.meta.categories || []);

Page({
  data: {
    meta: heritage.meta,
    cats: CATS,
    catIdx: 0,
    items: [],
    total: 0,
    openId: "",
    playingId: "",
    voicePlaying: false
  },
  onLoad(q) {
    this._focusId = (q && q.id) || "";
    this.render();
  },
  render() {
    const cat = this.data.cats[this.data.catIdx];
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
    this.audio = list.map((it) => ({ id: it.id, title: it.title }));
    // 滚动定位须在 setData 渲染完成回调里做，否则目标元素还没渲染
    this.setData({ items: list, total: list.length }, () => this.focusFromEntry());
  },
  focusFromEntry() {
    const id = this._focusId;
    if (!id) return;
    this._focusId = "";
    if (!this.data.items.some((it) => it.id === id)) return;
    this.setData({ openId: id });
    setTimeout(() => {
      wx.pageScrollTo({ selector: "#it-" + id, duration: 300, offsetTop: -24 });
    }, 120);
  },
  pickCat(e) {
    this.setData({ catIdx: +e.currentTarget.dataset.i, openId: "" }, () => this.render());
  },
  onShow() {
    voice.bind((st) => this.setData({ playingId: st.id, voicePlaying: st.playing }), () => {
      wx.showToast({ title: "这段音频还没准备好", icon: "none" });
    });
  },
  onHide() { voice.unbind(); },
  onUnload() { voice.unbind(); voice.stop(); },
  playStory(e) {
    const id = e.currentTarget.dataset.id;
    const i = (this.audio || []).findIndex((x) => x.id === id);
    if (i < 0) return;
    voice.toggle(this.audio, i);
  },

  toggle(e) {
    const id = e.currentTarget.dataset.id;
    this.setData({ openId: this.data.openId === id ? "" : id });
  },
  goSpot(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    wx.navigateTo({ url: "/pages/spot/spot?id=" + id });
  }
});
