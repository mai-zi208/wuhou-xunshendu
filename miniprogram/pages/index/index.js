/**
 * ============================================================
 * index.js —— 首页（「武后巡神都」的门面页 / 底部 Tab 第 1 页）
 * ============================================================
 *
 * 【这个页面是干什么的？】
 * 用户打开小程序看到的第一屏，扮演「导览总台」的角色：
 *   1. 开场头图 + 天数/主题选择 +「为我规划行程」按钮：把用户的选择
 *      交给智能体（大模型）生成游览路线，生成后跳到舆图页展示；
 *   2. 「最近观看」手风琴画廊：一排横向卡片，点哪张展开哪张，
 *      再点已经展开的那张就跳进对应的景点/美食详情；
 *   3. 「神都景点」横向轮播：可以左右滑动的景点卡片轨道，
 *      滑动过程中实时把最靠左的卡片标记为「当前景点」；
 *   4. 美食、风物志等内容的入口。
 *
 * 【关键概念】
 * - Page({...})：小程序的「页面构造器」，每个页面 js 必须调用且只调用
 *   一次。传入的对象里 data 是页面状态，其余的键是生命周期函数或方法。
 * - data 与 setData：data 里的数据会自动同步给 wxml 模板渲染；想改数据
 *   必须调用 this.setData({...})，直接给 this.data.xxx 赋值不会刷新界面。
 * - 页面生命周期：onLoad（页面首次创建，只跑一次）→ onShow（每次显示，
 *   包括从别的页面返回时）→ onHide（被别的页面盖住或切后台）→
 *   onUnload（页面销毁）。本页只用到 onLoad 和 onShow。
 * - wxml 数据绑定与事件：模板里写 {{spots}} 读取 data.spots；
 *   写 bindtap="goSpot" 表示点击时调用本页的 goSpot 方法；元素上写的
 *   data-xxx 属性，会原样出现在事件对象的 e.currentTarget.dataset 里，
 *   这是「把参数传给事件处理函数」的标准做法。
 *
 * 【和谁打交道？】
 * - getApp() 拿到 app.js 的实例，读写 globalData 这块「公共黑板」：
 *   route（规划好的路线）、location（定位）、safeTop/safeBottom（安全区
 *   高度，本页布局留白用）、netOk（网络状态，断网提示用）。
 * - 规划链路：隐私与定位 → agent.planRoute（云函数 → 直连 → 离线兜底）
 *   → 跳舆图 → agent.enrichRoute 后台补景。
 * - 数据来源：data/spots、三卷故事、food、heritage，以及本机沿路新景（utils/dyn.js）。
 */

// =====================================================================
// 1. 模块导入
// =====================================================================
const app = getApp(); //getApp()返回全局App实例，通过它读写app.globalData
const agent = require("../../utils/agent"); //智能体核心
const config = require("../../utils/config"); //全局配置开关
const image = require("../../utils/image"); //统一解析图片地址
const recent = require("../../utils/recent"); //「最近观看」浏览记录的读写
const spots = require("../../data/spots").spots; //景点基础档案列表（每项含 id、名称、坐标、是否必游等字段）
// wzt/gen/extra：三卷掌故故事，都按「景点」分组，用于首页统计故事总数
const wzt = require("../../data/stories-wzt").spots;
const gen = require("../../data/stories-general").spots;
const extra = require("../../data/stories-extra").spots;
const foods = require("../../data/food").foods; //美食（食话）数据
const heritage = require("../../data/heritage"); //风物志数据（整个模块对象，里面还有 items 数组）
const dyn = require("../../utils/dyn"); //「沿路新景」——智能体后台补景时动态生成、只存在本机的景点与故事

// ==========================================================
// 2. 模块级常量与纯函数（写在 Page 外面，页面 js 加载时只执行一次）
// ==========================================================

