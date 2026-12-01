/**
 * ============================================================
 * spot.js —— 景点详情页（「朕说 / 史载 / 游园」三 tab 讲解页）
 * ============================================================
 *
 * 【这个页面是干什么的？】
 * 从首页轮播、地图或搜索结果点进某个景点后来到这一页，它是一本「讲解册子」：
 *   1. 顶部景点头图 + 名称；
 *   2. 「朕说 / 史载 / 游园」三个 tab，用武则天第一人称口吻讲掌故故事；
 *   3. 「朕述」播放：点击播放按钮，用武则天语气念出故事配音；
 *   4. 「收藏」：把喜欢的景点加入/移出「你的景点」；
 *   5. 「上一站 / 下一站」：按当前路线顺序跳到相邻的景点或美食；
 *   6. 「我的感想」：写文字 + 最多 3 张图，存到本机，下次进来还能看到。
 *
 * 【关键概念】
 * - Page({...}) / data / setData / 生命周期：见 app.js 与 index.js 顶部注释。
 * - 本页生命周期比 index 多了两个：
 *     onHide —— 页面被别的页面盖住或切到后台时触发；
 *     onUnload —— 页面销毁时触发。
 *   这两个用来停掉正在播放的音频，防止「页面关了声音还在响」。
 * - onLoad(options) 的参数 options：来自跳转 url 的查询串。
 *   例如 "/pages/spot/spot?id=mingtang" 会让 options.id === "mingtang"。
 *   本页用 options.id 查出对应的景点数据。
 * - wx.redirectTo：打开新页面同时「替换掉」当前页面（不保留当前页在栈里）。
 *   与 wx.navigateTo 的区别：navigateTo 保留当前页，用户可返回；redirectTo
 *   把当前页从栈里移除。本页在「上一站/下一站/附近景点」跳转时用 redirectTo，
 *   避免用户反复跳站时页面栈无限增长、返回要按很多次。
 *
 * 【和谁打交道？】
 * - getApp().globalData：读安全区高度做布局留白（safeTop / safeBottom）。
 * - 数据来源：data/spots.js（景点档案）+ 三卷故事（武则天卷 / 通史卷 /
 *   掌故补卷）+ 本机沿路新景（utils/dyn.js）。
 * - 故事合并顺序：武则天卷 → 通史卷 → 掌故补卷 → 沿路新景；
 *   沿路新景默认无配音，可点「✦ 生成音频」用百炼 CosyVoice 现场合成。
 * - utils/tour：算当前路线里的上一站/下一站；utils/voice：全局音频播放
 *   模块（跨页面也能继续播，所以要在 onHide/onUnload 里解绑和停掉）；
 *   utils/recent：写入最近观看；utils/media：选图。
 */

// ==========================================================
// 1. 模块导入
// ==========================================================
// getApp() 取全局 App 实例，用来读 globalData 的安全区高度。
const app = getApp();
// 景点基础档案 + 三卷掌故故事 + 沿路新景（详见 index.js 顶部对同类模块的说明）
const spots = require("../../data/spots").spots;
const wzt = require("../../data/stories-wzt").spots;
const gen = require("../../data/stories-general").spots;
const extra = require("../../data/stories-extra").spots;
// image：统一解析图片地址；tour：算路线里的上一站/下一站；
// media：选图（wx.chooseImage 的封装）；recent：最近观看记录；
// voice：全局音频播放模块（跨页面也能继续播）；dyn：沿路新景。
const image = require("../../utils/image");
const tour = require("../../utils/tour");
const media = require("../../utils/media");
const recent = require("../../utils/recent");
const voice = require("../../utils/voice");
const dyn = require("../../utils/dyn");
const config = require("../../utils/config");
const tts = require("../../utils/tts"); // 沿路新景音频生成

// ==========================================================
// 2. 模块级常量与纯函数（写在 Page 外面，页面 js 加载时只执行一次）
// ==========================================================

// ---------- 2.1 本机缓存 key ----------
// FAV_KEY：「收藏的景点」列表的缓存 key（存的是 id 数组）
// NOTES_KEY：「我的感想」的缓存 key（存的是 {景点id: {text, images, at}} 对象）
const FAV_KEY = "fav_spots";
const NOTES_KEY = "spot_notes";

