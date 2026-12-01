/**
 * ============================================================
 * voice.js —— 「朕述」语音播放器（单例 + 顺序播放队列）
 * ============================================================
 *
 * 【这个文件是干什么的？】
 * 它负责小程序里所有「语音讲解」的播放：页面把一批讲解段（每段有 id 和标题）
 * 交给它，它按顺序一段接一段播（播完自动接下一段）；用户点同一条会暂停/续播，
 * 点别的条就切歌。所有页面共用这一个播放器（单例），所以不会出现两个页面
 * 各起一个音频互相抢喇叭的情况。
 *
 * 【关键概念】
 * - InnerAudioContext：微信小程序提供的「音频播放对象」，用 wx.createInnerAudioContext()
 *   创建，设置它的 .src（要播的音频地址），调用 .play()/.pause()/.stop() 控制播放，
 *   再用 onPlay/onEnded/onError 等方法监听播放事件——播放状态变化时微信会回调我们注册的函数。
 * - 单例模式：整个模块从头到尾只创建一个 ctx 音频对象，所有页面复用；
 *   文件顶部的几个模块级变量（list、idx、playing 等）就是这个「全局播放器」的内部状态。
 * - 回调函数：页面通过 bind() 把自己的函数交进来，播放器状态一变就调用它，页面据此刷新 UI。
 * - Promise / async-await：换云端语音链接是网络请求（异步，要等），
 *   用 await 可以「等结果回来再继续往下写」，比层层嵌套回调更好读。
 * - token 防竞态：等待网络结果期间用户可能又切了歌，需要一个「号码牌」来丢弃过期结果（见 start()）。
 *
 * 【取源方式，按优先级】
 * 0) 用户生成的沿路新景音频（utils/tts.js 本机映射表）：云存储 fileID 或未过期临时链接
 * 1) 云开发存储（config.cloudFilePrefix 非空）：云函数 audioUrl 以管理员身份换临时链接，
 *    存储权限是「仅创建者可读写」也能播；临时链接本地缓存 1 小时。
 * 2) CDN / 自定义域名（config.audioBase 非空）：base + <storyId>.mp3
 * 3) 小程序包内：/assets/audio/<storyId>.mp3（仅开发者工具调试用）
 *
 * 【谁在用？】
 * pages/spot（景点讲解页）、pages/food（美食讲解页）、pages/heritage（世遗讲解页）
 */
// 导入配置模块：里面有云开发开关（useCloud）、云文件前缀（cloudFilePrefix）、音频基地址（audioBase）等
const config = require("./config");
const tts = require("./tts"); // 沿路新景生成的音频查表用

// ===== 常量 =====
const URL_CACHE_KEY = "wzt_audio_urls"; // 本地缓存里存放「讲解id → 云端临时链接」这张表用的键名
const URL_TTL = 60 * 60 * 1000;         // 缓存有效期 = 1 小时（单位毫秒）。云端临时链接本身约 2 小时失效，这里提前到 1 小时换新，留安全余量

// ===== 模块级「全局状态」（单例播放器的内部数据，所有页面共用）=====
let ctx = null;      // InnerAudioContext 音频对象；null 表示还没创建（用到时才建，叫「懒创建」）
let list = [];       // 当前播放队列：[{ id: 讲解id, title: 标题, ... }, ...]
let idx = -1;        // 正在播的条目在 list 里的下标；-1 表示当前没有在播任何一段
let playing = false; // 是否正在播放（页面靠它决定按钮显示「播放」还是「暂停」图标）
let token = 0;       // 「播放号码牌」计数器：每次尝试播放就 +1，用来识别并丢弃过期的异步结果（见 start()）
let changeCb = null; // 页面通过 bind() 注册的「播放状态变化」回调函数
let errorCb = null;  // 页面通过 bind() 注册的「播放出错」回调函数

