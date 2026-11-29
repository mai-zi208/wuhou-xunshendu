// 景点详情页：头图、「朕说 / 史载 / 游园」三 tab、朕述播放、收藏、上下站与「我的感想」。
// 数据来源：data/spots.js + 三卷故事（武则天卷 / 通史卷 / 掌故补卷）+ 本机沿路新景（utils/dyn.js）。
// 故事合并顺序：武则天卷 → 通史卷 → 掌故补卷 → 沿路新景；沿路新景无音频，隐藏播放按钮。
const app = getApp();
const spots = require("../../data/spots").spots;
const wzt = require("../../data/stories-wzt").spots;
const gen = require("../../data/stories-general").spots;
const extra = require("../../data/stories-extra").spots;
const image = require("../../utils/image");
const tour = require("../../utils/tour");
const media = require("../../utils/media");
const recent = require("../../utils/recent");
const voice = require("../../utils/voice");
const dyn = require("../../utils/dyn");

const FAV_KEY = "fav_spots";
const NOTES_KEY = "spot_notes";

const ID_BY_NAME = {};
spots.forEach((s) => (ID_BY_NAME[s.name] = s.id));

// 附近景点只给数据里能对上号的，对不上则置灰
function nearbyOf(spot) {
  const dynIds = {};
  dyn.spots().forEach((s) => (dynIds[s.name] = s.id));
  return (spot.nearby || []).map((name) => ({ name, id: ID_BY_NAME[name] || dynIds[name] || "" }));
}

function badge(reliability) {
  if (reliability === "高") return "high";
  if (reliability === "低") return "low";
  return "mid";
}

// 野史/传说/待考 归入"坊间传闻"样式，与正史区分
function isGossip(s) {
  return s.reliability === "低" || s.reliability === "待考" || s.source_type === "民间故事";
}

function pad2(n) { return String(n).padStart(2, "0"); }
function nowLabel() {
  const d = new Date();
  return (d.getMonth() + 1) + "月" + d.getDate() + "日 " + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
}

