/**
 * ============================================================
 * tour.js —— 游览顺序引擎（决定「上一个 / 下一个」是谁）
 * ============================================================
 *
 * 【这个文件是干什么的？】
 * 用户在景点或美食详情页点「上一个 / 下一个」按钮时，按什么顺序跳？
 * 这个文件给出答案：
 *   - 如果智能体已经规划好路线（存在 globalData.route），就按路线里
 *     「景点 + 美食」当天的时间先后串成一条游览线；
 *   - 如果还没规划路线，就退回按内置景点列表 / 美食列表的原始顺序。
 *
 * 【关键概念】
 * - getApp().globalData.route：app.js 里定义的「全局共享数据」，路线规划结果存在这。
 * - 节点（node）：本文件把「游览的一站」统一表示成 { type: "spot"或"food", id: 编号 }，
 *   这样景点和美食就能放进同一个数组一起排序、一起导航。
 *
 * 【谁在用？】
 * pages/spot（景点详情页）、pages/food（美食详情页）
 */
// 游览顺序：路线存在时按“景点 + 美食”的时间顺序串起来；否则按对应列表顺序。
const spots = require("../data/spots").spots; // 静态数据：内置景点列表（data/spots.js 导出）
const foods = require("../data/food").foods;  // 静态数据：美食列表
const dyn = require("./dyn");                  // 沿路新景：智能体动态存进本地缓存的新景点

// 【导出】把规划好的路线「拍扁」成一条按时间排序的游览节点序列。
// 参数：route —— 路线对象，结构大致为 { days: [ { stops: [景点站...], meals: [用餐...] }, ... ] }。
// 返回值：[{ t: 时间文本, type: "spot"|"food", id: 编号 }, ...]；路线无效或为空时返回 null。
function routeNodes(route) {
  if (!route || !Array.isArray(route.days) || !route.days.length) return null; // 基本校验：没有有效天数就不是可用路线
  const nodes = [];
  route.days.forEach((d) => {
    const blocks = [];
    // 把当天的「景点停留」（arrive 是到达时间）和「用餐」（time 是就餐时间）
    // 先收集到同一个数组里，这样才能放在一起按时间排序（s.arrive || "" 给缺时间的兜底）
    (d.stops || []).forEach((s) => {
      if (s && s.spot_id) blocks.push({ t: s.arrive || "", type: "spot", id: s.spot_id });
    });
    (d.meals || []).forEach((m) => {
      if (m && m.food_id) blocks.push({ t: m.time || "", type: "food", id: m.food_id });
    });
    // 按时间字符串排序："09:30" 和 "14:00" 这类固定 HH:MM 格式，直接比字典序就是时间先后。
    // localeCompare 是比较两个字符串大小的标准方法（返回负/0/正）；String() 防止 t 为空值时报错
    blocks.sort((a, b) => String(a.t).localeCompare(String(b.t)));
    // 合并进总序列，并按「类型+id」去重：同一个景点/美食可能在多天的行程里重复出现，只保留第一次
    blocks.forEach((n) => {
      if (!nodes.some((x) => x.type === n.type && x.id === n.id)) nodes.push(n);
    });
  });
  return nodes.length ? nodes : null;
}

// 内部函数：决定当前应该用哪份节点列表来导航。
// 参数：currentId/currentType —— 用户正在浏览的条目的 id 和类型；
//       fallbackType —— 没路线可用时退回哪种静态列表（"food" 或默认景点）。
// 逻辑：优先用路线顺序，但路线里必须包含当前条目（不然「上一个/下一个」会跳错地方），
//       不包含或没路线就退回全量列表。
function listFor(currentId, currentType, fallbackType) {
  let route = null;
  try {
    // getApp() 取 app.js 里的 App 实例，从「公共黑板」globalData 上读路线。
    // 包 try/catch 是因为极端情况下（如 App 尚未初始化）getApp() 可能抛错，
    // 这里宁可当没有路线走兜底，也不能让详情页崩掉
    const app = getApp();
    route = app && app.globalData ? app.globalData.route : null;
  } catch (e) {}
  const nodes = routeNodes(route);
  if (nodes && nodes.some((n) => n.id === currentId && n.type === currentType)) return nodes;
  if (fallbackType === "food") return foods.map((f) => ({ type: "food", id: f.id }));
  // 景点兜底：内置景点 + 沿路新景（dyn.spots()）拼在一起，统一转成节点结构
  return spots.concat(dyn.spots()).map((s) => ({ type: "spot", id: s.id }));
}

// 【导出】查询当前条目在游览序列里的「上一站 / 下一站」。
// 参数：currentId、currentType、fallbackType（含义同 listFor）。
// 返回值：{ prev: 节点或null, next: 节点或null }，null 表示已经是第一站/最后一站。
// 详情页用它在界面上决定要不要显示「上一个/下一个」按钮，点击时配合 urlOf() 跳转。
function neighbors(currentId, currentType, fallbackType) {
  const list = listFor(currentId, currentType, fallbackType);
  // findIndex：找到当前条目在列表中的下标；找不到返回 -1（此时前后都给 null）
  const i = list.findIndex((n) => n.id === currentId && n.type === currentType);
  return {
    prev: i > 0 ? list[i - 1] : null,
    next: i >= 0 && i < list.length - 1 ? list[i + 1] : null // i >= 0 保证「找到了当前条目」才允许取下一个
  };
}

// 【导出】把一个游览节点转成详情页路径，供 wx.navigateTo 跳转用。
// 美食节点跳 /pages/food，景点节点跳 /pages/spot，id 拼在 URL 查询串里传给目标页。
function urlOf(node) {
  if (!node) return "";
  return node.type === "food"
    ? "/pages/food/food?id=" + node.id
    : "/pages/spot/spot?id=" + node.id;
}

// 导出公共 API（页面用 require("../../utils/tour") 后调用）
module.exports = { neighbors, urlOf, routeNodes };
