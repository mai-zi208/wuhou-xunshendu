// 空间感知 POC：一个起点 → 视野终点 → 路网路径 → 沿线扫描 → L0 简报 + 两张静态图。
// 用法：
//   node tools/spatial-poc.js
//   node tools/spatial-poc.js --start=112.47,34.66 --budget=180 --mode=walking --themes=武周人文
//   node tools/spatial-poc.js --start=112.47,34.66 --mode=driving --round=1
// 输出：tools/tmp/spatial-poc/brief.txt、overview.png、near.png

const fs = require("fs/promises");
const nodePath = require("path");
const geo = require("../miniprogram/utils/geo");
const spatial = require("../miniprogram/utils/spatial");

const AMAP = "https://restapi.amap.com/v3";
const OUT_DEFAULT = nodePath.join(__dirname, "tmp", "spatial-poc");
const GAP = 220; // 高德请求间隔，避免 QPS 超限

function arg(name, def) {
  const hit = process.argv.find((a) => a.indexOf("--" + name + "=") === 0);
  return hit ? hit.slice(name.length + 3) : def;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function amapKey() {
  if (process.env.AMAP_KEY) return process.env.AMAP_KEY;
  try {
    return require("../miniprogram/utils/config").amapKey || "";
  } catch (e) {
    return "";
  }
}

async function getJson(url, tries) {
  const max = tries || 2;
  let last = null;
  for (let i = 0; i < max; i++) {
    const res = await fetch(url);
    const text = await res.text();
    try {
      const j = JSON.parse(text);
      if (String(j.status) === "1") return j;
      last = new Error((j.info || "amap error") + " " + (j.infocode || ""));
      if (String(j.infocode) === "10021") {
        await sleep(800);
        continue;
      }
      throw last;
    } catch (e) {
      if (e === last) throw e;
      last = new Error("非 JSON 返回: " + text.slice(0, 120));
      await sleep(500);
    }
  }
  throw last || new Error("amap request failed");
}

async function getImage(url, file, tries) {
  const max = tries || 2;
  let last = null;
  for (let i = 0; i < max; i++) {
    const res = await fetch(url);
    const buf = Buffer.from(await res.arrayBuffer());
    const type = String(res.headers.get("content-type") || "");
    if (type.indexOf("image/") === 0) {
      await fs.writeFile(file, buf);
      return true;
    }
    const text = buf.toString("utf8");
    last = new Error(text.slice(0, 160));
    if (text.indexOf("10021") >= 0) {
      await sleep(900);
      continue;
    }
    break;
  }
  throw last || new Error("static map failed");
}

function parseRoute(j) {
  const p = j && j.route && j.route.paths && j.route.paths[0];
  if (!p || !Array.isArray(p.steps)) return null;
  const points = [];
  p.steps.forEach((st) => {
    String(st.polyline || "")
      .split(";")
      .forEach((seg) => {
        const a = seg.split(",");
        const lng = parseFloat(a[0]);
        const lat = parseFloat(a[1]);
        if (!isFinite(lng) || !isFinite(lat)) return;
        const last = points[points.length - 1];
        if (last && last.lng === lng && last.lat === lat) return;
        points.push({ lng: lng, lat: lat });
      });
  });
  return {
    points: points,
    steps: p.steps,
    distance: parseFloat(p.distance) || 0,
    duration: parseFloat(p.duration) || 0
  };
}

async function around(center, radius, page, key) {
  const url =
    AMAP + "/place/around?key=" + key +
    "&location=" + center.lng.toFixed(6) + "," + center.lat.toFixed(6) +
    "&radius=" + Math.round(radius) +
    "&types=110000|140000&offset=25&page=" + page +
    "&extensions=all&sortrule=distance";
  const j = await getJson(url);
  return (j.pois || [])
    .map((p) => {
      const a = String(p.location || "").split(",");
      const lng = parseFloat(a[0]);
      const lat = parseFloat(a[1]);
      if (!isFinite(lng) || !isFinite(lat)) return null;
      return {
        name: p.name,
        type: p.type || "",
        address: p.address || "",
        lng: lng,
        lat: lat,
        rating: p.biz_ext ? p.biz_ext.rating : null
      };
    })
    .filter(Boolean);
}

async function scanPath(pathInfo, key) {
  const params = spatial.scanParams(pathInfo.length);
  const margin = Math.min(150, pathInfo.length * 0.1);
  const span = Math.max(0, pathInfo.length - margin * 2);
  const samples = [];
  for (let i = 0; i < params.n; i++) {
    const s = margin + ((i + 0.5) * span) / params.n;
    const at = geo.pointAt(pathInfo.points, pathInfo.cum, s);
    if (!at) continue;
    // 短路线去重，避免同一位置重复请求
    if (samples.some((x) => geo.distance(x.point, at.point) < 120)) continue;
    samples.push({ s: s, point: at.point });
  }
  console.log("[scan] 采样 " + samples.length + " 次，半径 " + Math.round(params.radius) + "m");

  const out = [];
  for (let i = 0; i < samples.length; i++) {
    try {
      const list = await around(samples[i].point, params.radius, 1, key);
      out.push.apply(out, list);
    } catch (e) {
      console.warn("[scan] 第 " + (i + 1) + " 次失败:", e.message);
    }
    await sleep(GAP);
  }
  return out;
}

function capPoints(list, max) {
  if (list.length <= max) return list.slice();
  const out = [];
  const step = (list.length - 1) / (max - 1);
  for (let i = 0; i < max; i++) out.push(list[Math.round(i * step)]);
  return out;
}

function hashStr(s) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

function staticUrl(o, key) {
  const scale = o.scale || 1;
  const markers =
    "large,0x8C1F28,S:" + o.start.lng.toFixed(6) + "," + o.start.lat.toFixed(6) +
    (o.end ? "|large,0x2F4F4F,E:" + o.end.lng.toFixed(6) + "," + o.end.lat.toFixed(6) : "");
  const pts = capPoints(o.points || [], 60);
  const pathStr = pts.map((p) => p.lng.toFixed(6) + "," + p.lat.toFixed(6)).join(";");
  const pathParam = pathStr ? "&paths=4,0x8C1F28,0.9,,:" + pathStr : "";
  // 高德静态图 CDN 会把 location/zoom/size 相同的请求缓存成同一张图，
  // 加上覆盖物指纹做 cache-buster，避免 marker/paths 被缓存丢掉。
  const stamp = hashStr(markers + "|" + pathStr + "|" + o.zoom + "|" + o.size + "|" + scale);
  return (
    AMAP + "/staticmap?key=" + key +
    "&location=" + o.center.lng.toFixed(6) + "," + o.center.lat.toFixed(6) +
    "&zoom=" + o.zoom + "&size=" + o.size + "&scale=" + scale +
    "&markers=" + markers + pathParam + "&_t=" + stamp
  );
}

async function main() {
  const key = amapKey();
  if (!key) {
    console.error("缺少高德 key：设置 AMAP_KEY 或检查 miniprogram/utils/config.js");
    process.exit(1);
  }

  const startArg = arg("start", "112.4700,34.6600").split(",");
  const start = geo.toLL([parseFloat(startArg[0]), parseFloat(startArg[1])]);
  const budget = parseFloat(arg("budget", "180")) || 180;
  const mode = arg("mode", "walking") === "driving" ? "driving" : "walking";
  const roundTrip = arg("round", "0") === "1";
  const themes = arg("themes", "武周人文").split(",").filter(Boolean);
  const outDir = nodePath.resolve(process.cwd(), arg("out", OUT_DEFAULT));

  await fs.mkdir(outDir, { recursive: true });
  console.log("[cfg] 起点 " + start.lng + "," + start.lat + " 预算 " + budget + "min " + mode + (roundTrip ? " 往返" : ""));

  // 1) 先用基础景点估 D_max
  const first = spatial.pickViewEnd(start, { budgetMin: budget, mode: mode, themes: themes, roundTrip: roundTrip });
  const dmax = first ? first.dmax : Math.min(8000, budget * 72 * 0.7);

  // 2) 拉周边候选，再算一次视野终点
  const extra = [];
  for (let page = 1; page <= 2; page++) {
    try {
      const list = await around(start, dmax, page, key);
      extra.push.apply(extra, list);
    } catch (e) {
      console.warn("[end] 周边候选第 " + page + " 页失败:", e.message);
    }
    await sleep(GAP);
  }
  const end = spatial.pickViewEnd(start, {
    budgetMin: budget,
    mode: mode,
    themes: themes,
    roundTrip: roundTrip,
    candidates: extra
  }) || {
    point: geo.offset(start, Math.min(2000, dmax), 45),
    bearing: 45,
    distance: Math.min(2000, dmax),
    fallback: true,
    snapped: null,
    candidateCount: 0
  };
  console.log(
    "[end] " + end.point.lng.toFixed(5) + "," + end.point.lat.toFixed(5) +
    " 方位" + Math.round(end.bearing) + " 距离" + Math.round(end.distance) + "m" +
    (end.fallback ? " 退化" : "") +
    (end.snapped ? " 吸附=" + end.snapped.name : "") +
    " 候选=" + end.candidateCount
  );

  // 3) 路径规划；失败退回直线
  let route = null;
  try {
    const url =
      AMAP + "/direction/" + mode + "?key=" + key +
      "&origin=" + start.lng.toFixed(6) + "," + start.lat.toFixed(6) +
      "&destination=" + end.point.lng.toFixed(6) + "," + end.point.lat.toFixed(6) +
      (mode === "driving" ? "&strategy=2" : "");
    route = parseRoute(await getJson(url));
  } catch (e) {
    console.warn("[route] 规划失败，退回直线:", e.message);
  }
  const pathInfo = spatial.buildPath(
    route && route.points.length > 1 ? route.points : [start, end.point]
  );
  const roadSegments = route ? spatial.roadsFromSteps(route.steps) : [];
  console.log(
    "[route] " + mode + " " + Math.round(pathInfo.length) + "m " +
    Math.round((route && route.duration) || pathInfo.length / 72) + "s 道路段 " + roadSegments.length
  );
  await sleep(GAP);

  // 4) 沿线扫描
  let pois = [];
  try {
    pois = await scanPath(pathInfo, key);
  } catch (e) {
    console.warn("[scan] 失败:", e.message);
  }

  // 5) 简报
  const brief = spatial.buildBrief({
    start: start,
    end: end,
    mode: mode,
    durationMin: route ? route.duration / 60 : null,
    path: pathInfo,
    roadSegments: roadSegments,
    pois: spatial.baseCandidates().concat(spatial.normalizeCandidates(pois)),
    circleRadiusM: spatial.startCircleRadius(pathInfo.length),
    scanRadiusM: spatial.scanParams(pathInfo.length).radius
  });
  const briefFile = nodePath.join(outDir, "brief.txt");
  await fs.writeFile(briefFile, brief, "utf8");

  console.log("\n===== 空间简报 =====");
  console.log(brief);
  console.log("====================\n");

  // 6) 两张静态图：近景 250m + 起点周边 500m
  const overviewUrl = staticUrl({
    start: start,
    end: end.point,
    points: pathInfo.points,
    center: start,
    // 第二张不再做整条路线的 2km 概览，改成起点周边 500m 的局部图
    zoom: 17,
    size: "512*512",
    scale: 1
  }, key);
  const nearUrl = staticUrl({
    start: start,
    end: end.point,
    points: pathInfo.points,
    center: start,
    zoom: 17,
    size: "256*256",
    scale: 2
  }, key);

  const files = [briefFile];
  try {
    await getImage(overviewUrl, nodePath.join(outDir, "overview.png"));
    files.push(nodePath.join(outDir, "overview.png"));
  } catch (e) {
    console.warn("[map] 500m 图失败:", e.message);
  }
  await sleep(GAP);
  try {
    await getImage(nearUrl, nodePath.join(outDir, "near.png"));
    files.push(nodePath.join(outDir, "near.png"));
  } catch (e) {
    console.warn("[map] 近景图失败:", e.message);
  }

  console.log("[out] 已保存：");
  files.forEach((f) => console.log("  " + f));
}

main().catch((e) => {
  console.error("[fatal]", e && e.stack ? e.stack : e);
  process.exit(1);
});