// ---------- 2.1 景点轮播尺寸常量 ----------
// 线性轮播：卡片宽度与间距（rpx），用于把滚动距离换算成当前索引。
// rpx 是小程序的响应式长度单位：屏幕总宽恒为 750rpx。
// 一张卡片连同右侧间距共占 CARD_W + CARD_GAP = 244rpx；
// 知道「横向滚动了多少像素」后除以「一张卡占的像素宽」，
// 就得到当前滑到了第几张（具体换算见 onRailScroll 的注释）。
const CARD_W = 220;
const CARD_GAP = 24;

// ---------- 2.2 风物志首页预览 ----------
// 风物志：首页只露前 6 条，其余进列表页看。
const heritageTop = heritage.items.slice(0, 6).map((it) => ({
  //|==>slice(0, 6) 截取前 6 条，map 只保留渲染需要的几个字段；
  id: it.id,
  img: image.heritage(it), //由image.heritage()把数据条目解析成真实图片地址
  category: it.category,
  title: it.title,
  subtitle: it.subtitle
}));

// ---------- 2.3 美食首页预览 ----------
// 首页只展示轻量字段，避免把整份食话数据传到视图层。
// 为什么要精简？setData 的数据要序列化后发给渲染层，字段越少渲染越快；
// 完整数据留在逻辑层，进详情页再取。
const foodList = foods.map((f) => ({
  id: f.id,
  name: f.name,
  type: f.type,
  district: f.district,
  avg_price: f.avg_price,
  must_eat: !!f.must_eat, //把「可能存在的任意值」强制转成 true/false，方便模板判断
  img: image.food(f)
}));

// ---------- 2.4 全站掌故总数 ----------
// 三卷合计掌故数（含沿路新景）。
// 干什么：把三卷里每个景点的故事条数累加，再加上本机沿路新景的故事数。
// 什么时候被触发：每次 syncSpots() 刷新首页数据时调用。
function totalStories() {
  let n = 0;
  [wzt, gen, extra].forEach((vol) => vol.forEach((g) => (n += (g.stories || []).length)));
  //|==>[wzt, gen, extra] 是三卷；每卷按景点分组，g.stories 是该景点的故事数组。
  //    (g.stories || []) 是防御写法：某景点没配 stories 字段时按空数组算，避免报错。
  return n + dyn.countStories(); // 返回故事总数（数字）
}

// ---------- 2.5 最近观看列表构建 ----------
// 最近观看：景点与美食掌故页的浏览记录（详情页写入，首页这里读取）。
// 干什么：取最近 8 条记录，补全封面图，整理成 wxml 直接可用的扁平结构。
function buildRecent() {
  return recent.list().slice(0, 8).map((r) => {
    let cover = r.cover;
    if (!cover) {
      //|==>记录里没存封面（老数据或当时存图失败）时，按类型现算一张：
      if (r.kind === "food") {
        //|==>美食取美食图；景点先查基础档案、再查沿路新景；
        const f = foods.find((x) => x.id === r.id);
        cover = f ? image.food(f) : image.peony();
      } else {
        //|==>都找不到就统一用牡丹图 image.peony() 兜底，保证卡片不空。
        const s = spots.find((x) => x.id === r.id) || dyn.byId(r.id);
        cover = s ? image.spot(s) : image.peony();
      }
    }
    // 组装渲染字段:
    return {
      key: r.kind + "-" + r.id,  //key是「类型-id」拼出的唯一标识，给wxml列表渲染当wx:key
      kind: r.kind,  //title/meta逐层兜底（取不到就用名称或固定文案），避免界面出现空白
      id: r.id,
      name: r.name || "",
      title: r.title || r.name || "掌故",
      meta: r.meta || (r.kind === "food" ? "食话" : "掌故"),
      img: cover
    };
    //|==>返回[{ key, kind, id, name, title, meta, img }, ...]
  });
}

// ---------- 2.6 手风琴画廊几何常量与宽度计算 ----------
// 最近观看手风琴：总宽 694rpx（750 - 左右各 28rpx），展开一张、其余收成窄条。
const GALLERY_TOTAL = 694;  //画廊总宽（rpx）
const GALLERY_GAP = 12;  //相邻两张卡片之间的缝隙（rpx）
const GALLERY_COLLAPSED = 74;  //未选中（收起态）卡片的固定宽度（rpx）

