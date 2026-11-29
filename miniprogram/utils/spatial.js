// 空间表示：视野终点、沿线取名、左右判定、道路段与 L0 文本简报。
// 纯函数，不依赖 wx；候选 POI 由调用方传入，基础景点取自本地数据。
// 坐标统一 GCJ-02，点位统一 {lng,lat}。

const geo = require("./geo");
const coords = require("./coords");
const spotsData = require("../data/spots");

const CITY_CENTER = { lng: 112.454, lat: 34.6197 };
const EARTH_D2R = Math.PI / 180;
// 外部周边 POI 的价值折减：基础景点是精校数据，应主导方向
const EXTRA_WEIGHT = 0.6;

// 地标硬过滤：与 explore.js 同口径，避免学校、公司、停车场进入简报
const BAD_NAME = /(停车场|停车库|售票|检票|游客中心|游客服务|服务中心|公共厕所|卫生间|派出所|警务室|银行|ATM|小区|公寓|酒店|宾馆|饭店|餐厅|食堂|超市|便利店|药店|医院|诊所|学校|小学|中学|大学|幼儿园|培训|教育|公司|大厦|写字楼|办公|报社|电视台|广播|彩票|营业厅|加油站|充电站|快递|菜鸟|驿站|理发|洗衣|公园|游园|广场|体育|汉服|妆造|跟拍|旅拍|摄影|租赁|市集|茶馆|咖啡|奶茶|酒吧|民宿|客栈|小卖部|商店|商铺|展厅|剧场|体验馆|剧本|密室|文创|纪念品|特产|服饰|服装|美妆|美容|美发|按摩|足浴|养生|酒楼|小吃|美食|雕像|祈福|廊|店|铺)/;
const ROAD_NAME = /((路|街|巷|大道|胡同|弄)(\d+号)?$|号院|市场|商场|门店|商铺)/;
const KEEP_TYPE = /(风景名胜|博物馆|展览馆|美术馆|纪念馆|寺庙道观|古迹遗址|纪念地|文物古迹|教堂|石窟)/;
// 外部候选还须像“地标”：带寺/庙/塔/遗址/博物馆等后缀，挡掉诗意的店名
const LANDMARK_NAME = /(寺|庙|塔|阁|楼|宫|城|门|关|桥|祠|陵|墓|遗址|博物馆|纪念馆|美术馆|展览馆|展示馆|艺术馆|故居|会馆|教堂|石窟|书院|府|宅|坊|街|园|苑|亭|台|坛|观|庵|窟|碑|衙|渡|驿|码头|牌坊|泉|湖|山|峰|谷|洞|潭|瀑|溪)/;
const BAD_TYPE = /(政府机构及社会团体|交通设施服务|公司企业|金融保险|医疗保健|商务住宅|生活服务|购物服务|餐饮服务|住宿服务|汽车服务|摩托车服务|公园广场|体育休闲服务)/;

// 主题关键词：用于视野终点与选点的主题匹配
const THEME_KEYS = {
  武周人文: ["唐", "武则天", "宫殿", "遗址", "石窟", "寺庙", "佛教", "古城", "会馆"],
  文明探源: ["遗址", "考古", "博物馆", "夏", "商", "周", "汉", "魏", "故城"],
  夜游: ["夜", "街区", "古城", "灯光", "夜市", "十字街"],
  亲子: ["博物馆", "自然", "公园", "园林", "动物", "植物"],
  美食打卡: ["街区", "夜市", "美食", "小吃", "汤"]
};

function textOf(p) {
  if (!p) return "";
  const parts = [
    p.name,
    p.category,
    p.type,
    p.address,
    Array.isArray(p.aliases) ? p.aliases.join(" ") : p.aliases,
    Array.isArray(p.recommended_for) ? p.recommended_for.join(" ") : p.recommended_for,
    Array.isArray(p.heritage_level) ? p.heritage_level.join(" ") : p.heritage_level
  ];
  return parts.filter(Boolean).join(" ");
}

// 文保等级：世界遗产/国保 1.0，省保 0.8，市保 0.6，未知 0.3
function levelOf(p) {
  if (!p) return 0.3;
  if (p.level != null && isFinite(p.level)) return geo.clamp(+p.level, 0, 1);
  const text = textOf(p);
  if (/世界文化|世界遗产|全国重点|国家重点|国家级文物/.test(text)) return 1.0;
  if (/省级文物|省保|省级/.test(text)) return 0.8;
  if (/市级文物|市保|市级/.test(text)) return 0.6;
  return 0.3;
}

// 评分归一到 0–1；缺失取 0.5
function ratingOf(p) {
  if (!p) return 0.5;
  let v = p.rating;
  if (v == null && p.biz_ext) v = p.biz_ext.rating;
  const n = parseFloat(v);
  if (!isFinite(n) || n <= 0) return 0.5;
  return geo.clamp(n > 1 ? n / 5 : n, 0, 1);
}

