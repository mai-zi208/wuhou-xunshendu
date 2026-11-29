// 游览顺序：极角扫描 + 凸包首站 + 2-opt / Or-opt。
// 目标不是“最近邻”，而是“首站离出发点近 + 单日整体单向推进 + 不自交”。
// 纯函数，不依赖 wx；坐标由 coordOf(id) 或 stop.coords 提供。

const geo = require("./geo");

const DEFAULT_GAP = 5; // 站间缓冲（分钟）
const DEFAULT_DWELL = 120; // 缺失停留时长时的默认值（分钟）
const MAX_DWELL = 240;
const MIN_DWELL = 30;

function toMin(t) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(t || ""));
  return m ? +m[1] * 60 + +m[2] : null;
}

function toTime(m) {
  const v = Math.max(0, Math.min(m, 23 * 60 + 30));
  return String(Math.floor(v / 60)).padStart(2, "0") + ":" + String(v % 60).padStart(2, "0");
}

// 支持三种坐标来源：coordOf(id) 函数、{id:[lng,lat]} 映射、stop.coords
function resolveCoord(coordOf, stop) {
  if (!stop) return null;
  const key = stop.spot_id || stop.id;
  if (typeof coordOf === "function") {
    const c = geo.toLL(coordOf(key));
    if (c) return c;
  } else if (coordOf && typeof coordOf === "object" && key && coordOf[key]) {
    const c = geo.toLL(coordOf[key]);
    if (c) return c;
  }
  if (stop.coords) return geo.toLL(stop.coords);
  return geo.toLL(stop);
}

function centroid(points) {
  let lng = 0;
  let lat = 0;
  points.forEach((p) => {
    lng += p.lng;
    lat += p.lat;
  });
  return { lng: lng / points.length, lat: lat / points.length };
}

// 局部平面坐标（米），只用于角度与凸包
function project(points) {
  const c = centroid(points);
  const cosLat = Math.cos(c.lat * (Math.PI / 180));
  return points.map((p) => ({
    lng: p.lng,
    lat: p.lat,
    x: (p.lng - c.lng) * 111320 * cosLat,
    y: (p.lat - c.lat) * 111320
  }));
}

function cross(o, a, b) {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

// 凸包顶点下标（单调链）。点多时只保留外圈。
function hullIndices(points) {
  if (points.length <= 2) return points.map((p, i) => i);
  const sorted = points
    .map((p, i) => ({ x: p.x, y: p.y, i: i }))
    .sort((a, b) => a.x - b.x || a.y - b.y);
  const lower = [];
  sorted.forEach((p) => {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  });
  const upper = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper).map((p) => p.i);
}

function pathCost(order, points, start) {
  if (!order.length) return 0;
  let total = start ? geo.distance(start, points[order[0]]) : 0;
  for (let i = 0; i < order.length - 1; i++) {
    total += geo.distance(points[order[i]], points[order[i + 1]]);
  }
  return total;
}

// 转向惩罚：连续两段方向夹角超过 90° 时按超出部分计费，抑制“先东后西”
const TURN_PENALTY_M = 1200; // 每超出 90° 折算的米数

function turnPenalty(order, points) {
  if (order.length < 3) return 0;
  // 只约束站与站之间；从出发点到首站的接近角不算折返
  const seq = order.map((i) => points[i]);
  let penalty = 0;
  for (let i = 1; i < seq.length - 1; i++) {
    const inBearing = geo.bearing(seq[i - 1], seq[i]);
    const outBearing = geo.bearing(seq[i], seq[i + 1]);
    const t = Math.abs(geo.angleDiff(outBearing, inBearing));
    if (t > 90) penalty += (t - 90) / 90;
  }
  return penalty;
}

function scoreOrder(order, points, start) {
  return pathCost(order, points, start) + TURN_PENALTY_M * turnPenalty(order, points);
}