// 手风琴的核心函数：根据「当前展开哪一张」重新计算每张卡片的宽度。
// 什么时候被触发：syncRecent() 初始排布、onGalleryTap() 点击换展开项。
// 参数：list = 最近观看列表；activeIdx = 当前展开项的下标。
// 返回：新数组，每项在原字段基础上多出 active（是否展开）和 w（宽度 rpx）
//       两个字段，wxml 直接绑定宽度即可渲染。
// 为什么这样就是「手风琴」？总宽固定不变，收起的卡片每张只占
// （缝隙 + 窄条）的宽度，剩下的空间全部给展开的那一张 ——
// 展开卡变宽、其余缩成窄条，视觉上就像手风琴的风箱被拉开。
function galleryItems(list, activeIdx) {
  const n = list.length;
  const actW = n ? GALLERY_TOTAL - (GALLERY_GAP + GALLERY_COLLAPSED) * (n - 1) : GALLERY_TOTAL;
  //|==>展开卡宽度 = 总宽 - 其余 (n-1) 张收起卡各自占掉的（缝隙 + 窄条）。
  //    n 为 0 时没有收起卡，三元判断让宽度直接等于总宽，避免算出无意义的负数。
  return list.map((r, i) => Object.assign({}, r, {
    //|==>Object.assign({}, r, {...}) 是「浅拷贝并追加字段」的写法：
    //    不直接修改原对象，避免污染 this.data.recent 里存的原始数据。
    active: i === activeIdx,
    w: i === activeIdx ? actW : GALLERY_COLLAPSED
  }));
}

