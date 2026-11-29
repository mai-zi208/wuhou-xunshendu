// 美食详情页：单店介绍、食话列表、朕述播放、收藏、上下站跳转与「我的感想」。
// 数据来源：data/food.js（POI + 本店食话）、data/food-stories.js（同类食话卷）、data/spots.js（附近景点）。
// 食话合并规则：本店食话在前，所属类别的 12 段同类食话在后，保证单店内容足够。
const app = getApp();
const foods = require("../../data/food").foods;
const groups = require("../../data/food-stories").groups;
const spots = require("../../data/spots").spots;
const image = require("../../utils/image");
const tour = require("../../utils/tour");
const media = require("../../utils/media");
const recent = require("../../utils/recent");
const voice = require("../../utils/voice");

// 附近景点按 id 建索引，避免模板渲染时反复遍历
const SPOT_BY_ID = {};
spots.forEach((s) => (SPOT_BY_ID[s.id] = s));

const FAV_KEY = "fav_spots";
const NOTES_KEY = "food_notes";

function badge(reliability) {
  if (reliability === "高") return "high";
  if (reliability === "低") return "low";
  return "mid";
}

function isGossip(s) {
  return s.reliability === "低" || s.reliability === "待考" || s.source_type === "民间故事";
}

// 同类食话：水席 / 汤馆 / 面食 / 夜市 / 小吃
function groupOf(food) {
  if (food.story_group) return food.story_group;
  if (food.type === "水席" || food.type === "汤馆" || food.type === "面食" || food.type === "夜市") return food.type;
  return "小吃";
}

function pad2(n) { return String(n).padStart(2, "0"); }
function nowLabel() {
  const d = new Date();
  return (d.getMonth() + 1) + "月" + d.getDate() + "日 " + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
}

