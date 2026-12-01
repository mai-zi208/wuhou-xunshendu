/**
 * ============================================================
 * recent.js —— 「最近观看」记录（本地缓存）
 * ============================================================
 *
 * 【这个文件是干什么的？】
 * 用户每打开一个景点或美食的掌故详情页，这里就记一笔；首页据此展示
 * 「最近看过」的横滑列表。规则：最新的永远排最前，同一条重复打开
 * 只留一条（按 类型+id 去重），总共最多保留 10 条。
 *
 * 【关键概念】
 * - wx.setStorageSync(key, value) / wx.getStorageSync(key)：微信小程序的
 *   「本地缓存」API，把数据存在用户手机上，退出小程序再进来还在，读取不需要联网。
 *   「同步」指调用后立即拿到结果。缓存里从没存过某 key 时，get 返回空字符串。
 * - unshift vs push：unshift 把元素插到数组「最前面」，push 追加到末尾。
 *   这里要「最新在前」所以用 unshift。
 *
 * 【谁在用？】
 * pages/index（展示「最近观看」列表）、pages/spot 和 pages/food（进入详情页时记一笔）
 */
// 最近观看：记录用户打开过的景点/美食掌故页，按时间倒序、按类型+id 去重。
const KEY = "recent_views"; // 本地缓存的键名：这份记录在缓存里存在这个格子下
const MAX = 10;             // 最多保留 10 条，多了砍掉最旧的，避免列表无限膨胀

// 从本地缓存读出「最近观看」数组。
// 从没存过（返回空字符串）或数据损坏（不是数组）时，统一返回空数组 []，
// 保证调用方拿到的永远是能直接 forEach/map 的数组，不用判空
function list() {
  try {
    const arr = wx.getStorageSync(KEY);
    return Array.isArray(arr) ? arr : [];
  } catch (e) {
    return [];
  }
}

// 【导出】记一笔「用户刚看过某条目」。
// 调用时机：景点/美食详情页的 onLoad（用户一打开页面就记录）。
// 参数：item —— { kind: "spot"或"food", id, name, title, meta, cover } 概要信息。
// 返回：无（结果直接写进本地缓存）。
function push(item) {
  // 参数校验：必须有 id，且 kind 只能是 spot/food 两种，否则不记录（防止脏数据进缓存）
  if (!item || !item.id || (item.kind !== "spot" && item.kind !== "food")) return;
  // 去重：先把「同类型同 id」的旧记录从数组里 filter 掉（filter 保留满足条件的元素，
  // 这里取反 !(...) 就是「剔除匹配的」），再插新的，保证同一条只出现一次且位置最新
  const arr = list().filter((x) => !(x.kind === item.kind && x.id === item.id));
  arr.unshift({
    // 只存列表展示需要的字段（精简存储），|| "" 给缺省值防 undefined
    kind: item.kind,
    id: item.id,
    name: item.name || "",
    title: item.title || "",
    meta: item.meta || "",
    cover: item.cover || "",
    at: Date.now() // 记录时间（毫秒时间戳），首页可按它显示「刚刚看过 / x 小时前」
  });
  // slice(0, MAX) 只保留前 10 条（最新的都在前面，被砍掉的自然是旧的），再整体写回缓存
  try { wx.setStorageSync(KEY, arr.slice(0, MAX)); } catch (e) {}
}

// 导出公共 API（页面用 require("../../utils/recent") 后调用 recent.push(...) / recent.list()）
module.exports = { push, list };
