/**
 * ============================================================
 * food.js —— 美食详情页（单店介绍 + 食话 + 我的感想）
 * ============================================================
 *
 * 【这个页面是干什么的？】
 * 用户在首页或地图上点击某道洛阳美食（水席、汤馆、面食、夜市、小吃等）后进入此页。
 * 在这里可以：查看餐厅介绍与图片、浏览关于这家餐厅的「食话」（掌故）、
 * 听「朕述」语音讲解、收藏这家餐厅、按行程上下站跳转、写「我的感想」（文字 + 最多 3 张图）。
 * 大白话：景点详情页的「吃货版」。
 *
 * 【关键概念】
 * - Page({...})：页面构造器。你把 data 和方法写在里面，微信会在合适的时机调用它们。
 *   本文件和同目录的 food.wxml（模板渲染）、food.wxss（样式）配合工作。
 * - data / setData：data 是「页面渲染的数据源」；要改屏幕必须先 this.setData({...})，
 *   微信会按新数据自动重渲染模板。（注意：this.audio 没放进 data —— 它只被 JS 逻辑使用，
 *   不需要渲染到屏幕，所以不走 setData。）
 * - 页面生命周期：onLoad（带参数进来时执行一次）→ onShow（页面可见）→
 *   onHide（切到后台 / 跳到别的页面）→ onUnload（离开页面被销毁）。
 * - 本文件和景点详情页 pages/spot/spot.js 结构几乎一样（收藏、上下站、我的感想都是同一套机制），
 *   可以对照着读。
 *
 * 【和谁打交道？】
 * - 数据模块：data/food.js（餐厅列表和 POI 信息）、data/food-stories.js（按类别分的食话卷）、
 *   data/spots.js（附近景点）。
 * - 工具模块：utils/image（拼图片路径）、utils/tour（算上下站）、utils/media（选图）、
 *   utils/recent（记最近看过）、utils/voice（朕述播放器）。
 * - 本地缓存：fav_spots（收藏列表，和景点页共用）、food_notes（每家餐厅的感想）。
 * - 全局数据：app.globalData.safeBottom（底部安全区高度，注入到 CSS 变量用于布局）。
 */

// 美食详情页：单店介绍、食话列表、朕述播放、收藏、上下站跳转与「我的感想」。
// 数据来源：data/food.js（POI + 本店食话）、data/food-stories.js（同类食话卷）、data/spots.js（附近景点）。
// 食话合并规则：本店食话在前，所属类别的 12 段同类食话在后，保证单店内容足够。

// ============================================================
// 1. 模块导入与常量
// ============================================================
// getApp()：拿到 app.js 里定义的 App 实例，后面用它读 globalData（比如底部安全区高度）。
const app = getApp();
// 三个数据文件：foods 是完整美食列表（含每家餐厅自己的食话和 POI 信息）；
// groups 是按类别分的「食话卷」；spots 是景点列表（用于查附近景点）。
const foods = require("../../data/food").foods;
const groups = require("../../data/food-stories").groups;
const spots = require("../../data/spots").spots;
// 工具模块：拼图片路径、算上下站顺序、选图、记最近看过、控制音频播放。
const image = require("../../utils/image");
const tour = require("../../utils/tour");
const media = require("../../utils/media");
const recent = require("../../utils/recent");
const voice = require("../../utils/voice");

// 附近景点按 id 建索引（一张「id → 景点对象」的查找表），避免模板渲染时按 id 查景点需要反复遍历
// （线性查找）。在模块加载时一次性建好，是常见的「用空间换时间」做法（mine.js 里也有同样的写法）。
const SPOT_BY_ID = {};
spots.forEach((s) => (SPOT_BY_ID[s.id] = s));

// 本地缓存的键名：FAV_KEY 存收藏的 id 数组（和景点页共用，所以叫 fav_spots）；
// NOTES_KEY 存每家餐厅的「我的感想」。
const FAV_KEY = "fav_spots";
const NOTES_KEY = "food_notes";

// badge：把掌故的「可信度」字段转成 CSS 类名，模板据此给不同可信度上色：
// 高可信度 → "high"，低 → "low"，其他（中等、待考等）→ "mid"。
function badge(reliability) {
  if (reliability === "高") return "high";
  if (reliability === "低") return "low";
  return "mid";
}

