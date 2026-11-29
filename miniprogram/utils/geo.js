// 几何与空间基础：GCJ-02 下的距离、方位、投影、折线、网格索引与简化。
// 坐标系与 wx.getLocation({type:"gcj02"})、高德返回一致，不做坐标系转换。
// 点位统一用 {lng, lat}；入参兼容 [lng,lat] 与 {longitude,latitude}。

const R = 6371008.8; // 地球平均半径（米）
const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;
const METERS_PER_DEG_LAT = 111320;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

// 统一成 {lng,lat}；非法返回 null
function toLL(p) {
  if (!p) return null;
  if (Array.isArray(p)) {
    const lng = +p[0];
    const lat = +p[1];
    return isFinite(lng) && isFinite(lat) ? { lng: lng, lat: lat } : null;
  }
  const lng = p.lng != null ? +p.lng : +p.longitude;
  const lat = p.lat != null ? +p.lat : +p.latitude;
  return isFinite(lng) && isFinite(lat) ? { lng: lng, lat: lat } : null;
}

// 球面距离（米）
function distance(a, b) {
  const p = toLL(a);
  const q = toLL(b);
  if (!p || !q) return Infinity;
  const dLat = (q.lat - p.lat) * D2R;
  const dLng = (q.lng - p.lng) * D2R;
  const h =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(p.lat * D2R) * Math.cos(q.lat * D2R) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

// 方位角：0=正北，顺时针 0–360
function bearing(a, b) {
  const p = toLL(a);
  const q = toLL(b);
  if (!p || !q) return 0;
  const dLng = (q.lng - p.lng) * D2R;
  const y = Math.sin(dLng) * Math.cos(q.lat * D2R);
  const x =
    Math.cos(p.lat * D2R) * Math.sin(q.lat * D2R) -
    Math.sin(p.lat * D2R) * Math.cos(q.lat * D2R) * Math.cos(dLng);
  return (Math.atan2(y, x) * R2D + 360) % 360;
}

// a 与 b 的夹角，返回 [-180,180]
function angleDiff(a, b) {
  return (((a - b + 540) % 360) + 360) % 360 - 180;
}

// 从 p 沿 bearing 方向走 distM 米
function offset(p, distM, bearingDeg) {
  const origin = toLL(p);
  if (!origin) return null;
  const cosLat = Math.cos(origin.lat * D2R) || 1e-6;
  const dLat = (distM * Math.cos(bearingDeg * D2R)) / METERS_PER_DEG_LAT;
  const dLng = (distM * Math.sin(bearingDeg * D2R)) / (METERS_PER_DEG_LAT * cosLat);
  return { lng: origin.lng + dLng, lat: origin.lat + dLat };
}

// 折线外接框与跨度（米）
function bbox(points) {
  const list = (points || []).map(toLL).filter(Boolean);
  if (!list.length) return null;
  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;
  list.forEach((p) => {
    if (p.lng < minLng) minLng = p.lng;
    if (p.lng > maxLng) maxLng = p.lng;
    if (p.lat < minLat) minLat = p.lat;
    if (p.lat > maxLat) maxLat = p.lat;
  });
  const center = { lng: (minLng + maxLng) / 2, lat: (minLat + maxLat) / 2 };
  const widthM = distance({ lng: minLng, lat: center.lat }, { lng: maxLng, lat: center.lat });
  const heightM = distance({ lng: center.lng, lat: minLat }, { lng: center.lng, lat: maxLat });
  return {
    minLng: minLng,
    minLat: minLat,
    maxLng: maxLng,
    maxLat: maxLat,
    center: center,
    widthM: widthM,
    heightM: heightM,
    spanM: Math.max(widthM, heightM)
  };
}

// Web Mercator 下，按视窗跨度与像素宽度求 zoom（高德静态图上限 17）
// 用 floor 而不是 round：宁可多留边，避免路线被裁掉
function mercatorZoom(spanM, px, lat) {
  if (!spanM || !px) return 12;
  const cosLat = Math.cos((lat == null ? 34.66 : lat) * D2R);
  const z = Math.log((156543.034 * cosLat * px) / spanM) / Math.LN2;
  return clamp(Math.floor(z), 3, 17);
}

// 累积弧长，返回与 points 等长的数组
function cumulative(points) {
  const list = (points || []).map(toLL).filter(Boolean);
  const out = [];
  let sum = 0;
  list.forEach((p, i) => {
    if (i === 0) out.push(0);
    else {
      sum += distance(list[i - 1], p);
      out.push(sum);
    }
  });
  return out;
}

function pathLength(points, cum) {
  const c = cum || cumulative(points);
  return c.length ? c[c.length - 1] : 0;
}

// 取弧长 s 处的点
function pointAt(points, cum, s) {
  const list = (points || []).map(toLL).filter(Boolean);
  const c = cum || cumulative(list);
  if (list.length === 0) return null;
  if (list.length === 1) return { point: list[0], index: 0, t: 0 };
  const total = c[c.length - 1];
  const target = clamp(s, 0, total);
  let lo = 0;
  let hi = c.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (c[mid] <= target) lo = mid;
    else hi = mid;
  }
  const seg = c[hi] - c[lo];
  const t = seg > 0 ? (target - c[lo]) / seg : 0;
  return {
    point: {
      lng: list[lo].lng + (list[hi].lng - list[lo].lng) * t,
      lat: list[lo].lat + (list[hi].lat - list[lo].lat) * t
    },
    index: lo,
    t: t
  };
}

