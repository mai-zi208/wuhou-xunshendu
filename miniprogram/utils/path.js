// 路网路径：调用高德步行/驾车路径规划，把两点直连换成沿路折线。
// 输出折线 + 道路段 + 距离/时长；失败返回 null，由调用方退回直连；按路段缓存 7 天。
const config = require("./config");

const CACHE_KEY = "route_path_v3";
const TTL = 7 * 24 * 3600 * 1000;
const TIMEOUT = 5000;
const OVERALL = 12000;
const REQUEST_GAP = 150;

function hasWx() {
  return typeof wx !== "undefined";
}

function readCache() {
  if (!hasWx() || !wx.getStorageSync) return {};
  try {
    const c = wx.getStorageSync(CACHE_KEY);
    return c && typeof c === "object" ? c : {};
  } catch (e) {
    return {};
  }
}

function writeCache(c) {
  if (!hasWx() || !wx.setStorageSync) return;
  try {
    wx.setStorageSync(CACHE_KEY, c);
  } catch (e) {}
}

function num(v) {
  const n = parseFloat(v);
  return isFinite(n) ? n : 0;
}

function keyOf(o, d, mode) {
  return [num(o.longitude).toFixed(4), num(o.latitude).toFixed(4), num(d.longitude).toFixed(4), num(d.latitude).toFixed(4), mode].join("|");
}

// 高德 steps[] → 道路段 [{road,s0,s1}]，按 step.distance 累积
function roadsFromSteps(steps) {
  const out = [];
  let s = 0;
  let cur = null;
  (steps || []).forEach((st) => {
    const d = num(st && st.distance);
    const name = String((st && st.road) || "").trim();
    if (!name) {
      cur = null;
      s += d;
      return;
    }
    if (cur && cur.road === name && Math.abs(cur.s1 - s) < 1) {
      cur.s1 = s + d;
    } else {
      cur = { road: name, s0: s, s1: s + d };
      out.push(cur);
    }
    s += d;
  });
  return out.filter((r) => r.s1 > r.s0);
}

// 高德路径规划返回 → {points, roads, distance, duration}
function parseRoute(j) {
  const path = j && j.route && j.route.paths && j.route.paths[0];
  if (!path || !Array.isArray(path.steps)) return null;

  const points = [];
  path.steps.forEach((step) => {
    String(step.polyline || "")
      .split(";")
      .forEach((seg) => {
        const p = seg.split(",");
        const lng = parseFloat(p[0]);
        const lat = parseFloat(p[1]);
        if (!isFinite(lng) || !isFinite(lat)) return;
        const last = points[points.length - 1];
        if (last && last.longitude === lng && last.latitude === lat) return;
        points.push({ longitude: lng, latitude: lat });
      });
  });
  if (points.length < 2) return null;

  return {
    points: points,
    roads: roadsFromSteps(path.steps),
    distance: num(path.distance),
    duration: num(path.duration)
  };
}

function fetchLeg(o, d, mode, cb) {
  if (!config.amapKey || !hasWx() || !wx.request) return cb(null);
  wx.request({
    url: "https://restapi.amap.com/v3/direction/" + mode,
    method: "GET",
    timeout: TIMEOUT,
    data: (() => {
      const data = {
        key: config.amapKey,
        origin: num(o.longitude) + "," + num(o.latitude),
        destination: num(d.longitude) + "," + num(d.latitude)
      };
      // 驾车默认是速度优先，会绕出比最短距离更长的线；改为距离优先
      if (mode === "driving") data.strategy = 2;
      return data;
    })(),
    success(res) {
      const j = res && res.data;
      if (!j || j.status !== "1") {
        console.warn("[path] amap", mode, (j && (j.info || j.infocode)) || "bad response");
        return cb(null);
      }
      cb(parseRoute(j));
    },
    fail() {
      cb(null);
    }
  });
}

function cachedOf(leg, cache, now) {
  if (!leg || !leg.o || !leg.d) return null;
  const mode = leg.mode === "driving" ? "driving" : "walking";
  const hit = cache[keyOf(leg.o, leg.d, mode)];
  if (!hit || now - hit.at >= TTL || !Array.isArray(hit.points)) return null;
  return {
    points: hit.points,
    roads: Array.isArray(hit.roads) ? hit.roads : [],
    distance: num(hit.distance),
    duration: num(hit.duration)
  };
}

// 同步读缓存，不发起请求；供规划阶段判断是否已有路网
function getCachedPaths(legs) {
  const list = legs || [];
  const cache = readCache();
  const now = Date.now();
  return list.map((leg) => cachedOf(leg, cache, now));
}

// legs: [{ o:{longitude,latitude}, d:{...}, mode:"walking"|"driving" }]
// cb(details) —— 与 legs 等长；无法取到的位置为 null
function routeDetails(legs, cb) {
  const list = legs || [];
  const out = [];
  for (let i = 0; i < list.length; i++) out.push(null);
  if (!list.length) return cb(out);

  const cache = readCache();
  const now = Date.now();
  let dirty = false;
  let finished = false;
  let pending = 0;

  const finish = () => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    if (dirty) writeCache(cache);
    cb(out);
  };
  const timer = setTimeout(finish, OVERALL);

  const queue = [];
  list.forEach((leg, i) => {
    if (!leg || !leg.o || !leg.d) return;
    const hit = cachedOf(leg, cache, now);
    if (hit) {
      out[i] = hit;
      return;
    }
    queue.push({ leg: leg, i: i, mode: leg.mode === "driving" ? "driving" : "walking" });
  });

  pending = queue.length;
  if (!pending) return finish();

  let nextAt = 0;
  queue.forEach((item) => {
    const now = Date.now();
    const wait = Math.max(0, nextAt - now);
    nextAt = Math.max(now, nextAt) + REQUEST_GAP;
    setTimeout(() => {
      if (finished) return;
      fetchLeg(item.leg.o, item.leg.d, item.mode, (detail) => {
        if (detail) {
          out[item.i] = detail;
          const k = keyOf(item.leg.o, item.leg.d, item.mode);
          cache[k] = {
            at: now,
            points: detail.points,
            roads: detail.roads,
            distance: detail.distance,
            duration: detail.duration
          };
          dirty = true;
        }
        if (--pending <= 0) finish();
      });
    }, wait);
  });
}

// 兼容舆图：只取折线
function routePaths(legs, cb) {
  routeDetails(legs, (list) => {
    cb(list.map((d) => (d && d.points ? d.points : null)));
  });
}

module.exports = { routePaths, routeDetails, getCachedPaths, roadsFromSteps };
