/**
 * ============================================================
 * dyn.js —— 「沿路新景」本地数据仓库（动态景点）
 * ============================================================
 *
 * 【这个文件是干什么的？】
 * 智能体在规划路线时，会在路线两侧发现、检索出一些原本数据库里没有的
 * 新景点和掌故（dyn = dynamic，动态的）。这个文件负责把这些新景点存进
 * 手机本地缓存，并提供一堆读取/查询/保存的方法。
 * 大白话：内置景点是「印刷版导游手册」，这里存的是智能体「现为你夹进去的活页」，
 * 首页、舆图、详情页会把两者合并展示。
 *
 * 【关键概念】
 * - wx.setStorageSync / wx.getStorageSync：微信小程序的「本地缓存」API，
 *   把数据（可以直接存对象/数组）保存在用户手机上，退出小程序再进来还在，
 *   不需要联网。「同步」指调用后立即拿到结果。
 * - 数据结构：缓存里存 { items: [ { spot: 景点对象, stories: 掌故数组, at: 存入时间 }, ... ] }。
 * - 正则表达式：用来生成和识别 "DY-001" 这种新景点编号。
 *
 * 【谁在用？】
 * pages/index（景点列表合并）、pages/map（舆图标记）、pages/mine（统计）、
 * pages/spot（详情页）、utils/tour.js（游览顺序）、utils/agent.js（路线规划）
 */
const KEY = "dyn_spots_v1"; // 本地缓存的键名；v1 后缀表示数据格式版本，方便以后升级结构时区分旧数据
const MAX = 40;             // 最多存 40 处新景，防止缓存无限膨胀占满手机空间

// 从本地缓存读出全部新景记录。
// 注意：wx.getStorageSync 在「从没存过」时返回的是空字符串而不是 null，
// 所以要检查它是不是「带 items 数组的对象」，不合格就统一返回 { items: [] }，
// 让所有调用方拿到的结构永远合法，不用各自判空。读缓存抛异常时同样兜底。
function read() {
  try {
    const v = wx.getStorageSync(KEY);
    return v && Array.isArray(v.items) ? v : { items: [] };
  } catch (e) {
    return { items: [] };
  }
}

// 把整份记录写回本地缓存（wx.setStorageSync 同步写入，可直接存对象）。
// 写失败（如缓存空间满）静默忽略，最坏结果只是这次新增没保存上。
function write(v) {
  try { wx.setStorageSync(KEY, v); } catch (e) {}
}

// 【导出】返回所有「合法」的新景记录数组。
// filter 过滤掉缺 spot 或缺 spot.id 的脏数据，保证后续方法可以放心用 x.spot.id
function items() {
  return read().items.filter((x) => x && x.spot && x.spot.id);
}

// 【导出】只要景点对象数组（很多调用方不关心掌故，只想要景点列表本身）
function spots() {
  return items().map((x) => x.spot);
}

// 【导出】按景点 id 查一处新景，返回它的 spot 对象；查不到返回 null
function byId(id) {
  const hit = items().find((x) => x.spot.id === id); // find：找第一个满足条件的元素
  return hit ? hit.spot : null;
}

// 【导出】按景点 id 取它名下的掌故数组；景点不存在或没存掌故都返回空数组
function storiesOf(id) {
  const hit = items().find((x) => x.spot.id === id);
  return hit ? hit.stories || [] : [];
}

// 【导出】判断某名字的新景是否已存在（保存前查重用）。
// String(name || "") 先把任意值安全转成字符串，.trim() 去掉首尾空格，
// 避免「 应天门 」和「应天门」被当成两个不同景点
function hasName(name) {
  const n = String(name || "").trim();
  if (!n) return false;
  return items().some((x) => x.spot.name === n); // some：是否存在至少一个满足条件的元素
}

// 【导出】统计所有新景的掌故总条数（reduce 把每条记录的 stories 长度累加起来），
// 「我的」页面用它显示统计数字
function countStories() {
  return items().reduce((n, x) => n + (x.stories || []).length, 0);
}