// ---------- 2.2 名字 → id 的查找表 ----------
// 数据里「附近景点」字段给的是名字字符串，而跳转详情页需要 id。
// 这里在加载时把「名字 → id」的映射表预先建好，后面 nearbyOf 用名字查 id。
const ID_BY_NAME = {};
spots.forEach((s) => (ID_BY_NAME[s.name] = s.id));

// ---------- 2.3 附近景点解析 ----------
// 附近景点只给数据里能对上号的，对不上则置灰（id 留空，wxml 据此显示灰色样式）。
// 干什么：把景点数据里 nearby 字段（名字数组）转成 {name, id} 列表，
//         基础景点和沿路新景都查一遍。
function nearbyOf(spot) {
  const dynIds = {};
  dyn.spots().forEach((s) => (dynIds[s.name] = s.id));
  return (spot.nearby || []).map((name) => ({ name, id: ID_BY_NAME[name] || dynIds[name] || "" }));
}

// ---------- 2.4 可信度徽章样式 ----------
// 干什么：把「可信度」字段值（高/中/低）映射成 wxml 里用的 CSS 类名。
// 什么时候被触发：onLoad 里给每个故事加 cls 字段时调用。
function badge(reliability) {
  if (reliability === "高") return "high";
  if (reliability === "低") return "low";
  return "mid";
}

// ---------- 2.5 野史/传说判定 ----------
// 野史/传说/待考 归入"坊间传闻"样式，与正史区分。
// 干什么：判断一条故事是否属于「坊间传闻」类（可信度低/待考/民间故事），
//         wxml 据此显示不同样式。
function isGossip(s) {
  return s.reliability === "低" || s.reliability === "待考" || s.source_type === "民间故事";
}

// ---------- 2.6 时间戳文本 ----------
// pad2：把数字补成两位（如 9 → "09"），用于日期时间格式化。
function pad2(n) { return String(n).padStart(2, "0"); }
// nowLabel：返回「X月X日 HH:MM」格式的当前时间字符串，给感想记录打时间戳。
function nowLabel() {
  const d = new Date();
  return (d.getMonth() + 1) + "月" + d.getDate() + "日 " + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
}