// 主题匹配：命中主题数 / 主题总数；无主题时中性 0.5
function themeScore(p, themes) {
  const list = themes || [];
  if (!list.length) return 0.5;
  const text = textOf(p);
  let hit = 0;
  list.forEach((t) => {
    const keys = THEME_KEYS[t] || [t];
    if (keys.some((k) => k && text.indexOf(k) >= 0)) hit++;
  });
  return hit / list.length;
}

// POI 价值：0.5 文保 + 0.3 评分 + 0.2 主题
function poiValue(p, themes) {
  return geo.clamp(0.5 * levelOf(p) + 0.3 * ratingOf(p) + 0.2 * themeScore(p, themes), 0, 1);
}

// 42 个基础景点 → 候选；无坐标的跳过
function baseCandidates() {
  const out = [];
  (spotsData.spots || []).forEach((s) => {
    const c = coords[s.id];
    if (!c) return;
    out.push({
      id: s.id,
      name: s.name,
      type: s.type || "",
      category: s.category || "",
      aliases: s.aliases || [],
      recommended_for: s.recommended_for || [],
      heritage_level: s.heritage_level || [],
      level: levelOf(s),
      rating: 0.5,
      lng: c[0],
      lat: c[1],
      source: "base"
    });
  });
  return out;
}

// 清掉“-第三展厅”“(龙门大道辅路)”这类后缀，便于同名合并
function cleanExtraName(name) {
  return String(name || "")
    .replace(/[（(][^）)]*[）)]\s*$/g, "")
    .replace(/[-—–]\s*(第?[一二三四五六七八九十\d]+展厅|.*?分馆)$/g, "")
    .trim();
}

// 归一化外部候选（高德周边搜索结果）
function normalizeCandidates(list) {
  return (list || [])
    .map((p) => {
      const ll = geo.toLL(p);
      if (!ll || !p || !p.name) return null;
      return {
        id: p.id || "",
        name: cleanExtraName(p.name),
        type: p.type || "",
        address: p.address || "",
        lng: ll.lng,
        lat: ll.lat,
        level: levelOf(p),
        rating: ratingOf(p),
        source: p.source || "extra"
      };
    })
    .filter(Boolean);
}

function normalizeName(name) {
  return String(name || "").replace(/\s+/g, "");
}

// 同名或包含关系视为同一处（“周公庙”与“洛阳周公庙博物馆”）
function sameName(a, b) {
  const x = normalizeName(a);
  const y = normalizeName(b);
  if (!x || !y) return false;
  if (x === y) return true;
  if (x.length >= 3 && y.length >= 3 && (x.indexOf(y) >= 0 || y.indexOf(x) >= 0)) return true;
  return false;
}

// 地标判定：基础景点直接放行；外部候选须过名称与类型硬过滤
function isLandmark(p) {
  if (!p) return false;
  if (p.source === "base") return true;
  const name = normalizeName(p.name);
  if (!name) return false;
  if (BAD_NAME.test(name) || ROAD_NAME.test(name)) return false;
  if (!LANDMARK_NAME.test(name)) return false;
  if (p.type && BAD_TYPE.test(p.type)) return false;
  if (p.type && !KEEP_TYPE.test(p.type)) return false;
  return true;
}

// 基础候选 + 外部候选，同名保留基础景点
function mergeCandidates(base, extra) {
  const out = (base || []).slice();
  (extra || []).forEach((p) => {
    if (out.some((x) => sameName(x.name, p.name))) return;
    out.push(p);
  });
  return out;
}

