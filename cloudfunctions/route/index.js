/**
 * 云函数 route —— 代理高德「路径规划」，为舆图取真实道路折线。
 *
 * key 放云函数环境变量 AMAP_KEY，不进小程序包、也不进仓库，所有用户共享。
 * 入参：{ legs: [{ o:{longitude,latitude}, d:{...}, mode:"walking"|"driving" }] }
 * 出参：{ paths: [{ points, roads, distance, duration } | null], error? }
 * 说明：逐段串行 + 150ms 间隔，避开高德 QPS 限制；整体 15 秒预算，
 *       超预算返回已完成的部分（部分结果也比没有强）。
 */
const https = require("https");

const HOST = "restapi.amap.com";
const GAP = 150;
const LEG_TIMEOUT = 3000;
const BUDGET = 15000;

function getJson(path) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      resolve(v);
    };
    const req = https.get({ host: HOST, path, timeout: LEG_TIMEOUT }, (res) => {
      let buf = "";
      res.on("data", (c) => { buf += c; });
      res.on("end", () => {
        try { finish(JSON.parse(buf)); } catch (e) { finish(null); }
      });
    });
    req.on("error", () => finish(null));
    req.on("timeout", () => { req.destroy(); finish(null); });
  });
}

function num(v) {
  const n = parseFloat(v);
  return isFinite(n) ? n : 0;
}

function roadsFromSteps(steps) {
  const out = [];
  let s = 0;
  let cur = null;
  (steps || []).forEach((st) => {
    const d = num(st && st.distance);
    const name = String((st && st.road) || "").trim();
    if (!name) { cur = null; s += d; return; }
    if (cur && cur.road === name && Math.abs(cur.s1 - s) < 1) { cur.s1 = s + d; }
    else { cur = { road: name, s0: s, s1: s + d }; out.push(cur); }
    s += d;
  });
  return out.filter((r) => r.s1 > r.s0);
}

// 与小程序端 utils/path.js 的 parseRoute 保持同一结构，端上可直接复用
function parseRoute(j) {
  const path = j && j.route && j.route.paths && j.route.paths[0];
  if (!path || !Array.isArray(path.steps)) return null;
  const points = [];
  path.steps.forEach((step) => {
    String(step.polyline || "").split(";").forEach((seg) => {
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

exports.main = async (event) => {
  const key = process.env.AMAP_KEY || "";
  if (!key) return { paths: [], error: "AMAP_KEY 未配置（云函数环境变量）" };

  const legs = Array.isArray(event && event.legs) ? event.legs.slice(0, 20) : [];
  if (!legs.length) return { paths: [], error: "legs 为空" };

  const paths = new Array(legs.length).fill(null);
  const deadline = Date.now() + BUDGET;

  for (let i = 0; i < legs.length; i++) {
    if (Date.now() > deadline) break;
    const leg = legs[i] || {};
    const o = leg.o || {};
    const d = leg.d || {};
    if (!isFinite(+o.longitude) || !isFinite(+o.latitude) || !isFinite(+d.longitude) || !isFinite(+d.latitude)) continue;
    const mode = leg.mode === "driving" ? "driving" : "walking";
    const qs =
      "key=" + encodeURIComponent(key) +
      "&origin=" + (+o.longitude) + "," + (+o.latitude) +
      "&destination=" + (+d.longitude) + "," + (+d.latitude) +
      (mode === "driving" ? "&strategy=2" : "");
    const j = await getJson("/v3/direction/" + mode + "?" + qs);
    if (j && j.status === "1") paths[i] = parseRoute(j);
    if (i < legs.length - 1) await sleep(GAP);
  }

  return { paths };
};
