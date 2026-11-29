// 路网路径：调用高德步行/驾车路径规划，把两点直连换成沿路折线。
// 只做几何取点，失败返回 null，由调用方退回直连；结果按路段缓存 7 天。
const config = require("./config");

const CACHE_KEY = "route_path_v1";
const TTL = 7 * 24 * 3600 * 1000;
const TIMEOUT = 3000;
const OVERALL = 4000;

function readCache() {
  try {
    const c = wx.getStorageSync(CACHE_KEY);
    return c && typeof c === "object" ? c : {};
  } catch (e) {
    return {};
  }
}

function writeCache(c) {
  try {
    wx.setStorageSync(CACHE_KEY, c);
  } catch (e) {}
}

function keyOf(o, d, mode) {
  return [o.longitude.toFixed(4), o.latitude.toFixed(4), d.longitude.toFixed(4), d.latitude.toFixed(4), mode].join("|");
}

// 把高德 steps[].polyline（"lng,lat;lng,lat"）拼成一条折线
function parsePolyline(j) {
  const path = j && j.route && j.route.paths && j.route.paths[0];
  if (!path || !Array.isArray(path.steps)) return null;
  const pts = [];
  path.steps.forEach((step) => {
    String(step.polyline || "")
      .split(";")
      .forEach((seg) => {
        const p = seg.split(",");
        const lng = parseFloat(p[0]);
        const lat = parseFloat(p[1]);
        if (!isFinite(lng) || !isFinite(lat)) return;
        const last = pts[pts.length - 1];
        if (last && last.longitude === lng && last.latitude === lat) return;
        pts.push({ longitude: lng, latitude: lat });
      });
  });
  return pts.length >= 2 ? pts : null;
}

function fetchLeg(o, d, mode, cb) {
  if (!config.amapKey || !wx.request) return cb(null);
  wx.request({
    url: "https://restapi.amap.com/v3/direction/" + mode,
    method: "GET",
    timeout: TIMEOUT,
    data: {
      key: config.amapKey,
      origin: o.longitude + "," + o.latitude,
      destination: d.longitude + "," + d.latitude
    },
    success(res) {
      const j = res && res.data;
      if (!j || j.status !== "1") {
        console.warn("[path] amap", mode, (j && (j.info || j.infocode)) || "bad response");
        return cb(null);
      }
      cb(parsePolyline(j));
    },
    fail() {
      cb(null);
    }
  });
}

// legs: [{ o:{longitude,latitude}, d:{...}, mode:"walking"|"driving" }]
// cb(paths) —— 与 legs 等长，无法取到路径的位置为 null
function routePaths(legs, cb) {
  const list = legs || [];
  const out = [];
  for (let i = 0; i < list.length; i++) out.push(null);
  if (!list.length) return cb(out);

  const cache = readCache();
  const now = Date.now();
  let left = 0;
  let dirty = false;
  let finished = false;

  const finish = () => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    if (dirty) writeCache(cache);
    cb(out);
  };
  const timer = setTimeout(finish, OVERALL);
  const step = () => {
    if (--left <= 0) finish();
  };

  // 先把缺失的路段全部登记，再并发请求，避免同步回调导致提前结束
  const pending = [];
  list.forEach((leg, i) => {
    if (!leg || !leg.o || !leg.d) return;
    const mode = leg.mode === "driving" ? "driving" : "walking";
    const k = keyOf(leg.o, leg.d, mode);
    const hit = cache[k];
    if (hit && now - hit.at < TTL && Array.isArray(hit.points)) {
      out[i] = hit.points;
      return;
    }
    pending.push({ leg: leg, i: i, mode: mode, key: k });
  });

  left = pending.length;
  if (!left) return finish();

  pending.forEach((item) => {
    fetchLeg(item.leg.o, item.leg.d, item.mode, (pts) => {
      if (pts) {
        out[item.i] = pts;
        cache[item.key] = { at: now, points: pts };
        dirty = true;
      }
      step();
    });
  });
}

module.exports = { routePaths };