// 判断「云存储取源模式」是否启用：既要开了云开发，又要配了云文件前缀。
// 内部函数（不导出），返回严格的 true/false：!! 把「两个配置值都非空」这个判断结果
// 强制转成布尔值（否则可能返回 undefined 或字符串）。
function cloudOn() {
  return !!(config.useCloud && config.cloudFilePrefix);
}

// 从本地缓存读「语音临时链接」缓存表。
// wx.getStorageSync(key) 是微信的「同步读本地缓存」API：立刻返回之前存过的值；
// 从没存过这个 key 时返回空字符串，所以用 || {} 兜底成空对象，调用方就不用判空了。
// 万一读缓存抛异常（数据损坏等罕见情况），catch 住返回空对象，相当于没有缓存。
function readCache() {
  try {
    return wx.getStorageSync(URL_CACHE_KEY) || {};
  } catch (e) {
    return {};
  }
}

// 把缓存表写回本地存储。wx.setStorageSync(key, value) 是「同步写缓存」API，
// 可以直接存对象，微信会自动序列化；退出小程序再进来数据还在，不需要联网。
// 写失败（如缓存空间满）就静默忽略——最坏结果只是下次重新换一次链接。
function writeCache(c) {
  try {
    wx.setStorageSync(URL_CACHE_KEY, c);
  } catch (e) {}
}

// 查缓存里指定讲解id是否还有「没过期的临时链接」，有就返回链接，没有返回空字符串。
// 缓存表结构是 { 讲解id: { url: 链接, exp: 过期时刻的毫秒时间戳 }, ... }
// Date.now() 返回当前时间的毫秒时间戳，item.exp 大于它就说明还在有效期内。
function cachedUrl(id) {
  const item = readCache()[id];
  return item && item.exp > Date.now() ? item.url : "";
}

// 调用云函数 "audioUrl"，把一批讲解 id 换成可播放的云端临时链接。
// 为什么要绕一圈走云函数？因为语音文件在云存储里设的是「仅创建者可读写」，
// 小程序端（普通用户身份）拿不到链接；云函数以管理员身份运行，才有权限换临时链接。
// wx.cloud.callFunction 是「调用云函数」的 API，用的是回调风格（success/fail）；
// 这里把它包进 new Promise(...)，调用方就能用 await 等结果，代码更好读。
// 参数：ids —— 要换链接的讲解 id 数组。
// 返回：Promise，最终得到 { 讲解id: 临时链接 } 映射对象；云未开启或失败时得到空对象 {}。
function fetchUrls(ids) {
  return new Promise((resolve) => {
    // resolve(...) 是 Promise 的「交货」动作：把结果交回给 await 的那一行
    if (!cloudOn() || !wx.cloud) {
      // 没开云开发、或当前微信基础库不支持云能力（wx.cloud 不存在）：
      // 直接给空对象，让 srcOf 走本地/CDN 兜底，而不是报错
      resolve({});
      return;
    }
    wx.cloud.callFunction({
      name: "audioUrl", // 云函数名（部署在微信云开发控制台，代码在 cloudfunctions/audioUrl）
      data: { prefix: config.cloudFilePrefix, ids: ids }, // 传参：云文件目录前缀 + id 列表
      success: (r) => resolve((r && r.result && r.result.urls) || {}), // 云函数返回值在 r.result 里，逐层防御式取值，结构不对就兜底空对象
      fail: () => resolve({}) // 注意失败也 resolve 空对象（而不是 reject）：调用方无需 try/catch，统一按「没换到链接」处理
    });
  });
}