// 局部平面坐标（以 origin 为原点，东为 x、北为 y，单位米）
function toXY(p, origin) {
  const cosLat = Math.cos(origin.lat * D2R) || 1e-6;
  return {
    x: (p.lng - origin.lng) * D2R * R * cosLat,
    y: (p.lat - origin.lat) * D2R * R
  };
}

function fromXY(xy, origin) {
  const cosLat = Math.cos(origin.lat * D2R) || 1e-6;
  return {
    lng: origin.lng + xy.x / (D2R * R * cosLat),
    lat: origin.lat + xy.y / (D2R * R)
  };
}

// 点到线段的投影。side：>0 在线段左侧，<0 右侧，0 在线上
function projectToSegment(p, a, b) {
  const P = toLL(p);
  const A = toLL(a);
  const B = toLL(b);
  if (!P || !A || !B) return null;
  const pp = toXY(P, A);
  const bb = toXY(B, A);
  const dx = bb.x;
  const dy = bb.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? clamp((pp.x * dx + pp.y * dy) / len2, 0, 1) : 0;
  const q = { x: dx * t, y: dy * t };
  const dist = Math.hypot(pp.x - q.x, pp.y - q.y);
  const cross = dx * pp.y - dy * pp.x;
  return {
    t: t,
    dist: dist,
    side: cross > 0 ? 1 : cross < 0 ? -1 : 0,
    point: fromXY(q, A)
  };
}

// 点到折线的最近点；返回弧长 s、垂距 dist、左右 side
function projectToPath(p, points, cum) {
  const list = (points || []).map(toLL).filter(Boolean);
  if (!list.length) return null;
  const P = toLL(p);
  if (!P) return null;
  if (list.length === 1) {
    return { s: 0, dist: distance(P, list[0]), side: 0, index: 0, nearest: list[0] };
  }
  const c = cum || cumulative(list);
  let best = null;
  for (let i = 0; i < list.length - 1; i++) {
    const seg = projectToSegment(P, list[i], list[i + 1]);
    if (!seg) continue;
    const segLen = c[i + 1] - c[i];
    const item = {
      s: c[i] + segLen * seg.t,
      dist: seg.dist,
      side: seg.side,
      index: i,
      nearest: seg.point
    };
    if (!best || item.dist < best.dist) best = item;
  }
  return best;
}

// Douglas-Peucker 简化，epsilon 单位米
function simplify(points, epsilonM) {
  const list = (points || []).map(toLL).filter(Boolean);
  if (list.length <= 2) return list.slice();
  const eps = epsilonM == null ? 15 : epsilonM;
  const keep = new Array(list.length).fill(false);
  keep[0] = true;
  keep[list.length - 1] = true;

  const stack = [[0, list.length - 1]];
  while (stack.length) {
    const pair = stack.pop();
    const first = pair[0];
    const last = pair[1];
    let maxDist = -1;
    let maxIdx = -1;
    for (let i = first + 1; i < last; i++) {
      const seg = projectToSegment(list[i], list[first], list[last]);
      const d = seg ? seg.dist : 0;
      if (d > maxDist) {
        maxDist = d;
        maxIdx = i;
      }
    }
    if (maxDist > eps && maxIdx > 0) {
      keep[maxIdx] = true;
      stack.push([first, maxIdx]);
      stack.push([maxIdx, last]);
    }
  }

  const out = [];
  for (let i = 0; i < list.length; i++) if (keep[i]) out.push(list[i]);
  return out;
}