// 2-opt：固定首站，翻转中间段
function twoOpt(order, points, start, maxIter) {
  let best = order.slice();
  let bestScore = scoreOrder(best, points, start);
  let improved = true;
  let iter = 0;
  while (improved && iter++ < (maxIter || 40)) {
    improved = false;
    for (let i = 1; i < best.length - 1; i++) {
      for (let j = i + 1; j < best.length; j++) {
        const cand = best.slice(0, i).concat(best.slice(i, j + 1).reverse(), best.slice(j + 1));
        const score = scoreOrder(cand, points, start);
        if (score < bestScore - 1e-6) {
          best = cand;
          bestScore = score;
          improved = true;
        }
      }
    }
  }
  return { order: best, cost: pathCost(best, points, start), score: bestScore };
}

// Or-opt：固定首站，把单个站移到其他位置
function orOpt(order, points, start, maxIter) {
  let best = order.slice();
  let bestScore = scoreOrder(best, points, start);
  let improved = true;
  let iter = 0;
  while (improved && iter++ < (maxIter || 30)) {
    improved = false;
    for (let k = 1; k < best.length; k++) {
      const node = best[k];
      const rest = best.slice(0, k).concat(best.slice(k + 1));
      for (let p = 1; p <= rest.length; p++) {
        const cand = rest.slice(0, p).concat([node], rest.slice(p));
        const score = scoreOrder(cand, points, start);
        if (score < bestScore - 1e-6) {
          best = cand;
          bestScore = score;
          improved = true;
        }
      }
    }
  }
  return { order: best, cost: pathCost(best, points, start), score: bestScore };
}

function optimize(order, points, start) {
  let best = order.slice();
  let score = scoreOrder(best, points, start);
  for (let cycle = 0; cycle < 5; cycle++) {
    const a = twoOpt(best, points, start);
    const b = orOpt(a.order, points, start);
    if (b.score < score - 1e-6) {
      best = b.order;
      score = b.score;
    } else {
      best = b.order;
      score = b.score;
      break;
    }
  }
  return { order: best, cost: pathCost(best, points, start), score: score };
}

// 纯点集排序：返回下标顺序
function orderPoints(points, start, opts) {
  const list = (points || []).map(geo.toLL).filter(Boolean);
  if (list.length < 2) return { order: list.map((p, i) => i), cost: 0 };

  const xy = project(list);
  const items = xy.map((p, i) => ({
    i: i,
    angle: Math.atan2(p.y, p.x),
    r: Math.sqrt(p.x * p.x + p.y * p.y)
  }));
  items.sort((a, b) => a.angle - b.angle || a.r - b.r);

  // 首站：不只看“最近凸包顶点”，而是每个凸包顶点都试一次，
  // 正反两个方向都做 2-opt/Or-opt，再用“里程 + 转向惩罚”择优。
  const hull = hullIndices(xy);
  const anchor = geo.toLL(start);
  const pool = hull.length >= 2 ? hull : list.map((p, i) => i);
  let best = null;

  pool.forEach((first) => {
    const pos = items.findIndex((x) => x.i === first);
    if (pos < 0) return;
    const rotated = items.slice(pos).concat(items.slice(0, pos)).map((x) => x.i);
    const reversed = [rotated[0]].concat(rotated.slice(1).reverse());
    [rotated, reversed].forEach((seed) => {
      const res = optimize(seed, list, anchor);
      if (!best || res.score < best.score) {
        best = { order: res.order, cost: res.cost, score: res.score };
      }
    });
  });

  if (!best) {
    const res = optimize(items.map((x) => x.i), list, anchor);
    best = { order: res.order, cost: res.cost, score: res.score };
  }
  return { order: best.order, cost: best.cost, score: best.score };
}

function dwellOf(stop) {
  const a = toMin(stop && stop.arrive);
  const l = toMin(stop && stop.leave);
  if (a != null && l != null && l > a) return Math.max(MIN_DWELL, Math.min(MAX_DWELL, l - a));
  return DEFAULT_DWELL;
}