// 核心函数：把「讲解 id」翻译成音频对象能直接播放的地址。
// 每次开播前都会调用它，流程就是文件头说的三种取源方式：云缓存 → 云函数换链接 → 本地路径。
// 参数：id —— 讲解 id（如 "LY-001-S1"）。
// 返回：Promise<string>，一个可播放的地址（http 链接或包内路径）。
async function srcOf(id) {
  // ⓪ 用户生成的沿路新景音频（fileID 可直接播放，未过期临时链接也可）
  const gen = tts.audioOf(id);
  if (gen) return gen;
  if (cloudOn()) {
    const hit = cachedUrl(id);
    if (hit) return hit;                // ① 缓存命中：省掉一次网络请求，秒开
    const urls = await fetchUrls([id]); // ② 缓存没有：调云函数现换一条临时链接
    const url = urls[id];
    if (url) {
      // 换到了：连同「过期时刻」一起写进缓存，之后 1 小时内重播同一段都不用再请求
      const cache = readCache();
      cache[id] = { url: url, exp: Date.now() + URL_TTL };
      writeCache(cache);
      return url;
    }
    // 换链接失败（云函数出错、文件不存在等）→ 继续往下走兜底路径
  }
  // ③ 兜底：配置了 CDN 基地址就拼 CDN 地址，否则用小程序包内路径
  const base = config.audioBase || "/assets/audio/";
  return base + id + ".mp3";
}

// 取当前播放队列里正在播的那一条对象；idx 为 -1（没在播）时取不到，返回 null
function current() {
  return list[idx] || null;
}

// 把当前播放状态打包成一个对象，「广播」给页面注册的回调（bind() 存进来的 changeCb）。
// 播放器是普通 js 模块不是页面，没法直接 setData 改界面，只能靠这个回调通知页面刷新：
// 页面拿到 { 当前id, 标题, 是否在播, 第几条/共几条 } 后更新小喇叭图标、进度文案等。
function emit() {
  if (!changeCb) return; // 没有页面在监听（或已 unbind），什么都不做
  const cur = current();
  changeCb({
    id: cur ? cur.id : "",       // 当前条目 id，没在播给空串
    title: cur ? cur.title : "", // 当前条目标题
    playing: playing,            // 是否正在播放
    index: idx,                  // 当前是队列里第几条（从 0 开始，-1 表示无）
    total: list.length           // 队列总条数
  });
}

// 「懒创建」单例音频对象：已存在就直接返回，第一次用到时才 wx.createInnerAudioContext()。
// 创建时顺手把所有播放事件监听器注册好（只注册一次，之后整个小程序生命周期都复用）。
// 返回：共享的 InnerAudioContext 对象。
function ensureCtx() {
  if (ctx) return ctx;
  ctx = wx.createInnerAudioContext(); // 微信提供的音频播放对象（小程序播放音频的标准方式）
  ctx.onPlay(() => {
    // 音频真正开始/继续播放时微信回调这里：标记为播放中并广播状态
    playing = true;
    emit();
  });
  ctx.onPause(() => {
    // 被暂停时回调
    playing = false;
    emit();
  });
  ctx.onStop(() => {
    // 被主动 stop() 停止时回调（注意和自然播完的 onEnded 是两回事）
    playing = false;
    emit();
  });
  ctx.onEnded(() => {
    // 一段自然播完时回调 —— 这是「顺序播放、自动接下一段」的关键
    if (idx + 1 < list.length) {
      idx += 1;   // 队列里还有下一条：把下标往后挪一位
      start();    // 自动播放下一条
    } else {
      // 全部播完：复位状态，广播给页面（图标恢复成未播放）
      playing = false;
      idx = -1;
      emit();
    }
  });
  ctx.onError((e) => {
    // 播放出错（链接失效、格式不支持、网络断等）：停止并复位，
    // e 是微信给的错误详情对象；再调用页面注册的错误回调，让页面能提示用户
    playing = false;
    emit();
    if (errorCb) errorCb(e, current());
  });
  return ctx;
}

