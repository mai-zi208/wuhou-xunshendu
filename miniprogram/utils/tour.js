/**
 * tour.js —— 游览顺序引擎：决定详情页「上一个 / 下一个」是谁。
 * 有路线且路线包含当前条目时按路线时间顺序导航，否则退回景点/美食全量列表顺序。
 */
const spots = require("../data/spots").spots;
const foods = require("../data/food").foods;
const dyn = require("./dyn");

function routeNodes(route) {
  if (!route || !Array.isArray(route.days) || !route.days.length) return null;
  const nodes = [];
  route.days.forEach((d) => {
    const blocks = [];
    (d.stops || []).forEach((s) => {
      if (s && s.spot_id) blocks.push({ t: s.arrive || "", type: "spot", id: s.spot_id });
    });
    (d.meals || []).forEach((m) => {
      if (m && m.food_id) blocks.push({ t: m.time || "", type: "food", id: m.food_id });
    });
    blocks.sort((a, b) => String(a.t).localeCompare(String(b.t)));
    blocks.forEach((n) => {
      if (!nodes.some((x) => x.type === n.type && x.id === n.id)) nodes.push(n);
    });
  });
  return nodes.length ? nodes : null;
}

function listFor(currentId, currentType, fallbackType) {
  let route = null;
  try {
    // getApp 包 try/catch：App 未初始化等极端情况会抛错，宁可走兜底不能让详情页崩
    const app = getApp();
    route = app && app.globalData ? app.globalData.route : null;
  } catch (e) {}
  const nodes = routeNodes(route);
  if (nodes && nodes.some((n) => n.id === currentId && n.type === currentType)) return nodes;
  if (fallbackType === "food") return foods.map((f) => ({ type: "food", id: f.id }));
  return spots.concat(dyn.spots()).map((s) => ({ type: "spot", id: s.id }));
}

function neighbors(currentId, currentType, fallbackType) {
  const list = listFor(currentId, currentType, fallbackType);
  const i = list.findIndex((n) => n.id === currentId && n.type === currentType);
  return {
    prev: i > 0 ? list[i - 1] : null,
    next: i >= 0 && i < list.length - 1 ? list[i + 1] : null
  };
}

function urlOf(node) {
  if (!node) return "";
  return node.type === "food"
    ? "/pages/food/food?id=" + node.id
    : "/pages/spot/spot?id=" + node.id;
}

module.exports = { neighbors, urlOf, routeNodes };