function legMinutes(a, b, mode) {
  const d = geo.distance(a, b);
  if (!isFinite(d)) return DEFAULT_GAP;
  const speed = mode === "driving" ? 300 : d > 1800 ? 300 : 72;
  return Math.max(5, Math.round(d / speed));
}

// 按新顺序重算到达/离开；保留原停留时长
function applyTimes(stops, points, opts, startTime) {
  const o = opts || {};
  const gap = o.gapMin == null ? DEFAULT_GAP : o.gapMin;
  let cursor = toMin(startTime) == null ? 8 * 60 + 30 : toMin(startTime);
  stops.forEach((st, i) => {
    const dwell = dwellOf(st);
    st.arrive = toTime(cursor);
    st.leave = toTime(cursor + dwell);
    cursor += dwell + gap;
    if (i < stops.length - 1 && points[i] && points[i + 1]) {
      cursor += legMinutes(points[i], points[i + 1], o.mode);
    }
  });
  return stops;
}

// 行程站排序：保持不变的对象引用，只改顺序与时间
function orderStops(stops, start, coordOf, opts) {
  const list = stops || [];
  if (list.length < 2) {
    return { stops: list.slice(), changed: false, length: 0, originalLength: 0, reason: "few" };
  }
  const points = [];
  for (let i = 0; i < list.length; i++) {
    const c = resolveCoord(coordOf, list[i]);
    if (!c) {
      return { stops: list.slice(), changed: false, length: 0, originalLength: 0, reason: "coord" };
    }
    points.push(c);
  }

  const res = orderPoints(points, start, opts);
  const ordered = res.order.map((i) => list[i]);
  const originalLength = pathCost(list.map((p, i) => i), points, geo.toLL(start));
  const changed = res.order.some((v, i) => v !== i);
  if (changed && !(opts && opts.preserveTimes === false)) {
    applyTimes(ordered, res.order.map((i) => points[i]), opts, (opts && opts.startTime) || (list[0] && list[0].arrive));
  }
  return { stops: ordered, changed: changed, length: res.cost, originalLength: originalLength, reason: "" };
}

// 逐日重排：首日锚定用户位置，次日锚定前一天末站
function anchorRoute(route, opts) {
  const o = opts || {};
  if (!route || !Array.isArray(route.days)) return route;
  let start = geo.toLL(o.location);

  route.days.forEach((day, di) => {
    const stops = day.stops || [];
    if (stops.length >= 2) {
      const res = orderStops(stops, start, o.coordOf, {
        startTime: (stops[0] && stops[0].arrive) || o.startTime,
        mode: o.mode,
        gapMin: o.gapMin,
        preserveTimes: o.preserveTimes
      });
      const before = stops.map((s) => s.spot_id).join(">");
      const after = res.stops.map((s) => s.spot_id).join(">");
      if (res.changed) {
        day.stops = res.stops;
        day.legs = [];
        console.info(
          "[order] 第" + (di + 1) + "日 " + before + " ⇒ " + after +
          " (" + Math.round(res.originalLength) + "→" + Math.round(res.length) + "m)"
        );
      } else if (res.reason) {
        console.warn("[order] 第" + (di + 1) + "日跳过：" + res.reason);
      } else {
        console.info("[order] 第" + (di + 1) + "日保持原序 " + after);
      }
    }
    const last = (day.stops || [])[day.stops.length - 1];
    const c = resolveCoord(o.coordOf, last);
    if (c) start = c;
    else if (o.dayStarts && o.dayStarts[di + 1]) start = geo.toLL(o.dayStarts[di + 1]);
  });

  return route;
}

// 给回放/验收用：按当前顺序算总路程
function pathLengthOf(stops, start, coordOf) {
  const points = [];
  for (let i = 0; i < (stops || []).length; i++) {
    const c = resolveCoord(coordOf, stops[i]);
    if (!c) return null;
    points.push(c);
  }
  return pathCost(points.map((p, i) => i), points, geo.toLL(start));
}

module.exports = {
  orderPoints,
  orderStops,
  anchorRoute,
  pathLengthOf,
  pathCost,
  hullIndices,
  resolveCoord
};