// isGossip：判断一条食话是不是「坊间传闻」—— 可信度为「低」「待考」，或来源类型是「民间故事」。
// 模板据此给它标上不同的样式，和正史区分开（和景点页同一套逻辑，用来提醒用户「这当个乐子，别当真」）。
function isGossip(s) {
  return s.reliability === "低" || s.reliability === "待考" || s.source_type === "民间故事";
}

// groupOf：判断一家餐厅属于哪个「食话卷」。
// 优先级：优先用数据里显式标注的 story_group 字段；没标注时，如果是四大类之一就直接用 type，
// 否则一律归到「小吃」。
// 同类食话：水席 / 汤馆 / 面食 / 夜市 / 小吃
function groupOf(food) {
  if (food.story_group) return food.story_group;
  if (food.type === "水席" || food.type === "汤馆" || food.type === "面食" || food.type === "夜市") return food.type;
  return "小吃";
}

// pad2：把数字补齐成两位字符串（如 9 → "09"），用于时间显示。
// nowLabel：生成形如「11 月 30 日 14:05」的当前时间标签，用作感想保存时的时间戳。
function pad2(n) { return String(n).padStart(2, "0"); }
function nowLabel() {
  const d = new Date();
  return (d.getMonth() + 1) + "月" + d.getDate() + "日 " + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
}