// 视野终点：36 方向扇区价值积分 → 取最值方向 → 走 0.75·D_max → 吸附 POI
function pickViewEnd(start, opts) {
  const s = geo.toLL(start);
  if (!s) return null;
  const o = opts || {};
  const mode = o.mode || "walking";
  const v = mode === "driving" ? 300 : 72;
  const budget = o.budgetMin || 180;
  const eta = o.eta == null ? 0.7 : o.eta;
  const cap = o.capM || (mode === "driving" ? 30000 : 8000);
  const roundTrip = !!o.roundTrip;
  const dmax = Math.min(cap, (v * budget * eta) / (roundTrip ? 2 : 1));
  if (!(dmax > 0)) return null;

  const sector = o.sectorDeg == null ? 30 : o.sectorDeg;
  const step = o.dirStep || 10;
  const snapM = o.snapM == null ? 300 : o.snapM;
  const themes = o.themes || [];
  const cands = mergeCandidates(baseCandidates(), normalizeCandidates(o.candidates)).filter(isLandmark);

  const prepared = cands
    .map((p) => {
      const d = geo.distance(s, p);
      return {
        p: p,
        d: d,
        brg: geo.bearing(s, p),
        w: poiValue(p, themes) * (p.source === "base" ? 1 : EXTRA_WEIGHT),
        level: p.level == null ? levelOf(p) : p.level
      };
    })
    .filter((x) => x.d > 50 && x.d <= dmax);

  if (!prepared.length) return null;

  let bestTheta = 0;
  let bestScore = -1;
  for (let theta = 0; theta < 360; theta += step) {
    let score = 0;
    prepared.forEach((x) => {
      const diff = geo.angleDiff(x.brg, theta);
      if (Math.abs(diff) > sector) return;
      score += x.w * Math.exp(-x.d / dmax) * Math.cos(diff * EARTH_D2R);
    });
    if (score > bestScore) {
      bestScore = score;
      bestTheta = theta;
    }
  }

  const totalW = prepared.reduce((sum, x) => sum + x.w, 0);
  const fallback = bestScore < 0.05 * totalW;
  let theta = fallback ? geo.bearing(CITY_CENTER, s) : bestTheta;
  if (!isFinite(theta)) theta = 45;

  const dist = Math.min(dmax, Math.max(400, 0.75 * dmax));
  const raw = geo.offset(s, dist, theta);

  // 只在不退化时吸附；优先近，其次文保等级高
  let snapped = null;
  if (!fallback) {
    let best = null;
    prepared.forEach((x) => {
      const dd = geo.distance(raw, x.p);
      if (dd > snapM) return;
      const rank = dd - x.level * 60;
      if (!best || rank < best.rank) best = { p: x.p, dist: dd, rank: rank };
    });
    snapped = best;
  }

  const point = snapped ? { lng: snapped.p.lng, lat: snapped.p.lat } : raw;
  return {
    point: point,
    rawPoint: raw,
    bearing: geo.bearing(s, point),
    distance: geo.distance(s, point),
    theta: theta,
    score: Math.max(0, bestScore),
    dmax: dmax,
    fallback: fallback,
    snapped: snapped ? { name: snapped.p.name, distance: snapped.dist } : null,
    candidateCount: prepared.length
  };
}

// 折线信息：{points, cum, length}
function buildPath(points) {
  if (points && points.points && points.cum) {
    if (points.length == null) {
      points.length = points.cum.length ? points.cum[points.cum.length - 1] : 0;
    }
    return points;
  }
  const list = (points || []).map(geo.toLL).filter(Boolean);
  const cum = geo.cumulative(list);
  return {
    points: list,
    cum: cum,
    length: cum.length ? cum[cum.length - 1] : 0
  };
}

// 把 POI 投影到路径：s / dist / side
function projectPois(pathInfo, pois) {
  const info = buildPath(pathInfo);
  if (!info.points.length) return [];
  return (pois || [])
    .map((p) => {
      const ll = geo.toLL(p);
      if (!ll || !p.name) return null;
      const pr = geo.projectToPath(ll, info.points, info.cum);
      if (!pr) return null;
      return {
        id: p.id || "",
        name: String(p.name).trim(),
        type: p.type || "",
        lng: ll.lng,
        lat: ll.lat,
        s: pr.s,
        dist: pr.dist,
        side: pr.side,
        nearest: pr.nearest,
        level: p.level == null ? levelOf(p) : p.level,
        source: p.source || "extra"
      };
    })
    .filter(Boolean);
}

// 沿线取名：过滤半径、同名去重、按优先级截断，最后按 s 排序
function namesAlongPath(pathInfo, pois, opts) {
  const info = buildPath(pathInfo);
  const o = opts || {};
  const radius = o.radiusM || startCircleRadius(info.length);
  const limit = o.limit || 40;

  const list = projectPois(info, pois)
    .filter((p) => p.dist <= radius)
    .sort((a, b) => a.dist - b.dist);

  const kept = [];
  list.forEach((p) => {
    const hit = kept.find((k) => sameName(k.name, p.name));
    if (!hit) {
      kept.push(p);
      return;
    }
    // 同名时优先保留基础景点信息，否则保留更近的那个
    if (p.source === "base" && hit.source !== "base") Object.assign(hit, p);
  });

  // 同名去重后再做邻域去重：同一祠堂/建筑的多个别名与入口只留一个
  const ranked = kept.slice().sort((a, b) => {
    const baseDiff = (b.source === "base" ? 1 : 0) - (a.source === "base" ? 1 : 0);
    if (baseDiff) return baseDiff;
    if (Math.abs(b.level - a.level) > 0.01) return b.level - a.level;
    return a.dist - b.dist;
  });
  const minSep = o.minSeparationM == null ? 120 : o.minSeparationM;
  const spaced = [];
  ranked.forEach((p) => {
    if (spaced.some((k) => geo.distance(k, p) < minSep)) return;
    spaced.push(p);
  });

  const out = spaced.slice(0, limit);
  out.sort((a, b) => a.s - b.s);
  return out;
}