// ==========================================================
// 3. 页面主体 Page({...})
// ==========================================================
Page({
  // ----------------------------------------------------------
  // 3.1 data：页面初始状态（wxml 里 {{xxx}} 绑定的就是这些字段）
  // ----------------------------------------------------------
  data: {
    spots,  //景点列表（onLoad 后会被 syncSpots 覆盖为「基础+沿路新景」）
    railItems: [],  //轮播卡片渲染数据（只留 id/名称/必游标记/图片轻量字段）
    //美食与风物志的首页预览列表
    foods: foodList,
    heritageTop,
    heritageTotal: heritage.items.length,  //风物志总条数（首页显示「共 N 条」入口用）
    heroImg: "",  //开场头图地址（wxml 不能调函数，先在 JS 算好再 setData）
    recent: [],  //最近观看原始列表；recentGallery —— 手风琴版（多 active/w 字段）
    recentGallery: [],  //全站掌故总数
    totalStories: 0,
    dayOpts: ["半日", "1日", "2日", "3日"],
    dayIdx: 1,  
    themeOpts: ["武周人文", "文明探源", "美食打卡", "夜游", "亲子"],  //主题候选项
    themeList: [],  //主题按钮渲染数据（{t, on}）
    themes: [],  //用户实际勾选的主题名称数组（规划时传给智能体）
    planning: false,  //是否正在规划中（防止重复点击，也驱动按钮的加载态样式）
    netOk: true,  //网络状态快照（断网时首页显示离线提示条）
    // 轮播当前居中的景点下标与 id,
    // 同时存 id 是因为列表长度会随「沿路新景」增加而变化，
    // 用 id 锚定比只用下标更稳（见 syncSpots 的恢复逻辑）。
    activeIdx: 0, 
    activeId: spots.length ? spots[0].id : ""
  },
  // ----------------------------------------------------------
  // 3.2 生命周期：onLoad / onShow
  // ----------------------------------------------------------
  // onLoad：页面第一次创建时触发，整个页面生命周期只执行一次。
  // 干什么：量屏幕算出「每张轮播卡占多少像素」、设置头图与安全区留白、
  // 初始化主题按钮和景点列表。
  onLoad() {
    // 取窗口信息：新 API wx.getWindowInfo() 优先、旧同步 API 兜底，
    // 「新优先、旧兜底」的写法与 app.js 一致。
    const win = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    // 每张卡片占用的横向距离（px），用于滚动时定位当前居中卡片。
    // 为什么除以 750？屏幕总宽恒等于 750rpx，所以把 rpx 换算成真实
    // 像素 = rpx 值 ×（windowWidth / 750）。
    // 结果存到 this._unit：下划线开头是「内部变量」的习惯写法——
    // 它不参与渲染，放进 data 会白白多一次视图层同步。
    this._unit = ((CARD_W + CARD_GAP) * win.windowWidth) / 750;
    this.syncThemes();
    // setData 也能写 CSS 自定义属性（--safe-top 这类）：wxml 里用
    // var(--safe-top) 做上下留白，让内容避开状态栏和底部横条。
    // 数值来自 app.js 启动时量好的安全区高度（globalData）。
    this.setData({
      heroImg: image.hero(),
      "--safe-top": app.globalData.safeTop + "px",
      "--safe-bottom": app.globalData.safeBottom + "px"
    });
    this.syncSpots();
  },
  // onShow：每次页面显示时都会触发。冷启动时 onLoad 之后紧跟一次 onShow；
  // 之后从景点/美食等页面「返回」首页时只走 onShow（不再走 onLoad），
  // 所以「需要保持新鲜」的数据都放在这里刷新。
  onShow() {
    // 本页是自定义底栏的第 0 个标签：通知自定义 tabBar 把高亮切回「首页」。
    // getTabBar() 只有 tab 页才有，且老基础库可能没有，所以先判断再调用。
    const bar = typeof this.getTabBar === "function" && this.getTabBar();
    if (bar) bar.setData({ selected: 0 });
    // 从景点/美食页返回时刷新最近观看；沿路新景也要补进「神都景点」。
    // netOk 从 globalData 同步：app.js 的网络监听会实时写最新值，
    // 这里每次显示页面时读回页面 data，驱动离线提示条。
    this.setData({ netOk: app.globalData.netOk });
    this.syncSpots();
    this.syncRecent();
  },
  // ----------------------------------------------------------
  // 3.3 数据同步方法
  // ----------------------------------------------------------
  // 基础景点 + 沿路新景：首页轮播与统计都以合并后的为准。
  // 干什么：把静态景点列表和本机动态生成的「沿路新景」拼成完整列表，
  //         再重算轮播数据、掌故总数和当前选中景点。
  syncSpots() {
    const list = spots.concat(dyn.spots());
    // 列表变长后，旧的 activeIdx 可能不再指向原来那张卡，
    // 所以按 activeId 重新定位（findIndex 找到就沿用新下标）；
    // 找不到 id（比如景点被移除）时，若旧下标仍有效就用它，否则归 0。
    let activeIdx = this.data.activeIdx;
    const hit = list.findIndex((s) => s.id === this.data.activeId);
    if (hit >= 0) activeIdx = hit;
    else if (!list[activeIdx]) activeIdx = 0;
    this.setData({
      spots: list,
      totalStories: totalStories(),
      activeIdx: activeIdx,
      activeId: list.length ? list[activeIdx].id : "",
      // railItems 只保留轮播渲染需要的轻量字段，完整景点数据留在逻辑层
      railItems: list.map((s) => ({
        id: s.id,
        name: s.name,
        must_see: !!s.must_see,
        img: image.spot(s)
      }))
    });
  },
  // 最近观看：最多取 5 条排成手风琴，默认展开最新一条。
  // recent.list() 返回「最新在前」，所以 galleryItems(list, 0) 展开下标 0。
  syncRecent() {
    const list = buildRecent().slice(0, 5);
    this.setData({
      recent: list,
      recentGallery: galleryItems(list, 0)
    });
  },
  // ----------------------------------------------------------
  // 3.4 交互手势：手风琴画廊 & 景点轮播（本页动画逻辑的重点）
  // ----------------------------------------------------------
  /* 手风琴画廊：点收起卡展开，点展开卡进详情。
   * 触发时机：wxml 里每张卡片的 bindtap，卡片下标通过 data-i 带进来。
   * 交互逻辑（两步状态机）：
   *   1. 点的是「收起态」卡片 → 把它设为新的展开项，重算整排宽度；
   *      宽度写进 data 后，由 wxss 里的 CSS transition 自动补出
   *      平滑动画 —— JS 只负责算「目标宽度」，不做逐帧动画；
   *   2. 点的就是「已展开」卡片 → 视为用户想看内容，交给 goRecent 跳详情。 */
  onGalleryTap(e) {
    const i = +e.currentTarget.dataset.i;
    const item = this.data.recentGallery[i];
    if (!item) return;
    if (item.active) {
      this.goRecent(e);
      return;
    }
    // 传入 recentGallery 重建：多出来的 active/w 字段会被重新计算覆盖，
    // 其余原始字段由 galleryItems 内部的 Object.assign 浅拷贝保留。
    this.setData({ recentGallery: galleryItems(this.data.recentGallery, i) });
  },
  /* 线性轮播：滚动时把最靠近左侧的卡片标为当前景点。
   * 触发时机：wxml 里 <scroll-view> 的 bindscroll；用户横向滑动时，
   * 微信会以很高频率连续调用本函数。
   * 核心换算：当前索引 = 横向滚动距离 ÷ 每张卡占的像素宽（this._unit）。 */
  onRailScroll(e) {
    const list = this.data.spots || [];
    if (!this._unit || !list.length) return;
    // ---- 节流（throttle）处理 ----
    // bindscroll 每秒可触发几十次，每次都 setData 会明显卡顿。
    // this._railTs 记录上一次「真正处理」的时间戳，距上次不足 80 毫秒
    // 就直接跳过，把刷新频率压到约每秒 12 次 —— 肉眼看不出差别，
    // 但渲染压力大减。
    const now = Date.now();
    if (now - (this._railTs || 0) < 80) return;
    this._railTs = now;
    // 滚动距离除以单卡像素宽得到「滚过了几张」，Math.round 四舍五入
    // 取最接近的一张；Math.max/Math.min 再把结果夹在 [0, 最后一张]
    // 的合法范围内，防止回弹/越界时数组下标越界。
    const i = Math.max(0, Math.min(list.length - 1, Math.round(e.detail.scrollLeft / this._unit)));
    // 索引没变化就不 setData，省一次渲染
    if (i === this.data.activeIdx) return;
    this.setData({ activeIdx: i, activeId: list[i].id });
  },
  // ----------------------------------------------------------
  // 3.5 表单选择：天数 & 主题
  // ----------------------------------------------------------
  // WXML 不支持函数调用，选中态在 JS 里预计算。
  // 干什么：把 themeOpts 变成 [{t: 名称, on: 是否选中}]，wxml 直接
  //         用 {{item.on}} 控制高亮样式，不用在模板里写判断逻辑。
  // indexOf(t) >= 0 表示「这个主题在已选数组里」，即选中。
  syncThemes() {
    const themeList = this.data.themeOpts
      ? this.data.themeOpts.map((t) => ({ t, on: this.data.themes.indexOf(t) >= 0 }))
      : [];
    this.setData({ themeList });
  },
  // 点天数按钮：wxml 用 data-i 带上选项下标，+ 号把字符串转成数字。
  pickDay(e) { this.setData({ dayIdx: +e.currentTarget.dataset.i }); },
  // 点主题按钮：在「选中/取消」之间切换（多选）。
  // 先 slice() 拷贝一份新数组再修改——直接改 this.data 里的数组
  // 不会触发重新渲染，还会污染旧值，这是 setData 的常见注意事项。
  toggleTheme(e) {
    const t = e.currentTarget.dataset.t;
    const themes = this.data.themes.slice();
    const i = themes.indexOf(t);
    // 已存在 → 移除（取消选中）；不存在 → 追加（选中）。
    i >= 0 ? themes.splice(i, 1) : themes.push(t);
    this.setData({ themes });
    // 数据变了，同步重算按钮的高亮状态
    this.syncThemes();
  },
  // ----------------------------------------------------------
  // 3.6 页面跳转
  // ----------------------------------------------------------
  // 进景点详情。wx.navigateTo：保留当前页面、打开新页面（可返回）；
  // 景点 id 拼在 url 查询串里，详情页 onLoad 的参数就能收到它。
  goSpot(e) {
    wx.navigateTo({ url: "/pages/spot/spot?id=" + e.currentTarget.dataset.id });
  },
  // 图片加载失败兜底：wxml 里 <image binderror="imgError"> 触发
  // （比如网络图 404）。按 kind 判断是哪类列表，把对应条目的图片
  // 换成牡丹兜底图，避免界面出现破图标。
  // 注意 setData 的「数据路径」写法："recentGallery[2].img" 这种
  // key 只更新数组里某一项的某个字段，不用把整个数组重传一遍。
  imgError(e) {
    const kind = e.currentTarget.dataset.kind;
    const i = +e.currentTarget.dataset.i;
    if (kind === "recent" && this.data.recentGallery[i]) {
      this.setData({ ["recentGallery[" + i + "].img"]: image.peony() });
    } else if (kind === "spot" && this.data.railItems[i]) {
      this.setData({ ["railItems[" + i + "].img"]: image.peony() });
    }
  },
  // 进美食详情页（与 goSpot 同理，换 url 和参数即可）。
  goFood(e) {
    wx.navigateTo({ url: "/pages/food/food?id=" + e.currentTarget.dataset.id });
  },
  // 进风物志页：点「更多」入口时不带 id → 进列表页；
  // 点具体条目带 id → 进该条详情。
  // (e && e.currentTarget && ...) 一路判空，防止事件对象缺失时取 dataset 报错。
  goHeritage(e) {
    const id = (e && e.currentTarget && e.currentTarget.dataset.id) || "";
    wx.navigateTo({ url: "/pages/heritage/heritage" + (id ? "?id=" + id : "") });
  },
  // 点手风琴里已展开的卡片 → 按记录类型跳到对应详情页。
  // kind 是 "food"（美食）或 "spot"（景点）；没有 id 直接返回。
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
  // ----------------------------------------------------------
  // 3.7 「为我规划行程」：本页最核心的业务流程
  // ----------------------------------------------------------
  // 触发时机：点击页面底部的规划按钮（bindtap="onPlan"）。
  // 整体流程：防重复点击 → 检查模型配置 → 读隐私协议状态 → 获取定位
  //   → 组装规划参数 → agent.planRoute 调大模型 → 结果写入 globalData
  //   与历史 → 跳舆图页 → agent.enrichRoute 后台补景并刷新舆图。
  // 每一步失败都有兜底：没定位 → 用「洛阳站」锚点；模型不可用 →
  // 本地离线简版，保证用户总能拿到一条路线。
  onPlan() {
    // planning 是「进行中」标志：规划没结束前再点按钮直接忽略，
    // 防止同时发出多个规划请求。
    if (this.data.planning) return;
    // 没有模型配置时不生成路线，先引导用户填写。
    // config.hasLLM() 检查接口地址/密钥/模型名称是否都已填好。
    // wx.showModal：微信自带的模态对话框，success 回调里 r.confirm
    // 表示用户点了确认按钮；wx.switchTab 用于跳到 tab 页
    // （注意：navigateTo 打不开 tab 页，必须用 switchTab）。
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
    // 置「规划中」状态：按钮变加载样式，同时挡住重复点击。
    this.setData({ planning: true });
    // base：用户选定的两个条件（天数文案 + 主题数组），稍后合入规划参数。
    const base = {
      days: this.data.dayOpts[this.data.dayIdx],
      themes: this.data.themes
    };
    // done：规划结束后的「统一收尾」回调，无论成功还是离线兜底都走它。
    // 参数含义（与 agent.planRoute 的回调签名保持一致）：
    //   route      —— 规划出来的路线对象；
    //   offline    —— 是否走了离线兜底算法（true = 没连上大模型）；
    //   reason     —— 离线原因码："llm" 连不上 / "config" 没配置 /
    //                 "timeout" 超时 / "format" 模型输出不合规；
    //   detail     —— 错误详情文本（弹窗展示用，方便排查）；
    //   activeOnly —— true 时只更新「当前路线」、不写历史记录。
    const done = (route, offline, reason, detail, activeOnly) => {
      // 关掉 run() 里打开的 loading 蒙层（showLoading 与 hideLoading 成对出现）
      wx.hideLoading();
      // 把路线写进全局「公共黑板」，舆图页打开后从那里读取展示
      app.globalData.route = route;
      // 先出图时只写当前路线；补景完成后统一写历史，避免同一趟留两条
      agent.saveRoute(route, { activeOnly: !!activeOnly });
      // 恢复按钮常态
      this.setData({ planning: false });
      // goMap：切到舆图 tab 页。
      // 个别基础库版本在异步回调里直接 switchTab 会「静默失败」
      // （不报错也不跳转），所以在 fail 里退回 wx.reLaunch ——
      // reLaunch 会关闭所有页面再打开目标页，跳转必定成功。
      const goMap = () => {
        wx.switchTab({
          url: "/pages/map/map",
          fail: () => {
            // 个别基础库下回调内 switchTab 会静默失败，退而用 reLaunch
            wx.reLaunch({ url: "/pages/map/map" });
          }
        });
      };
      if (offline && (reason === "llm" || reason === "config")) {
        // 连不上 / 没配置：先出简版，再明确提醒去检查或填写。
        // 这两种情况用户自己就能修（填对配置），所以用弹窗强提醒。
        const isConfig = reason === "config";
        goMap();
        // 延迟 400 毫秒再弹窗：等 tab 切换动画基本结束，
        // 否则对话框会被页面切换动画盖住、观感突兀。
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
        // 其它离线原因（超时/格式不合规）：只弹轻提示，不打断用户。
        // 连续三元相当于「原因码 → 提示文案」的映射表。
        const tip =
          reason === "timeout" ? "模型响应超时，已出简版"
            : reason === "format" ? "模型输出不合规，已出简版"
              : "已出离线简版";
        wx.showToast({ title: tip, icon: "none" });
      }
      goMap();
    };
    // run：真正发起规划请求。
    // opts —— 完整规划参数（天数/主题/定位/续游上下文等）；
    // cont —— 非空表示这次是「接着原路线续游」，只影响 loading 文案。
    const run = (opts, cont) => {
      // 如果定位是兜底值，轻提示用户「已按洛阳站起算」，避免困惑。
      const tipFallback = () => {
        if (!opts.locationFallback) return;
        wx.showToast({ title: "未获取定位，已按洛阳站起算", icon: "none", duration: 2500 });
      };
      // wx.showLoading：全屏加载蒙层，规划结束由 done() 里的 hideLoading 关掉。
      wx.showLoading({ title: cont ? "接着原路线拟旨…" : "武后正在翻阅舆图…" });
      // agent.planRoute：核心调用。内部按「云函数 → 直连模型 → 离线算法」
      // 依次尝试，回调参数为 (err, route, offline, reason, detail)。
      agent.planRoute(opts, (err, route, offline, reason, detail) => {
        if (offline || !route) {
          // 离线或没拿到路线：直接收尾跳图，再提示定位兜底。
          done(route, offline, reason, detail);
          tipFallback();
          return;
        }
        // 先出图，再后台补景；补完刷新当前舆图。
        // activeOnly=true：此刻只写「当前路线」，历史留到补景完成后统一写。
        done(route, false, "", "", true);
        tipFallback();
        // enrichRoute：用户看舆图的同时，让智能体在后台「顺路补几处新景」。
        // 回调参数：e2 = 错误；r2 = 补景后的新路线；added = 新增景点名数组；
        //           why = 未补景的原因（这里没用到）。
        agent.enrichRoute(route, { days: opts.days, themes: opts.themes }, (e2, r2, added, why) => {
          const names = added || [];
          if (names.length) {
            // 把新增景点追加进武后的第一人称讲解词里，保持口吻一致。
            r2.wzt_message = (r2.wzt_message || "") + " 路上朕还替你添了" + names.length + "处新景，顺路一观。";
          }
          // 用户已经切到别的路线/历史时，不覆盖当前舆图。
          // 用引用比较判断：全局黑板里的 route 若已不是本次规划的路线，
          // 说明用户中途切换过，后台结果就直接丢弃。
          if (app.globalData.route !== route) return;
          agent.saveRoute(r2);
          app.globalData.route = r2;
          // getCurrentPages() 返回当前页面栈（数组，最后一项是最上层页面）。
          // 若栈顶正好是舆图页、且它提供了 refreshRoute 方法，就让它原地刷新；
          // typeof 判断是防御：老版本舆图可能没有这个方法。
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
    // 定位失败或未同意隐私：退回洛阳站锚点，至少保证首站有锚定。
    // (34.6838, 112.4345) 是洛阳火车站的经纬度，作为「没定位时」的起点。
    const FALLBACK_LOC = { latitude: 34.6838, longitude: 112.4345 };
    // planAt：以给定位置发起规划。
    // loc —— 经纬度对象 { latitude, longitude }；
    // fallback —— 是否为兜底位置（true = 没有真实定位）。
    const planAt = (loc, fallback) => {
      // 只有真实定位（而不是兜底坐标）才值得写回全局「公共黑板」
      if (!fallback) app.globalData.location = loc;
      // active：当前生效的路线。优先用内存里的 globalData，
      // 没有再从本机缓存恢复（restoreActive，对应 app.js 启动时读的那份）。
      const active = app.globalData.route || agent.restoreActive();
      // 兜底起点不参与续游判断，避免把“洛阳站”误当成就在原路线旁
      // continueContext：判断用户是否站在原路线某站附近，是则返回
      // 「续游上下文」（原路线、已游列表、当前站），否则返回 null。
      const cont = fallback ? null : agent.continueContext(active, loc);
      const opts = Object.assign({}, base, { location: loc });
      if (fallback) {
        // 标记「起点是兜底的」：run 里据此提示用户，舆图也显示洛阳站标签。
        opts.locationFallback = true;
        opts.locationLabel = "洛阳站";
      }
      if (cont) {
        // 续游场景：把原路线和进度一并传给模型，让它「接着原旨续写」。
        opts.baseRoute = cont.baseRoute;
        opts.visited = cont.visited;
        opts.currentSpot = cont.currentSpot;
        opts.continueMode = true;
      }
      run(opts, cont);
    };

    // ---- 隐私门禁 ----
    // wx.getStorageSync：同步读本机缓存，没存过返回空字符串；
    // 用户没同意隐私协议时不能调定位 API，所以直接用兜底位置规划。
    let agreed = false;
    try { agreed = !!wx.getStorageSync("privacy_agreed"); } catch (e) {}
    if (!agreed) {
      planAt(FALLBACK_LOC, true);
      return;
    }
    // wx.getLocation：获取用户当前位置（需要用户授权 + 后台隐私声明）。
    // type: "gcj02" 是中国大陆强制使用的「火星坐标系」，地图展示同源。
    // 成功 → 用真实定位规划；失败 → 退回洛阳站兜底。
    wx.getLocation({
      type: "gcj02",
      success: (loc) => planAt(loc, false),
      fail: (e) => {
        // errno 112 是特定错误：小程序后台的「用户隐私保护指引」里
        // 没有声明 getLocation 接口，提示开发者去更新；其它错误打印 errMsg。
        const msg = e && e.errno === 112
          ? "隐私协议未声明 getLocation，请在小程序后台更新「用户隐私保护指引」"
          : (e && e.errMsg) || e;
        console.warn("[loc] getLocation failed", msg, e);
        planAt(FALLBACK_LOC, true);
      }
    });
  }
});