// 【导出】分类封面：新景没有专属配图，按类别落到已有分类图。
// 做法：把景点的 category/type/name 三段文本拼在一起，用正则依次匹配关键词——
// /山水|自然|.../.test(t) 意思是「t 里是否出现这些词中的任意一个」（| 表示或）。
// 命中山水类就用自然图，命中街区类就用街巷图，都不是就用博物馆图兜底。
function coverOf(s) {
  const t = String((s.category || "") + (s.type || "") + (s.name || ""));
  if (/山水|自然|峡谷|森林|黄河|湖|公园|园林/.test(t)) return "/assets/min4/cat-nature.jpg";
  if (/街区|古城|夜市|巷|街/.test(t)) return "/assets/min4/cat-street.jpg";
  return "/assets/min4/cat-museum.jpg";
}

// 生成下一个新景编号：扫一遍现有列表，找出形如 "DY-007" 里最大的数字，
// 加 1 后用 padStart(3, "0") 补齐 3 位（如 8 → "008"），拼成 "DY-008"。
// 正则 /^DY-(\d+)$/：^ 行首、$ 行尾、(\d+) 捕获一段数字；exec 匹配成功返回数组（[0]是整段，[1]是捕获组）。
function nextId(list) {
  let max = 0;
  list.forEach((x) => {
    const m = /^DY-(\d+)$/.exec((x.spot && x.spot.id) || "");
    if (m) max = Math.max(max, +m[1]); // +m[1] 把捕获的数字字符串转成数字再比大小
  });
  return "DY-" + String(max + 1).padStart(3, "0");
}

// 【导出】保存一处新景及其掌故；同名不重复存。
// 调用时机：智能体检索出新景点并生成掌故后（见 utils/agent.js 的保存流程）。
// 参数：spot —— 景点对象（至少要有 name）；stories —— 掌故数组（必须非空才值得存）。
// 返回值：落库后的 spot 对象（带新生成的 DY-xxx id）；参数不合格返回 null；
//         同名已存在时直接返回已存在的那个 spot（不覆盖）。
function save(spot, stories) {
  if (!spot || !spot.name) return null;
  const list = stories || [];
  if (!list.length) return null;
  const v = read();
  const exist = v.items.find((x) => x.spot.name === spot.name);
  if (exist) return exist.spot; // 同名去重：已有就复用旧的，避免首页出现两个重复景点

  // Object.assign({}, spot) 是「浅拷贝」：复制一份新对象再改，
  // 下面的赋值（加 id、cover 等）就不会污染调用方传进来的原始对象
  const s = Object.assign({}, spot);
  s.id = nextId(v.items);          // 分配 DY-xxx 编号
  s.dynamic = true;                // 打上「沿路新景」标记，页面据此区分内置景点
  if (!s.cover) s.cover = coverOf(s); // 没给封面图就按类别自动配一张
  s.must_see = !!s.must_see;       // 强制转成布尔值，避免存进 undefined/字符串等乱七八糟的值

  // 规整每条掌故：统一生成故事 id（景点id + "-S1/-S2..."，供语音播放器当音频文件名用），
  // 并给可选字段补上默认值，保证以后读出来的数据永远完整
  const storiesFixed = list.map((st, i) =>
    Object.assign({}, st, {
      id: s.id + "-S" + (i + 1),
      source_url: st.source_url || "",
      quote: st.quote || "",
      quote_source: st.quote_source || "",
      tags: Array.isArray(st.tags) ? st.tags : []
    })
  );

  v.items.unshift({ spot: s, stories: storiesFixed, at: Date.now() }); // unshift 插到最前面 = 最新的排最前
  if (v.items.length > MAX) v.items = v.items.slice(0, MAX); // 超出上限就砍掉最旧的尾部，只保留前 MAX 条
  write(v);
  return s;
}

// 导出公共 API（页面/其他工具模块 require("./dyn") 后调用这些方法）
module.exports = {
  items, spots, byId, storiesOf, hasName, countStories, save, coverOf
};
