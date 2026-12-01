/**
 * path.js —— 调高德路径规划 API 取沿真实道路的折线，供地图画线与沿路采样。
 * 自带本地缓存（wx.setStorageSync）：同一段路 7 天内不重复请求，省流量省配额。
 * 网络函数为回调风格；批量请求带 12 秒总超时兜底，部分结果也比没有强。
 */
const config = require("./config");


const CACHE_KEY = "route_path_v3"; // v3=数据格式版本：改缓存结构须升版本号，避免读到旧格式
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

function getCachedPaths(legs) {
  const list = legs || [];
  const cache = readCache();
  const now = Date.now();
  return list.map((leg) => cachedOf(leg, cache, now));
}

const CLOUD_TIMEOUT = 9000;

function cloudOn() {
  return !!(config.useCloud && config.routeFnName && hasWx() && wx.cloud && wx.cloud.callFunction);
}

// 一次调用取回所有未命中段；返回 null = 云不可用，调用方退回本地直连
function fetchLegsCloud(queue, cb) {
  let settled = false;
  const finish = (v) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    cb(v);
  };
  const timer = setTimeout(() => finish(null), CLOUD_TIMEOUT);
  wx.cloud.callFunction({
    name: config.routeFnName,
    data: { legs: queue.map((it) => ({ o: it.leg.o, d: it.leg.d, mode: it.mode })) },
    success: (r) => {
      const paths = r && r.result && r.result.paths;
      finish(Array.isArray(paths) && paths.length === queue.length ? paths : null);
    },
    fail: () => finish(null)
  });
}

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

  // 本地直连兜底：需要 config.local.js 里的 amapKey（仅开发调试，正式包里没有）
  const direct = () => {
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
  };

  // 云函数代理优先：密钥在云端环境变量，所有用户共享且包内不外泄
  if (cloudOn()) {
    fetchLegsCloud(queue, (paths) => {
      if (!paths) return direct();
      queue.forEach((item, q) => {
        const detail = paths[q];
        if (!detail || !Array.isArray(detail.points) || detail.points.length < 2) return;
        out[item.i] = detail;
        cache[keyOf(item.leg.o, item.leg.d, item.mode)] = {
          at: now,
          points: detail.points,
          roads: Array.isArray(detail.roads) ? detail.roads : [],
          distance: num(detail.distance),
          duration: num(detail.duration)
        };
        dirty = true;
      });
      finish();
    });
    return;
  }
  direct();
}

function routePaths(legs, cb) {
  routeDetails(legs, (list) => {
    cb(list.map((d) => (d && d.points ? d.points : null)));
  });
}

module.exports = { routePaths, routeDetails, getCachedPaths, roadsFromSteps };