// ==========================================================
// 3. 页面主体 Page({...})
// ==========================================================
Page({
  // ----------------------------------------------------------
  // 3.1 data：页面初始状态
  // ----------------------------------------------------------
  data: {
    // 景点信息类：
    // spot —— 当前景点的完整数据对象；image —— 头图地址；
    // tab —— 当前选中的 tab 下标（1 = 朕说，2 = 史载，3 = 游园）；
    // stories —— 合并后的故事列表（每项多 vol/cls/gossip/noAudio 字段）；
    // nearby —— 附近景点列表（{name, id}）；
    // total / wztCount / genCount —— 故事总数与分卷统计。
    spot: null,
    image: "",
    tab: 1,
    stories: [],
    nearby: [],
    total: 0,
    wztCount: 0,
    genCount: 0,
    // 收藏与导航类：
    // fav —— 当前景点是否已收藏；prevNode / nextNode —— 路线中的上一站/下一站。
    fav: false,
    prevNode: null,
    nextNode: null,
    // 我的感想类：
    // note —— 已保存的感想对象（{text, images, at}）；noteOpen —— 编辑弹窗是否打开；
    // noteText / noteImgs —— 编辑中的文字和图片临时值。
    note: null,
    noteOpen: false,
    noteText: "",
    noteImgs: [],
    // 音频播放类：
    // playingId —— 当前正在播放的故事 id（空字符串表示没在播）；
    // voicePlaying —— 全局播放器是否在播；hasAudio —— 本页是否有可播音频。
    playingId: "",
    voicePlaying: false,
    hasAudio: false,
    // 沿路新景音频生成：isDyn 景点类型；canGen 是否有待生成台词；
    // genMap 生成中的故事 id；genBusy/genDone/genTotal 一键生成进度
    isDyn: false,
    canGen: false,
    genMap: {},
    genBusy: false,
    genDone: 0,
    genTotal: 0
  },
  // ----------------------------------------------------------
  // 3.2 生命周期：onLoad（页面首次创建，只跑一次）
  // ----------------------------------------------------------
  // 干什么：
  //   1. 按 url 里的 id 查出景点档案和三卷故事；
  //   2. 把三卷故事合并成统一列表，加上渲染用的 vol/cls/gossip/noAudio 字段；
  //   3. 写入「最近观看」记录；
  //   4. 算出路线里的上一站/下一站；
  //   5. 读本机缓存里的收藏状态和已保存感想；
  //   6. 一次性 setData 把所有数据推到视图层；
  //   7. 把本页的内部音频播放列表（this.audio）准备好，并设置导航栏标题。
  onLoad(q) {
    // 按 id 查景点：基础景点优先，查不到再查沿路新景。
    const spot = spots.find((s) => s.id === q.id) || dyn.byId(q.id);
    // 三卷故事分别取出：每卷都是「按景点分组」的结构，
    // 找到对应景点后取其 stories 字段（没找到就用空数组兜底）。
    const ws = (wzt.find((s) => s.id === q.id) || {}).stories || [];
    const gs = (gen.find((s) => s.id === q.id) || {}).stories || [];
    const es = (extra.find((s) => s.id === q.id) || {}).stories || [];
    // 沿路新景的故事单独取（dyn.storiesOf 是按 id 查故事）。
    const ds = dyn.storiesOf(q.id);
    // 合并四卷故事成统一列表：
    //   1. 每个 [].concat 把一卷故事追加进列表；
    //   2. 第一遍 map 给每条故事加 vol 字段（标明来自哪一卷）；
    //   3. 第二遍 map 加渲染辅助字段：
    //        cls    —— 可信度徽章的 CSS 类名（由 badge 函数算出）；
    //        script —— 配音脚本（没配就用空字符串兜底）；
    //        gossip —— 是否坊间传闻（isGossip 判定）；
    //        noAudio —— 是否无音频（沿路新景没配音，wxml 据此隐藏播放按钮）。
    const stories = []
      .concat(ws.map((s) => Object.assign({}, s, { vol: "武则天卷" })))
      .concat(gs.map((s) => Object.assign({}, s, { vol: "通史卷" })))
      .concat(es.map((s) => Object.assign({}, s, { vol: "掌故补卷" })))
      .concat(ds.map((s) => Object.assign({}, s, { vol: "沿路新景" })))
      .map((s) => {
        // 沿路新景没配音时 dyn && !hasGen 成立，wxml 显示「✦ 生成」按钮
        const isDynStory = s.vol === "沿路新景";
        const hasGen = isDynStory && tts.hasAudio(s.id);
        return Object.assign({}, s, {
          cls: badge(s.reliability),
          script: s.script || "",
          gossip: isGossip(s),
          dyn: isDynStory,
          hasGen: hasGen,
          noAudio: isDynStory && !hasGen
        });
      });

    // 读本机缓存里的收藏列表（id 数组），没存过返回空数组。
    const favs = wx.getStorageSync(FAV_KEY) || [];
    // 记录最近观看（每个景点一条，重复进入会移到最前）
    if (spot) {
      const first = stories[0];
      // recent.push 写入本机缓存，首页的「最近观看」画廊会读这份记录。
      // title/meta 取第一条故事的信息（展示在画廊卡片上），没有就回退到景点名。
      recent.push({
        kind: "spot",
        id: spot.id,
        name: spot.name,
        title: first ? first.title : spot.name,
        meta: first ? (first.source_type + " · 可信度" + first.reliability) : "",
        cover: image.spot(spot)
      });
    }
    // 算路线里的上一站/下一站：tour.neighbors 返回 {prev, next}，
    // 参数 "spot", "spot" 表示「只算景点之间的相邻关系」。
    let prevNode = null;
    let nextNode = null;
    if (spot) {
      const nb = tour.neighbors(spot.id, "spot", "spot");
      prevNode = nb.prev;
      nextNode = nb.next;
    }
    // 读本机缓存里的已保存感想：NOTES_KEY 存的是 {景点id: 感想对象} 的字典，
    // 取出当前景点的感想（没存过就 null）。
    let note = null;
    try {
      const all = wx.getStorageSync(NOTES_KEY) || {};
      note = all[spot ? spot.id : ""] || null;
    } catch (e) {}
    // 一次性把所有数据推到视图层：
    //   spot / image —— 景点档案与头图；
    //   total / wztCount / genCount —— 故事统计；
    //   hasAudio —— 是否有可播音频（内置卷必有；沿路新景生成过音频才算）；
    //   stories / nearby —— 故事列表与附近景点；
    //   fav —— 是否已收藏（favs 里能找到 id 就是已收藏）；
    //   prevNode / nextNode —— 上一站/下一站；
    //   note / noteText / noteImgs —— 已保存的感想与编辑中的临时值；
    //   --safe-top / --safe-bottom —— CSS 自定义属性，给布局留白用。
    this.setData({
      spot,
      image: spot ? image.spot(spot) : "",
      total: stories.length,
      wztCount: ws.length,
      genCount: gs.length + es.length + ds.length,
      hasAudio: stories.some((s) => !s.noAudio),
      isDyn: !!(spot && spot.dynamic),
      canGen: stories.some((s) => s.dyn && !s.hasGen),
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
    // this.audio：本页的内部音频播放列表（不进 data，不参与渲染）。
    // 过滤掉 noAudio，连播时才不会被没配音的沿路新景卡住。
    this.audio = stories.filter((s) => !s.noAudio).map((s) => ({ id: s.id, title: s.title }));
    // wx.setNavigationBarTitle：动态设置导航栏标题为景点名（没查到就用「景点」兜底）。
    wx.setNavigationBarTitle({ title: spot ? spot.name : "景点" });
  },
  // ----------------------------------------------------------
  // 3.3 生命周期：onShow / onHide / onUnload（音频相关）
  // ----------------------------------------------------------
  // onShow：每次页面显示时触发。
  // voice.bind：把本页的 UI 更新回调注册到全局 voice 模块，
  //   第一个回调：播放状态变化时调用，更新 playingId / voicePlaying；
  //   第二个回调：播放失败时调用，弹轻提示。
  // 为什么要 bind？voice 是跨页面共享的，本页显示时把「谁负责更新 UI」
  // 指向自己，隐藏/销毁时再解绑，避免污染别的页面。
  onShow() {
    voice.bind((st) => this.setData({ playingId: st.id, voicePlaying: st.playing }), () => {
      wx.showToast({ title: "这段音频还没准备好", icon: "none" });
    });
  },
  // onHide：页面被别的页面盖住或切后台时触发。
  // voice.unbind：解绑本页的 UI 回调，让 voice 模块不再调用本页的 setData。
  onHide() { voice.unbind(); },
  // onUnload：页面销毁时触发。
  // 除了 unbind 还要 stop：彻底停掉播放，防止「页面关了声音还在响」。
  onUnload() { voice.unbind(); voice.stop(); },
  // ----------------------------------------------------------
  // 3.4 Tab 切换与页面跳转
  // ----------------------------------------------------------
  // 切换 tab（朕说/史载/游园）：wxml 用 data-t 带上 tab 下标，+ 号转数字。
  sw(e) { this.setData({ tab: +e.currentTarget.dataset.t }); },
  // 返回上一页：wx.navigateBack 从页面栈里弹出当前页。
  back() { wx.navigateBack({ delta: 1 }); },
  // 头图加载失败兜底：换成牡丹兜底图。
  imgError() { this.setData({ image: image.peony() }); },
  // 点附近景点：有 id 就跳详情页（用 redirectTo 替换当前页，避免栈增长）；
  // 没 id 说明数据里没收录，弹轻提示。
  goNearby(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) {
      wx.showToast({ title: "该地点暂未收录详情", icon: "none" });
      return;
    }
    wx.redirectTo({ url: "/pages/spot/spot?id=" + id });
  },
  // 上下站：顺序见 utils/tour.js（路线中景点与美食按时间穿插）
  // 没有上一站/下一站时弹轻提示；有则跳到对应页面（景点或美食）。
  goPrev() {
    if (!this.data.prevNode) {
      wx.showToast({ title: "已是第一站", icon: "none" });
      return;
    }
    // tour.urlOf 把节点对象转成跳转 url（景点或美食的 url 不一样）。
    wx.redirectTo({ url: tour.urlOf(this.data.prevNode) });
  },
  goNext() {
    if (!this.data.nextNode) {
      wx.showToast({ title: "已是最后一站", icon: "none" });
      return;
    }
    wx.redirectTo({ url: tour.urlOf(this.data.nextNode) });
  },
  // ----------------------------------------------------------
  // 3.5 收藏功能
  // ----------------------------------------------------------
  // 切换收藏状态：从本机缓存里读出收藏列表，增删当前景点 id 后写回。
  // wx.getStorageSync / setStorageSync：同步读写本机缓存（与 app.js 里的
  // 用法一致，但本页是「读-改-写」三步，比 app.js 的只读或只写更复杂）。
  toggleFav() {
    const id = this.data.spot && this.data.spot.id;
    if (!id) return;
    const favs = wx.getStorageSync(FAV_KEY) || [];
    const i = favs.indexOf(id);
    if (i >= 0) {
      // 已收藏 → 移除（取消收藏）
      favs.splice(i, 1);
      wx.showToast({ title: "已移出你的景点", icon: "none" });
    } else {
      // 未收藏 → 追加（加入收藏）
      favs.push(id);
      wx.showToast({ title: "已加入你的景点", icon: "none" });
    }
    // 写回缓存
    wx.setStorageSync(FAV_KEY, favs);
    // setData 更新按钮状态：i < 0 表示「刚才没在列表里」→ 现在已收藏 → true。
    this.setData({ fav: i < 0 });
  },
  // ----------------------------------------------------------
  // 3.6 音频播放
  // ----------------------------------------------------------
  // 点某条故事的播放按钮：voice.toggle 切换播放/暂停。
  // 先按 id 在 this.audio 里找到下标，再传给 voice 模块。
  playStory(e) {
    const id = e.currentTarget.dataset.id;
    const i = (this.audio || []).findIndex((x) => x.id === id);
    if (i < 0) return;
    voice.toggle(this.audio, i);
  },
  // 切换全局播放/暂停：
  //   正在播 → 停掉；
  //   没在播 → 从第一条开始播放（voice.play 第二个参数是起始下标）。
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
  // ----------------------------------------------------------
  // 3.6b 沿路新景「朕述音频生成」（见 utils/tts.js）
  // ----------------------------------------------------------
  // 没填语音密钥时的统一引导（同首页拟旨前的做法）
  needTTSKey() {
    wx.showModal({
      title: "还没配置语音密钥",
      content: "生成朕述音频要调用阿里云百炼 CosyVoice，请先到「我的 → 语音合成」填写你自己的百炼 API Key（只存本机，不上传）。",
      confirmText: "去填写",
      cancelText: "取消",
      success: (r) => {
        if (r.confirm) wx.switchTab({ url: "/pages/mine/mine" });
      }
    });
  },
  // 生成成功后刷新 hasGen/noAudio 标记并重建 this.audio
  refreshStoryAudio() {
    const stories = this.data.stories.map((s) => {
      if (!s.dyn || s.hasGen) return s;
      return tts.hasAudio(s.id) ? Object.assign({}, s, { hasGen: true, noAudio: false }) : s;
    });
    this.audio = stories.filter((s) => !s.noAudio).map((s) => ({ id: s.id, title: s.title }));
    this.setData({
      stories,
      hasAudio: stories.some((s) => !s.noAudio),
      canGen: stories.some((s) => s.dyn && !s.hasGen)
    });
  },
  // 单条生成：成功后自动播这一段
  genStory(e) {
    const id = e.currentTarget.dataset.id;
    const st = (this.data.stories || []).find((x) => x.id === id);
    if (!st || !st.dyn || st.hasGen) return;
    if (this.data.genMap[id]) return; // 生成中，忽略重复点击
    if (!config.hasTTS()) return this.needTTSKey();
    // 故事 id 含连字符，不走 setData 路径语法，整对象更新
    const gm = Object.assign({}, this.data.genMap, (() => { const o = {}; o[id] = 1; return o; })());
    this.setData({ genMap: gm });
    wx.showLoading({ title: "朕研墨配音中…", mask: true });
    tts.generate(id, st.script, (err) => {
      wx.hideLoading();
      const gm2 = Object.assign({}, this.data.genMap);
      delete gm2[id];
      this.setData({ genMap: gm2 });
      if (err) {
        wx.showToast({
          title: err.message === "未配置语音密钥" ? "请先填写语音密钥" : "生成失败：" + err.message,
          icon: "none"
        });
        return;
      }
      this.refreshStoryAudio();
      const i = (this.audio || []).findIndex((x) => x.id === id);
      if (i >= 0) voice.toggle(this.audio, i);
    });
  },
  // 一键生成全部未配音的沿路新景台词（串行，按钮上显示 n/N 进度）
  genAll() {
    if (this.data.genBusy) return;
    if (!config.hasTTS()) return this.needTTSKey();
    const todo = (this.data.stories || []).filter((s) => s.dyn && !s.hasGen && s.script);
    if (!todo.length) return;
    this.setData({ genBusy: true, genDone: 0, genTotal: todo.length });
    tts.generateAll(
      todo,
      (i, err) => {
        if (err) console.warn("[tts] genAll", todo[i].id, err.message);
        this.setData({ genDone: i + 1 });
        this.refreshStoryAudio();
      },
      (fail) => {
        this.setData({ genBusy: false });
        const ok = todo.length - fail;
        wx.showToast({
          title: ok ? "已生成 " + ok + " 段" + (fail ? "，" + fail + " 段失败" : "") : "生成失败，请检查语音密钥",
          icon: "none"
        });
      }
    );
  },
  // ----------------------------------------------------------
  // 3.7 其它工具方法
  // ----------------------------------------------------------
  // 复制故事来源链接到剪贴板：wxml 用 data-u 带上 url。
  // wx.setClipboardData：把文本复制到系统剪贴板（微信会自动弹「已复制」提示）。
  copySrc(e) {
    const url = e.currentTarget.dataset.u;
    if (!url) return;
    wx.setClipboardData({ data: url });
  },
  // 空函数：wxml 里用 catchtap="noop" 阻止事件冒泡到父元素。
  // catchtap 与 bindtap 的区别：catch 会阻止事件继续向父元素传递，bind 不会。
  noop() {},
  // 分享配置：微信右上角「...」菜单点「转发」时调用本方法，
  // 返回的对象决定分享卡片的标题和路径。
  onShareAppMessage() {
    const s = this.data.spot;
    return {
      title: s ? "朕给你讲讲 · " + s.name : "武后巡神都",
      path: "/pages/spot/spot?id=" + (s ? s.id : "")
    };
  },

  // ----------------------------------------------------------
  // 3.8 我的感想：编辑 / 保存 / 删除
  // ----------------------------------------------------------
  // ---- 我的感想 ----
  // 打开感想编辑弹窗：把已保存的感想内容（或空值）填进编辑区的临时字段。
  openNoteEditor() {
    const note = this.data.note;
    this.setData({
      noteOpen: true,
      noteText: note ? note.text || "" : "",
      noteImgs: note ? (note.images || []).slice() : []
    });
  },
  // 关闭感想编辑弹窗：不保存，直接丢弃编辑中的内容。
  closeNoteEditor() { this.setData({ noteOpen: false }); },
  // 感想输入框输入事件：wxml 里 <textarea bindinput="onNoteInput"> 触发，
  // e.detail.value 是输入框的当前值。
  onNoteInput(e) { this.setData({ noteText: e.detail.value }); },
  // 选感想图片：最多 3 张，剩余几张就选几张。
  // media.pickImages 是 wx.chooseImage 的封装，回调返回临时文件路径数组。
  pickNoteImg() {
    const remain = 3 - this.data.noteImgs.length;
    if (remain <= 0) return;
    media.pickImages(remain, (paths) => {
      if (!paths.length) return;
      // 把新选的图片追加到已有列表，再 slice(0, 3) 截断防超。
      this.setData({ noteImgs: this.data.noteImgs.concat(paths).slice(0, 3) });
    });
  },
  // 删除感想里的某张图：wxml 用 data-i 带上下标，从列表里移除。
  removeNoteImg(e) {
    const i = +e.currentTarget.dataset.i;
    const list = this.data.noteImgs.slice();
    list.splice(i, 1);
    this.setData({ noteImgs: list });
  },
  // 预览感想图片：wx.previewImage 全屏预览，current 指定当前显示哪张。
  previewNoteImg(e) {
    const note = this.data.note;
    if (!note || !note.images || !note.images.length) return;
    const urls = note.images;
    wx.previewImage({ urls: urls, current: urls[+e.currentTarget.dataset.i] });
  },
  // 保存感想：难点在于新选的图是「临时文件」，小程序退出后就失效，
  // 必须用 wx.saveFile 转存为「永久文件」才能下次再读出来。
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
    // original 是上次保存时已转存的永久文件列表；
    // todo 过滤出「真正需要转存」的新图：
    //   - 不在 original 里的（新选的）；
    //   - 路径不是 wxfile://usr 开头的（那是已转存的永久文件）；
    //   - 不是 https://usr 开头的（同上，另一种历史格式）。
    const original = (this.data.note && this.data.note.images) || [];
    const todo = imgs.filter((p) => original.indexOf(p) < 0 && !/^wxfile:\/\/usr/.test(p) && !/^https?:\/\/usr/.test(p));
    // 没有新图要转存，直接落库
    if (!todo.length) return this.commitNote(id, text, imgs);

    // wx.showLoading：全屏加载蒙层，转存完由 commitNote 前的 hideLoading 关掉。
    wx.showLoading({ title: "保存图片…" });
    // 拷贝一份图片路径列表，边转存边把里面的临时路径替换成永久路径
    const paths = imgs.slice();
    let idx = 0;
    // 递归串行转存：一张成功/失败后回调里再存下一张。
    // 为什么不用 Promise.all？小程序基础库对 async/await 支持看版本，
    // 这种「回调 + 递归」的写法兼容性最好；失败一张就跳过一张，不整体中断。
    const step = () => {
      if (idx >= todo.length) {
        wx.hideLoading();
        return this.commitNote(id, text, paths);
      }
      const p = todo[idx++];
      // wx.saveFile：把临时文件转存为永久文件，success 回调里 r.savedFilePath
      // 是永久路径（下次启动还能读）；失败就跳过这张，继续下一张。
      wx.saveFile({
        tempFilePath: p,
        success: (r) => {
          const k = paths.indexOf(p);
          // 把拷贝列表里的临时路径替换成转存后的永久路径
          if (k >= 0) paths[k] = r.savedFilePath;
          step();
        },
        fail: () => step()
      });
    };
    step();
  },
  // commitNote：把感想写入本机缓存。
  // 参数：id = 景点 id；text = 感想文字；imgs = 图片路径数组（已转存为永久路径）。
  commitNote(id, text, imgs) {
    // 读出现有的感想字典，把当前景点的感想写进去（覆盖旧的）。
    const all = wx.getStorageSync(NOTES_KEY) || {};
    const note = { text: text, images: imgs, at: nowLabel() };
    all[id] = note;
    wx.setStorageSync(NOTES_KEY, all);
    // 更新 data：note 是已保存的感想对象；noteOpen 关掉弹窗；
    // noteText / noteImgs 同步到保存后的值（下次打开编辑弹窗时显示）。
    this.setData({
      note: note,
      noteOpen: false,
      noteText: note.text,
      noteImgs: note.images
    });
    wx.showToast({ title: "感想已保存", icon: "none" });
  },
  // 删除感想：弹窗确认后，从缓存里移除，并删除对应的永久图片文件。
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
        // 删除永久图片文件：只有 wxfile://usr 开头的才是已转存的永久文件，
        // 临时文件不用管（小程序退出自动清理）。
        if (old && old.images) {
          old.images.forEach((p) => {
            if (/^wxfile:\/\/usr/.test(p)) {
              // wx.removeSavedFile：删除永久文件；fail 回调留空，失败也不中断。
              try { wx.removeSavedFile({ filePath: p, fail: () => {} }); } catch (e) {}
            }
          });
        }
        // 从字典里删除当前景点的感想
        delete all[id];
        wx.setStorageSync(NOTES_KEY, all);
        // 清空本页的感想相关状态
        this.setData({ note: null, noteOpen: false, noteText: "", noteImgs: [] });
        wx.showToast({ title: "已删除感想", icon: "none" });
      }
    });
  }
});