// 高德路径规划 steps[] → 道路段 [{road,s0,s1}]
function roadsFromSteps(steps) {
  const out = [];
  let s = 0;
  let cur = null;
  (steps || []).forEach((st) => {
    const d = parseFloat(st && st.distance) || 0;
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
  // 丢掉不足 50m 的碎段，同名且间隔很小的段合并
  const cleaned = [];
  out.forEach((r) => {
    if (r.s1 - r.s0 < 50) return;
    const last = cleaned[cleaned.length - 1];
    if (last && last.road === r.road && r.s0 - last.s1 < 30) {
      last.s1 = r.s1;
      return;
    }
    cleaned.push({ road: r.road, s0: r.s0, s1: r.s1 });
  });
  return cleaned;
}

function startCircleRadius(lengthM) {
  return geo.clamp(0.12 * (lengthM || 0), 250, 800);
}

function scanParams(lengthM) {
  const L = lengthM || 0;
  const n = Math.min(12, Math.max(4, Math.ceil(L / 500)));
  const ds = n ? L / n : 0;
  const radius = geo.clamp(Math.max(400, 0.6 * ds), 400, 900);
  return { n: n, ds: ds, radius: radius };
}

function modeFor(distanceM) {
  return distanceM <= 3000 ? "walking" : "driving";
}

function fmtM(m) {
  if (!isFinite(m)) return "0m";
  return m >= 1000 ? (m / 1000).toFixed(1) + "km" : Math.round(m) + "m";
}

function fmtLL(p) {
  const q = geo.toLL(p);
  return q ? q.lng.toFixed(5) + "," + q.lat.toFixed(5) : "";
}

function fmtLL4(p) {
  const q = geo.toLL(p);
  return q ? q.lng.toFixed(4) + "," + q.lat.toFixed(4) : "";
}

// L0 文本简报：事实层，同输入必须逐字一致
function buildBrief(input) {
  const o = input || {};
  const info = buildPath(o.path);
  const start = geo.toLL(o.start);
  if (!start) return "";

  const mode = o.mode || "walking";
  // 起点圆与扫描窗口是两个半径，不能混用
  const circleR = o.circleRadiusM || startCircleRadius(info.length);
  const scanR = o.scanRadiusM || scanParams(info.length).radius;
  const lines = [];

  lines.push("[GEO] 洛阳 GCJ02 上北");
  lines.push("[O] " + fmtLL(start) + " 起点 圆r=" + fmtM(circleR));

  const end = o.end || null;
  if (end) {
    const ep = geo.toLL(end.point || end);
    if (ep) {
      const dist = geo.distance(start, ep);
      const brg = geo.bearing(start, ep);
      lines.push(
        "[G] " + fmtLL(ep) + " 视野终点 方位" + geo.compass(brg) +
        " 直线" + fmtM(dist) + " 规则=" + (end.fallback ? "背离市中心" : "最大价值方向")
      );
    }
  }

  const simple = geo.simplify(info.points, 15);
  const speed = mode === "driving" ? 300 : 72;
  const minutes = o.durationMin != null
    ? Math.max(1, Math.round(o.durationMin))
    : Math.max(1, Math.round(info.length / speed));
  lines.push(
    "[P] " + mode + " " + fmtM(info.length) + " " + minutes + "min 简化折线=" +
    simple.map(fmtLL4).join(";")
  );

  (o.roadSegments || []).forEach((r) => {
    lines.push("[R] s=" + fmtM(r.s0) + "–" + fmtM(r.s1) + " " + r.road);
  });

  const pois = namesAlongPath(info, (o.pois || []).filter(isLandmark), {
    radiusM: scanR,
    limit: o.limit || 40
  });

  if (!pois.length) lines.push("[S] (none)");
  else {
    pois.forEach((p, i) => {
      // 垂距很近时不标左右，直接给名称，省 token
      const side = p.dist < 15
        ? ""
        : (p.side > 0 ? "L" : p.side < 0 ? "R" : "") + Math.round(p.dist / 10) * 10 + "m ";
      lines.push((i === 0 ? "[S] " : "    ") + "s=" + fmtM(p.s) + " " + side + p.name);
    });
  }

  return lines.join("\n");
}

module.exports = {
  CITY_CENTER,
  THEME_KEYS,
  textOf,
  levelOf,
  ratingOf,
  themeScore,
  poiValue,
  baseCandidates,
  normalizeCandidates,
  normalizeName,
  sameName,
  isLandmark,
  mergeCandidates,
  pickViewEnd,
  buildPath,
  projectPois,
  namesAlongPath,
  roadsFromSteps,
  startCircleRadius,
  scanParams,
  modeFor,
  buildBrief,
  fmtM,
  fmtLL
};
