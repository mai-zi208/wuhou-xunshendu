/**
 * recent.js —— 「最近观看」记录（本地缓存）：最新在前、按 类型+id 去重、最多 10 条。
 * 详情页 onLoad 调 push 记一笔，首页据此展示列表。
 */
const KEY = "recent_views";
const MAX = 10;

function list() {
  try {
    const arr = wx.getStorageSync(KEY);
    return Array.isArray(arr) ? arr : [];
  } catch (e) {
    return [];
  }
}

function push(item) {
  if (!item || !item.id || (item.kind !== "spot" && item.kind !== "food")) return;
  const arr = list().filter((x) => !(x.kind === item.kind && x.id === item.id));
  arr.unshift({
    kind: item.kind,
    id: item.id,
    name: item.name || "",
    title: item.title || "",
    meta: item.meta || "",
    cover: item.cover || "",
    at: Date.now()
  });
  try { wx.setStorageSync(KEY, arr.slice(0, MAX)); } catch (e) {}
}

module.exports = { push, list };