// 转向角：a→b→c 的方向改变量（0–180）
function turnAngle(a, b, c) {
  return Math.abs(angleDiff(bearing(b, c), bearing(a, b)));
}

// 0.01° 网格索引（约 1.1km），knn 用环扩展，避免全量遍历
function GeoIndex(cellDeg) {
  this.cell = cellDeg || 0.01;
  this.grid = {};
  this.count = 0;
}

GeoIndex.prototype.keyOf = function (p) {
  return Math.floor(p.lng / this.cell) + "|" + Math.floor(p.lat / this.cell);
};

GeoIndex.prototype.add = function (point, item) {
  const p = toLL(point);
  if (!p) return this;
  const k = this.keyOf(p);
  if (!this.grid[k]) this.grid[k] = [];
  this.grid[k].push({ point: p, item: item });
  this.count++;
  return this;
};

GeoIndex.prototype.knn = function (point, k, radiusM) {
  const p = toLL(point);
  if (!p) return [];
  const want = k || 1;
  const maxR = radiusM == null ? 50000 : radiusM;
  const cellM = this.cell * METERS_PER_DEG_LAT;
  const maxRing = Math.max(0, Math.ceil(maxR / cellM));
  const ci = Math.floor(p.lng / this.cell);
  const cj = Math.floor(p.lat / this.cell);
  const found = [];

  const scanCell = (i, j) => {
    const bucket = this.grid[i + "|" + j];
    if (!bucket) return;
    bucket.forEach((x) => {
      const d = distance(p, x.point);
      if (d > maxR) return;
      found.push({ point: x.point, item: x.item, distance: d });
    });
  };

  // 先扫中心格，再逐环扩展
  scanCell(ci, cj);
  for (let ring = 1; ring <= maxRing; ring++) {
    for (let i = ci - ring; i <= ci + ring; i++) {
      for (let j = cj - ring; j <= cj + ring; j++) {
        const onRing = Math.abs(i - ci) === ring || Math.abs(j - cj) === ring;
        if (onRing) scanCell(i, j);
      }
    }
    if (found.length >= want) {
      found.sort((a, b) => a.distance - b.distance);
      // 当前第 want 近的点已落在本环内，继续扩环也不会更近
      if (found[want - 1].distance <= ring * cellM) break;
    }
  }
  found.sort((a, b) => a.distance - b.distance);
  return found.slice(0, want);
};

// 定位稳健化：过滤精度差的样本，取中位数
function medianPoint(samples, maxAccuracy) {
  const acc = maxAccuracy == null ? 200 : maxAccuracy;
  const list = (samples || [])
    .map((s) => {
      const p = toLL(s);
      if (!p) return null;
      p.accuracy = s && s.accuracy != null ? +s.accuracy : null;
      return p;
    })
    .filter((s) => s && (s.accuracy == null || s.accuracy <= acc));
  if (!list.length) return null;
  const lngs = list.map((s) => s.lng).sort((a, b) => a - b);
  const lats = list.map((s) => s.lat).sort((a, b) => a - b);
  const mid = (arr) => arr[Math.floor(arr.length / 2)];
  return {
    lng: mid(lngs),
    lat: mid(lats),
    count: list.length,
    low: list.length < 2,
    accuracy: list.reduce((m, s) => Math.max(m, s.accuracy || 0), 0)
  };
}

const LUOYANG_BOX = { minLng: 111.0, maxLng: 113.0, minLat: 33.5, maxLat: 35.2 };

function inBox(p, box) {
  const q = toLL(p);
  const b = box || LUOYANG_BOX;
  if (!q) return false;
  return q.lng >= b.minLng && q.lng <= b.maxLng && q.lat >= b.minLat && q.lat <= b.maxLat;
}

// 八方位中文
const COMPASS_8 = ["北", "东北", "东", "东南", "南", "西南", "西", "西北"];

function compass(deg) {
  const d = ((deg % 360) + 360) % 360;
  return COMPASS_8[Math.round(d / 45) % 8];
}

module.exports = {
  R,
  clamp,
  toLL,
  distance,
  bearing,
  angleDiff,
  offset,
  bbox,
  mercatorZoom,
  cumulative,
  pathLength,
  pointAt,
  projectToSegment,
  projectToPath,
  simplify,
  turnAngle,
  GeoIndex,
  medianPoint,
  inBox,
  LUOYANG_BOX,
  compass
};