Page({
  data: {
    food: null,
    stories: [],
    nearby: null,
    groupName: "",
    tab: 1,
    peony: "",
    fav: false,
    prevNode: null,
    nextNode: null,
    note: null,
    noteOpen: false,
    noteText: "",
    noteImgs: [],
    playingId: "",
    voicePlaying: false
  },
  onLoad(q) {
    const food = foods.find((f) => f.id === q.id) || foods[0];
    const g = groupOf(food);
    const own = (food.stories || []).map((s) => Object.assign({}, s, { vol: "本店" }));
    const pool = (groups[g] || []).map((s) => Object.assign({}, s, { vol: g + "食话" }));
    const stories = own.concat(pool).map((s) =>
      Object.assign({}, s, {
        cls: badge(s.reliability),
        script: s.script || "",
        gossip: isGossip(s)
      })
    );
    const favs = wx.getStorageSync(FAV_KEY) || [];
    // 记录最近观看（封面用美食图）
    const first = stories[0];
    recent.push({
      kind: "food",
      id: food.id,
      name: food.name,
      title: first ? first.title : food.name,
      meta: first ? ("食话 · " + first.source_type + " · " + first.reliability) : "食话",
      cover: image.food(food)
    });
    let note = null;
    try {
      const all = wx.getStorageSync(NOTES_KEY) || {};
      note = all[food.id] || null;
    } catch (e) {}
    const nb = tour.neighbors(food.id, "food", "food");
    this.setData({
      food: food,
      stories: stories,
      groupName: g,
      nearby: SPOT_BY_ID[food.near] || null,
      peony: image.food(food),
      fav: favs.indexOf(food.id) >= 0,
      prevNode: nb.prev,
      nextNode: nb.next,
      note: note,
      noteText: note ? note.text || "" : "",
      noteImgs: note ? (note.images || []).slice() : [],
      "--safe-bottom": app.globalData.safeBottom + "px"
    });
    this.audio = stories.map((s) => ({ id: s.id, title: s.title }));
    wx.setNavigationBarTitle({ title: food.name });
  },
  onShow() {
    // 页面可见时订阅播放状态；onHide/onUnload 解绑，避免多个页面同时响应播放事件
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
  sw(e) { this.setData({ tab: +e.currentTarget.dataset.t }); },
  tapSpot(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    wx.navigateTo({ url: "/pages/spot/spot?id=" + id });
  },
  openLocation() {
    const f = this.data.food;
    if (!f || !f.coords) return;
    wx.openLocation({
      latitude: f.coords[1],
      longitude: f.coords[0],
      name: f.name,
      address: f.address,
      scale: 18
    });
  },
  copySrc(e) {
    const url = e.currentTarget.dataset.u;
    if (!url) return;
    wx.setClipboardData({ data: url });
  },
  toggleFav() {
    const id = this.data.food && this.data.food.id;
    if (!id) return;
    const favs = wx.getStorageSync(FAV_KEY) || [];
    const i = favs.indexOf(id);
    if (i >= 0) {
      favs.splice(i, 1);
      wx.showToast({ title: "已移出我的景点", icon: "none" });
    } else {
      favs.push(id);
      wx.showToast({ title: "已加入我的景点", icon: "none" });
    }
    wx.setStorageSync(FAV_KEY, favs);
    this.setData({ fav: i < 0 });
  },
  // 上下站：路线中景点与美食按时间穿插；不在路线中则按美食列表顺序
  goPrev() {
    if (!this.data.prevNode) {
      wx.showToast({ title: "已是第一站", icon: "none" });
      return;
    }
    wx.redirectTo({ url: tour.urlOf(this.data.prevNode) });
  },
  goNext() {
    if (!this.data.nextNode) {
      wx.showToast({ title: "已是最后一站", icon: "none" });
      return;
    }
    wx.redirectTo({ url: tour.urlOf(this.data.nextNode) });
  },
  noop() {},
  onShareAppMessage() {
    const f = this.data.food;
    return {
      title: f ? "来神都吃一口 · " + f.name : "武后巡神都 · 神都味道",
      path: "/pages/food/food?id=" + (f ? f.id : "")
    };
  },

  // ---- 我的感想（与景点页同一套交互） ----
  openNoteEditor() {
    const note = this.data.note;
    this.setData({
      noteOpen: true,
      noteText: note ? note.text || "" : "",
      noteImgs: note ? (note.images || []).slice() : []
    });
  },
  closeNoteEditor() { this.setData({ noteOpen: false }); },
  onNoteInput(e) { this.setData({ noteText: e.detail.value }); },
  pickNoteImg() {
    const remain = 3 - this.data.noteImgs.length;
    if (remain <= 0) return;
    media.pickImages(remain, (paths) => {
      if (!paths.length) return;
      this.setData({ noteImgs: this.data.noteImgs.concat(paths).slice(0, 3) });
    });
  },
  removeNoteImg(e) {
    const i = +e.currentTarget.dataset.i;
    const list = this.data.noteImgs.slice();
    list.splice(i, 1);
    this.setData({ noteImgs: list });
  },
  previewNoteImg(e) {
    const note = this.data.note;
    if (!note || !note.images || !note.images.length) return;
    const urls = note.images;
    wx.previewImage({ urls: urls, current: urls[+e.currentTarget.dataset.i] });
  },
  saveNote() {
    const id = this.data.food && this.data.food.id;
    if (!id) return;
    const text = (this.data.noteText || "").trim();
    const imgs = this.data.noteImgs || [];
    if (!text && !imgs.length) {
      wx.showToast({ title: "写点感想或加张图", icon: "none" });
      return;
    }
    const original = (this.data.note && this.data.note.images) || [];
    // 只把新选且未落盘的临时路径转成持久路径，已保存过的图片不重复处理
    const todo = imgs.filter((p) => original.indexOf(p) < 0 && !/^wxfile:\/\/usr/.test(p) && !/^https?:\/\/usr/.test(p));
    if (!todo.length) return this.commitNote(id, text, imgs);

    wx.showLoading({ title: "保存图片…" });
    const paths = imgs.slice();
    let idx = 0;
    const step = () => {
      if (idx >= todo.length) {
        wx.hideLoading();
        return this.commitNote(id, text, paths);
      }
      const p = todo[idx++];
      wx.saveFile({
        tempFilePath: p,
        success: (r) => {
          const k = paths.indexOf(p);
          if (k >= 0) paths[k] = r.savedFilePath;
          step();
        },
        fail: () => step()
      });
    };
    step();
  },
  commitNote(id, text, imgs) {
    const all = wx.getStorageSync(NOTES_KEY) || {};
    const note = { text: text, images: imgs, at: nowLabel() };
    all[id] = note;
    wx.setStorageSync(NOTES_KEY, all);
    this.setData({
      note: note,
      noteOpen: false,
      noteText: note.text,
      noteImgs: note.images
    });
    wx.showToast({ title: "感想已保存", icon: "none" });
  },
  deleteNote() {
    const id = this.data.food && this.data.food.id;
    if (!id) return;
    wx.showModal({
      title: "删除这段感想？",
      content: "删除后文字与图片都会移除。",
      confirmText: "删除",
      success: (r) => {
        if (!r.confirm) return;
        const all = wx.getStorageSync(NOTES_KEY) || {};
        const old = all[id];
        if (old && old.images) {
          old.images.forEach((p) => {
            if (/^wxfile:\/\/usr/.test(p)) {
              try { wx.removeSavedFile({ filePath: p, fail: () => {} }); } catch (e) {}
            }
          });
        }
        delete all[id];
        wx.setStorageSync(NOTES_KEY, all);
        this.setData({ note: null, noteOpen: false, noteText: "", noteImgs: [] });
        wx.showToast({ title: "已删除感想", icon: "none" });
      }
    });
  }
});