// ============================================================
// 2. 页面定义：data（屏幕渲染的「数据源」）
// ============================================================
Page({
  // 下面这些字段和 food.wxml 里用到的变量一一对应；初始值都是「空壳」，
  // 真正的内容由下面 onLoad 里的 this.setData 填进去。
  data: {
    food: null,          // 当前正在看的美食对象；null 表示还没加载
    stories: [],         // 合并后的食话列表（本店食话在前 + 同类食话在后）
    nearby: null,        // 和这家餐厅关联的附近景点（按数据里的 near 字段查出来的对象）
    groupName: "",       // 这家餐厅所属的食话卷名（水席 / 汤馆 / 面食 / 夜市 / 小吃）
    tab: 1,              // 当前选中的顶部 tab 编号（页面有「介绍 / 食话」等 tab 切换）
    peony: "",           // 头图路径（填的是美食图；字段名沿用了景点页的牡丹兜底图名）
    fav: false,          // 这家餐厅是否已被收藏
    prevNode: null,      // 上一站节点 { type, id }；null 表示已经是第一站
    nextNode: null,      // 下一站节点；null 表示已经是最后一站
    note: null,          // 之前保存的「我的感想」{ text, images, at }；null 表示还没写过
    noteOpen: false,     // 感想编辑弹窗是否打开
    noteText: "",        // 弹窗里正在编辑的文字内容（草稿，未保存）
    noteImgs: [],        // 弹窗里正在编辑的图片列表（最多 3 张）
    playingId: "",       // 当前正在被朕述播放的那条食话 id（用于高亮对应那一行）
    voicePlaying: false  // 音频是否正在播放（决定显示播放还是暂停图标）
  },

  // ============================================================
  // 3. onLoad：页面创建时执行一次，把屏幕需要的所有数据组装好
  // ============================================================
  // 触发时机：当用户通过形如 /pages/food/food?id=FD-001 的 URL 跳进来时，
  // 微信会自动调用 onLoad 一次。
  // 参数 q：URL 里的查询参数（对象），这里用 q.id 去查对应的餐厅。
  onLoad(q) {
    // 按 id 找餐厅；找不到（比如链接里的 id 写错了）就兜底显示第一家，保证页面不会空白。
    const food = foods.find((f) => f.id === q.id) || foods[0];
    // g：这家餐厅属于哪个食话卷（水席 / 汤馆 / 面食 / 夜市 / 小吃）。
    const g = groupOf(food);
    // 本店食话：Object.assign({}, s, { vol: "本店" }) 是「浅拷贝」——
    // 复制一份新对象并加上 vol（来源卷）字段，不污染原始数据。
    const own = (food.stories || []).map((s) => Object.assign({}, s, { vol: "本店" }));
    // 同类食话：从类别对应的卷里取出 12 段通史掌故，标为「水席食话」等。
    const pool = (groups[g] || []).map((s) => Object.assign({}, s, { vol: g + "食话" }));
    // 合并规则：本店食话在前、同类食话在后（保证单店内容足够丰富），
    // 顺便一次性加上三个渲染辅助字段：
    //   cls     —— 可信度样式类（high / mid / low，模板据此上色）
    //   script  —— 讲解脚本文字（空串兜底，防止 undefined）
    //   gossip  —— 是否「坊间传闻」（区分正史样式）
    const stories = own.concat(pool).map((s) =>
      Object.assign({}, s, {
        cls: badge(s.reliability),
        script: s.script || "",
        gossip: isGossip(s)
      })
    );
    // 从本地缓存读收藏列表：从没存过时 getStorageSync 返回空字符串，
    // || [] 兜底成空数组，保证下面 indexOf 不会报错。
    const favs = wx.getStorageSync(FAV_KEY) || [];
    // 记录最近观看（封面用美食图）：
    // 把这家餐厅的摘要写到本地缓存，首页「最近看过」的横滑列表会读它来展示（见 utils/recent.js）。
    const first = stories[0];
    recent.push({
      kind: "food",
      id: food.id,
      name: food.name,
      title: first ? first.title : food.name,
      meta: first ? ("食话 · " + first.source_type + " · " + first.reliability) : "食话",
      cover: image.food(food)
    });
    // 读回这家餐厅之前保存的感想：缓存结构是一张 { 餐厅 id: 感想对象 } 的大表，
    // 包 try/catch 是为了防止缓存数据损坏时抛异常导致页面崩掉。
    let note = null;
    try {
      const all = wx.getStorageSync(NOTES_KEY) || {};
      note = all[food.id] || null;
    } catch (e) {}
    // 向「游览顺序引擎」（utils/tour.js）要上一站 / 下一站：有规划路线就按路线顺序；
    // 没有就退回美食列表顺序。返回 { prev, next }，null 表示已经是第一 / 最后一站。
    const nb = tour.neighbors(food.id, "food", "food");
    // 把准备好的数据一次性推给屏幕（微信会按新数据重渲染模板）。
    // 其中 "--safe-bottom" 是 CSS 变量：页面底部需要避开全面屏的 Home 指示条，
    // 高度在 app.js 启动时量好存在 globalData.safeBottom 里。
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
    // this.audio：交给语音播放器的「播放列表」（每条只要 id + title）。
    // 挂在页面实例上而不是放进 data —— 它只被 JS 逻辑使用，不需要渲染到屏幕。
    this.audio = stories.map((s) => ({ id: s.id, title: s.title }));
    // wx.setNavigationBarTitle：运行时把顶部导航栏的文字改成餐厅名。
    wx.setNavigationBarTitle({ title: food.name });
  },

  // ============================================================
  // 4. 生命周期：音频播放状态的订阅 / 解绑
  // ============================================================
  // onShow：每次页面变得可见时触发（首次进入、从别的页面返回、从后台切回前台）。
  onShow() {
    // 页面可见时订阅播放状态；onHide/onUnload 解绑，避免多个页面同时响应播放事件。
    // voice.bind(onChange, onError)：朕述播放器状态变化时调用第一个回调，
    // 我们用它把「当前播放 id / 是否在播」setData 到屏幕；
    // 播放失败时调用第二个回调，这里只是弹一个轻提示。
    voice.bind((st) => this.setData({ playingId: st.id, voicePlaying: st.playing }), () => {
      wx.showToast({ title: "这段音频还没准备好", icon: "none" });
    });
  },
  // onHide：页面切到后台 / 跳到别的页面 —— 只解绑，不停止音频（播放器是全局单例，
  // 其他页面可能还要继续控制播放）。
  onHide() { voice.unbind(); },
  // onUnload：离开并销毁这个页面 —— 解绑并停止播放，避免声音残留在离开后继续响。
  onUnload() { voice.unbind(); voice.stop(); },

  // ============================================================
  // 5. 交互方法：绑定到模板里的 tap 事件
  // ============================================================
  // playStory：用户点击某条食话上的小喇叭按钮时触发。
  // e 是事件对象；e.currentTarget.dataset.id 拿到被点击元素上写的 data-id 属性。
  // voice.toggle：点同一段 → 播放 / 暂停切换；点别的一段 → 切到那段从头播。
  playStory(e) {
    const id = e.currentTarget.dataset.id;
    const i = (this.audio || []).findIndex((x) => x.id === id);
    // 在播放列表里没找到，忽略这次点击
    if (i < 0) return;
    voice.toggle(this.audio, i);
  },
  // sw：切换顶部 tab（sw 是 switch 的缩写）。dataset 拿到的是字符串，
  // 前面加个 + 把它转成数字再存进 tab。
  sw(e) { this.setData({ tab: +e.currentTarget.dataset.t }); },
  // tapSpot：点击「附近景点」卡片，跳到景点详情页。
  // wx.navigateTo：打开一个新页面并压入页面栈（用户可以左滑返回本页）。
  // 如果附近景点对不上详情页，id 为空，直接返回。
  tapSpot(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    wx.navigateTo({ url: "/pages/spot/spot?id=" + id });
  },
  // openLocation：点击「去这里」，打开微信内置地图展示餐厅位置。
  // wx.openLocation 是微信提供的封装：传入经纬度 / 名称 / 地址，它直接打开原生地图页面
  // （scale: 18 是缩放级别，大致是街道级细节）。
  // 注意：数据里 coords 存的是 [经度, 纬度]，但 API 要求分开传，所以这里 coords[1] 是纬度、coords[0] 是经度。
  openLocation() {
    const f = this.data.food;
    // 没有坐标的餐厅（少见）没法导航，直接返回
    if (!f || !f.coords) return;
    wx.openLocation({
      latitude: f.coords[1],
      longitude: f.coords[0],
      name: f.name,
      address: f.address,
      scale: 18
    });
  },
  // copySrc：点击食话的「史料出处」链接，复制到剪贴板，方便用户自己查证。
  // wx.setClipboardData：把内容写到系统剪贴板（微信会自动弹「已复制」提示）。
  copySrc(e) {
    const url = e.currentTarget.dataset.u;
    if (!url) return;
    wx.setClipboardData({ data: url });
  },
  // toggleFav：点击「收藏 / 取消收藏」。收藏以 id 数组的形式存在本地缓存里，
  // 和景点页共用（都用 fav_spots 这个键），所以「我的」页面能统一列出来。
  // 逻辑：已经在列表里 → 移除（splice(i,1) 在位置 i 删 1 个元素）；不在 → 加入（push）。
  // 最后 setData({ fav: i < 0 })：i < 0 表示「之前没在列表里」，所以加完之后应该显示为已收藏。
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
  // ============================================================
  // 6. 上下站跳转与分享
  // ============================================================
  // 上下站：路线中景点与美食按时间穿插；不在路线中则按美食列表顺序
  // goPrev / goNext：跳到上一站 / 下一站。
  // 为什么用 wx.redirectTo 而不是 navigateTo？因为是要用新页面「替换」当前页，
  // 避免反复点上下站把页面栈堆得老长，也避免返回键回到上一家餐厅。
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
  // noop：故意留空的函数。模板里「我的感想」弹窗的遮罩层会绑它，
  // 作用只是「接住」点击事件，防止事件穿透到底层页面（点遮罩不会触发别的动作）。
  noop() {},
  // onShareAppMessage：用户点右上角「...」→「发送给朋友」时触发。
  // 返回的 title 和 path 就是对方看到的卡片文案；点击它进入本页并带上餐厅 id。
  onShareAppMessage() {
    const f = this.data.food;
    return {
      title: f ? "来神都吃一口 · " + f.name : "武后巡神都 · 神都味道",
      path: "/pages/food/food?id=" + (f ? f.id : "")
    };
  },

  // ============================================================
  // 7. 我的感想（与景点页同一套交互，可以对照着读）
  // ============================================================
  // openNoteEditor：点击「写感想」，打开编辑弹窗。
  // 如果已经有保存过的内容，先把它复制进编辑字段（slice() 复制一份数组，避免直接改 this.data.note 里的原数组）。
  openNoteEditor() {
    const note = this.data.note;
    this.setData({
      noteOpen: true,
      noteText: note ? note.text || "" : "",
      noteImgs: note ? (note.images || []).slice() : []
    });
  },
  // closeNoteEditor：点「取消」关闭弹窗（只改 noteOpen，不动草稿）。
  closeNoteEditor() { this.setData({ noteOpen: false }); },
  // onNoteInput：输入框里打字时实时触发；e.detail.value 是当前的完整文字。
  onNoteInput(e) { this.setData({ noteText: e.detail.value }); },
  // pickNoteImg：添加图片。总共最多 3 张，算出剩余名额 remain 传给选图封装；
  // media.pickImages 内部处理了新旧 API 兼容和权限引导（见 utils/media.js），
  // 回调 paths 是刚选好的临时路径数组；concat 合并后 slice(0,3) 保证不超 3 张。
  pickNoteImg() {
    const remain = 3 - this.data.noteImgs.length;
    if (remain <= 0) return;
    media.pickImages(remain, (paths) => {
      if (!paths.length) return;
      this.setData({ noteImgs: this.data.noteImgs.concat(paths).slice(0, 3) });
    });
  },
  // removeNoteImg：点缩略图上的 × 删除一张。先复制再 splice 删 —— 不要直接改 data 里的数组。
  removeNoteImg(e) {
    const i = +e.currentTarget.dataset.i;
    const list = this.data.noteImgs.slice();
    list.splice(i, 1);
    this.setData({ noteImgs: list });
  },
  // previewNoteImg：点击已保存的感想图片进行全屏查看。
  // wx.previewImage：微信内置的图片查看器，urls 是相册，current 是默认显示第几张。
  previewNoteImg(e) {
    const note = this.data.note;
    if (!note || !note.images || !note.images.length) return;
    const urls = note.images;
    wx.previewImage({ urls: urls, current: urls[+e.currentTarget.dataset.i] });
  },
  // saveNote：点击「保存」提交感想。
  // 为什么这么长？因为图片刚选出来时是「临时文件」，只在本小程序本次运行期间有效；
  // 要让下次打开还在，必须通过 wx.saveFile 转成「持久化文件」。
  // 完整流程：
  //   1. 校验：文字和图片都空 → 弹提示并返回；
  //   2. 找出新增的、还没落盘的临时路径（todo）：
  //      - 已经在 original（之前保存过的图片）里的跳过；
  //      - 匹配正则 /^wxfile:\/\/usr/ 或 /^https?:\/\/usr/ 开头的是已持久化的路径，也跳过；
  //   3. 如果没有图片需要持久化，直接 commitNote 保存；否则用 step() 递归地一张张
  //      串行持久化（saveFile 是异步的，串行化避免并发问题），成功回调里把 paths 里
  //      对应位置替换成持久路径，再继续下一张；某张失败则跳过继续（宁可丢一张图，也别让整篇感想保存失败）；
  //   4. 全部完成后，隐藏 loading 并调用 commitNote 写入缓存。
  saveNote() {
    const id = this.data.food && this.data.food.id;
    if (!id) return;
    // trim() 去掉首尾空白，避免「只打了几个空格」被当成有效内容保存。
    const text = (this.data.noteText || "").trim();
    const imgs = this.data.noteImgs || [];
    if (!text && !imgs.length) {
      wx.showToast({ title: "写点感想或加张图", icon: "none" });
      return;
    }
    const original = (this.data.note && this.data.note.images) || [];
    // 只把新选且未落盘的临时路径转成持久路径，已保存过的图片不重复处理
    // （test 是正则的方法：判断字符串是否匹配规则）。
    const todo = imgs.filter((p) => original.indexOf(p) < 0 && !/^wxfile:\/\/usr/.test(p) && !/^https?:\/\/usr/.test(p));
    if (!todo.length) return this.commitNote(id, text, imgs);

    // 显示 loading，然后开始串行的「一张张持久化」流程。
    // paths 是图片数组的拷贝；我们在它里面把临时路径替换成持久路径。
    wx.showLoading({ title: "保存图片…" });
    const paths = imgs.slice();
    let idx = 0;
    // step：处理 todo[idx] 那一张；处理完（或失败）递归调用 step() 处理下一张，
    // 直到全部处理完，隐藏 loading 并保存。
    const step = () => {
      if (idx >= todo.length) {
        wx.hideLoading();
        return this.commitNote(id, text, paths);
      }
      // 取出当前这一张，idx 同时加 1（后自增）。
      const p = todo[idx++];
      // wx.saveFile：把临时文件持久化到小程序的目录里（重启后还在）。
      // 微信返回的持久路径在 r.savedFilePath 里。
      wx.saveFile({
        tempFilePath: p,
        success: (r) => {
          const k = paths.indexOf(p);
          if (k >= 0) paths[k] = r.savedFilePath;
          step();
        },
        // 这张图持久化失败：保留原路径，继续处理下一张。
        fail: () => step()
      });
    };
    // 启动递归。
    step();
  },
  // commitNote：保存的最后一步 —— 把感想写进本地缓存的大表 { 餐厅 id: { text, images, at } }，
  // 然后同步更新屏幕数据并关闭弹窗，弹「已保存」。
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
  // deleteNote：删除一段感想。
  // wx.showModal：微信的系统级确认弹窗（title/content/confirmText 都可自定义），
  // 用户的选择在 success 回调里通过 r.confirm 判断。
  // 确认后：还要把这段感想里持久化保存的图片（wxfile://usr 开头的那些）用 wx.removeSavedFile 删掉，
  // 避免留下「孤儿文件」占存储空间；最后从大表里移除这条记录并重置屏幕。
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