Page({
  data: {
    spot: null,
    image: "",
    tab: 1,
    stories: [],
    nearby: [],
    total: 0,
    wztCount: 0,
    genCount: 0,
    fav: false,
    prevNode: null,
    nextNode: null,
    note: null,
    noteOpen: false,
    noteText: "",
    noteImgs: [],
    playingId: "",
    voicePlaying: false,
    hasAudio: false
  },
  onLoad(q) {
    const spot = spots.find((s) => s.id === q.id) || dyn.byId(q.id);
    const ws = (wzt.find((s) => s.id === q.id) || {}).stories || [];
    const gs = (gen.find((s) => s.id === q.id) || {}).stories || [];
    const es = (extra.find((s) => s.id === q.id) || {}).stories || [];
    const ds = dyn.storiesOf(q.id);
    const stories = []
      .concat(ws.map((s) => Object.assign({}, s, { vol: "武则天卷" })))
      .concat(gs.map((s) => Object.assign({}, s, { vol: "通史卷" })))
      .concat(es.map((s) => Object.assign({}, s, { vol: "掌故补卷" })))
      .concat(ds.map((s) => Object.assign({}, s, { vol: "沿路新景" })))
      .map((s) =>
        Object.assign({}, s, {
          cls: badge(s.reliability),
          script: s.script || "",
          gossip: isGossip(s),
          // 沿路新景不生成音频，隐藏对应播放按钮
          noAudio: s.vol === "沿路新景"
        })
      );

    const favs = wx.getStorageSync(FAV_KEY) || [];
    // 记录最近观看（每个景点一条，重复进入会移到最前）
    if (spot) {
      const first = stories[0];
      recent.push({
        kind: "spot",
        id: spot.id,
        name: spot.name,
        title: first ? first.title : spot.name,
        meta: first ? (first.source_type + " · 可信度" + first.reliability) : "",
        cover: image.spot(spot)
      });
    }
    let prevNode = null;
    let nextNode = null;
    if (spot) {
      const nb = tour.neighbors(spot.id, "spot", "spot");
      prevNode = nb.prev;
      nextNode = nb.next;
    }
    let note = null;
    try {
      const all = wx.getStorageSync(NOTES_KEY) || {};
      note = all[spot ? spot.id : ""] || null;
    } catch (e) {}
    this.setData({
      spot,
      image: spot ? image.spot(spot) : "",
      total: stories.length,
      wztCount: ws.length,
      genCount: gs.length + es.length + ds.length,
      // 仅正式卷故事有配音，沿路新景不计入
      hasAudio: !!(ws.length || gs.length || es.length),
      stories,
      nearby: spot ? nearbyOf(spot) : [],
      fav: !!spot && favs.indexOf(spot.id) >= 0,
      prevNode: prevNode,
      nextNode: nextNode,
      note: note,
      noteText: note ? note.text || "" : "",
      noteImgs: note ? (note.images || []).slice() : [],
      "--safe-top": app.globalData.safeTop + "px",
      "--safe-bottom": app.globalData.safeBottom + "px"
    });
    this.audio = stories.map((s) => ({ id: s.id, title: s.title }));
    wx.setNavigationBarTitle({ title: spot ? spot.name : "景点" });
  },
  onShow() {
    voice.bind((st) => this.setData({ playingId: st.id, voicePlaying: st.playing }), () => {
      wx.showToast({ title: "这段音频还没准备好", icon: "none" });
    });
  },
  onHide() { voice.unbind(); },
  onUnload() { voice.unbind(); voice.stop(); },
  sw(e) { this.setData({ tab: +e.currentTarget.dataset.t }); },
  back() { wx.navigateBack({ delta: 1 }); },
  imgError() { this.setData({ image: image.peony() }); },
  goNearby(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) {
      wx.showToast({ title: "该地点暂未收录详情", icon: "none" });
      return;
    }
    wx.redirectTo({ url: "/pages/spot/spot?id=" + id });
  },
  // 上下站：顺序见 utils/tour.js（路线中景点与美食按时间穿插）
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
  toggleFav() {
    const id = this.data.spot && this.data.spot.id;
    if (!id) return;
    const favs = wx.getStorageSync(FAV_KEY) || [];
    const i = favs.indexOf(id);
    if (i >= 0) {
      favs.splice(i, 1);
      wx.showToast({ title: "已移出你的景点", icon: "none" });
    } else {
      favs.push(id);
      wx.showToast({ title: "已加入你的景点", icon: "none" });
    }
    wx.setStorageSync(FAV_KEY, favs);
    this.setData({ fav: i < 0 });
  },
  playStory(e) {
    const id = e.currentTarget.dataset.id;
    const i = (this.audio || []).findIndex((x) => x.id === id);
    if (i < 0) return;
    voice.toggle(this.audio, i);
  },
  toggleVoice() {
    if (this.data.voicePlaying) {
      voice.stop();
      return;
    }
    if (!this.audio || !this.audio.length) {
      wx.showToast({ title: "这里还没有可播的音频", icon: "none" });
      return;
    }
    voice.play(this.audio, 0);
  },
  copySrc(e) {
    const url = e.currentTarget.dataset.u;
    if (!url) return;
    wx.setClipboardData({ data: url });
  },
  noop() {},
  onShareAppMessage() {
    const s = this.data.spot;
    return {
      title: s ? "朕给你讲讲 · " + s.name : "武后巡神都",
      path: "/pages/spot/spot?id=" + (s ? s.id : "")
    };
  },

  // ---- 我的感想 ----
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
    const id = this.data.spot && this.data.spot.id;
    if (!id) return;
    const text = (this.data.noteText || "").trim();
    const imgs = this.data.noteImgs || [];
    if (!text && !imgs.length) {
      wx.showToast({ title: "写点感想或加张图", icon: "none" });
      return;
    }
    // 已保存过的路径不重复落盘
    const original = (this.data.note && this.data.note.images) || [];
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
    const id = this.data.spot && this.data.spot.id;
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