// 播放当前 idx 指向的队列条目（内部函数，由 play/toggle/onEnded 调用）。
// 用 async 是因为解析 src 可能要等网络请求换临时链接。
async function start() {
  const cur = current();
  if (!cur) return;      // 队列空或 idx 越界：直接返回，啥也不做
  const my = ++token;    // 拿一张「号码牌」：每次尝试播放 token 加 1
  playing = false;       // 先乐观地标记「还没真正播放」（等 onPlay 回调再改回 true），并把「正在切歌」的状态先广播出去
  emit();
  const src = await srcOf(cur.id); // ⚠️ 耗时点：等云端换链接期间，用户可能又切了歌
  // 等完之后必须校验：如果号码牌已过期（token 变了）或队列/当前条目已不是原来的那条，
  // 说明「等待期间用户切歌了」—— 丢弃这份过期结果，让最新的 start() 去处理
  if (my !== token || !list[idx] || list[idx].id !== cur.id) return; // 期间切歌了
  const c = ensureCtx();
  c.stop();      // 先停掉旧音频，避免两个声音叠在一起
  c.src = src;   // 设置新的播放源（会自动加载）
  c.play();      // 开始播放；onPlay 回调会把 playing 改回 true
  emit();
}

// 【导出】从第 from 段开始顺序播放一批讲解。
// 参数：items —— [{ id, title, ... }] 讲解数组；from —— 起始下标（默认 0，即从第一条开始）。
// 调用时机：页面点击「播放全部」「从第 N 条开始播放」时调用。
function play(items, from) {
  const next = (items || []).filter((x) => x && x.id); // 过滤掉缺少 id 的脏数据，防止后面播放报错
  if (!next.length) return;
  list = next;
  // 把 from 夹紧到合法范围 [0, length-1]，防止越界（Math.max/min 组合使用）
  idx = Math.max(0, Math.min(from || 0, list.length - 1));
  start();
}

// 【导出】用户点击某条讲解时的「播放/暂停」切换逻辑。
// 点同一条：播放中 → 暂停；暂停中 → 续播。点别的条：切歌重头播。
// 参数：items —— 完整列表；from —— 被点击那条的下标。
function toggle(items, from) {
  const next = (items || []).filter((x) => x && x.id);
  if (!next.length) return;
  const want = next[from || 0];  // 用户点的那条
  const cur = current();          // 当前正在播的那条
  if (cur && want && cur.id === want.id) { // 点的是「当前正在播」的那条
    if (playing) {
      ctx.pause();  // 正在播放 → 暂停（ctx 此时一定存在，因为 playing 为 true 意味着之前已经创建过）
      return;
    }
    if (ctx) {
      ctx.play();   // 之前暂停过 → 续播（直接用现有音频对象，不用重新解析 src）
      return;
    }
  }
  play(next, from); // 点的是别的条目：作为新队列重新开始
}

// 【导出】彻底停止播放并复位队列状态。
// 调用时机：页面 onUnload（离开页面）、用户手动关闭播放器。
function stop() {
  token += 1;      // 让任何「正在等待换链接」的 start() 作废（丢弃过期异步结果）
  if (ctx) ctx.stop();
  playing = false;
  idx = -1;        // 设成 -1 表示「当前没在播任何一条」
  emit();
}

// 【导出】绑定页面的播放状态回调：onChange(状态对象) 会在每次状态变化时被调用，
// onError(错误对象, 当前条目) 会在播放失败时被调用。
// 页面离开时务必调用 unbind()，否则页面已销毁但回调还引用着它，会导致内存泄漏 / 调到一个死页面上。
function bind(onChange, onError) {
  changeCb = onChange;
  errorCb = onError || null;
}

// 【导出】解绑回调（一般在页面的 onUnload 或 onHide 里调用）
function unbind() {
  changeCb = null;
  errorCb = null;
}

// 【导出】取当前正在播放的讲解 id；没在播时返回空串。
// 页面渲染列表时用它决定哪一条显示「播放中」样式。
function currentId() {
  const cur = current();
  return cur ? cur.id : "";
}

// 导出公共 API 供页面调用（CommonJS 模块：页面用 require("../../utils/voice") 拿到这个对象）
module.exports = { play, toggle, stop, bind, unbind, currentId };
