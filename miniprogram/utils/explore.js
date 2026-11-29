// 沿路打探工具：
// 1) 顺着路线采样，用高德「周边搜索」取两侧 POI 名称；
// 2) 用必应 RSS 检索（免 key，与魔搭 bing-cn-mcp-server 同源的必应结果）取故事素材。
// 只做取数，不生成内容；筛选与写作在 utils/agent.js 里交给 LLM 完成。
const config = require("./config");
const geo = require("./geo");

// 明显不适合写进讲解的名称
const BAD_NAME = /(停车场|停车库|售票|检票|游客中心|游客服务|服务中心|公共厕所|卫生间|派出所|警务室|银行|ATM|小区|公寓|酒店|宾馆|饭店|餐厅|食堂|超市|便利店|药店|医院|诊所|学校|小学|中学|大学|幼儿园|培训|教育|公司|大厦|写字楼|办公|报社|电视台|广播|彩票|营业厅|加油站|充电站|快递|菜鸟|驿站|理发|洗衣)/;
// 道路名、门牌、店铺名不做新景
const ROAD_NAME = /((路|街|巷|大道|胡同|弄)(\d+号)?$|号院|市场|商场|门店|商铺)/;
// 只保留地标级类型（风景名胜、博物馆、寺庙、遗址等）
const KEEP_TYPE = /(风景名胜|博物馆|展览馆|美术馆|纪念馆|寺庙道观|古迹遗址|纪念地|文物古迹|教堂|石窟)/;
// 混进风景名胜标签的政务/交通/商业点不要
const BAD_TYPE = /(政府机构及社会团体|交通设施服务|公司企业|金融保险|医疗保健|商务住宅|生活服务|购物服务|餐饮服务|住宿服务|汽车服务|摩托车服务)/;
const SAMPLE_MAX = 12;
const SCAN_MIN = 4;
const SCAN_MAX = 12;
const SCAN_SPACING = 500;
const SCAN_RADIUS_MIN = 400;
const SCAN_RADIUS_MAX = 900;
const SAMPLE_MARGIN = 150;
const REQUEST_GAP = 200;
const OVERALL = 9000;

function distKm(a, b) {
  const R = 6371;
  const rad = (v) => (v * Math.PI) / 180;
  const dLat = rad(b[1] - a[1]);
  const dLng = rad(b[0] - a[0]);
  const h =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

// 顺着路线采样：每两个站点之间约 1.2km 取一个点，总量限流
function samples(route, coordOf) {
  const out = [];
  (route.days || []).forEach((d) => {
    const stops = (d.stops || [])
      .map((st) => ({ name: st.name, c: coordOf(st.spot_id) }))
      .filter((x) => x.c);
    stops.forEach((s, i) => {
      out.push({ lng: s.c[0], lat: s.c[1] });
      const b = stops[i + 1];
      if (!b) return;
      const n = Math.min(5, Math.max(1, Math.round(distKm(s.c, b.c) / 1.2)));
      for (let k = 1; k < n; k++) {
        out.push({
          lng: s.c[0] + (b.c[0] - s.c[0]) * (k / n),
          lat: s.c[1] + (b.c[1] - s.c[1]) * (k / n)
        });
      }
    });
  });
  if (out.length <= SAMPLE_MAX) return out;
  const keep = [];
  const step = Math.ceil(out.length / SAMPLE_MAX);
  for (let i = 0; i < out.length; i += step) keep.push(out[i]);
  if (keep[keep.length - 1] !== out[out.length - 1]) keep.push(out[out.length - 1]);
  return keep.slice(0, SAMPLE_MAX);
}

function around(point, radius, cb) {
  if (typeof radius === "function") {
    cb = radius;
    radius = 1000;
  }
  if (!config.amapKey || typeof wx === "undefined" || !wx.request) return cb(null);
  wx.request({
    url: "https://restapi.amap.com/v3/place/around",
    method: "GET",
    timeout: 4000,
    data: {
      key: config.amapKey,
      location: point.lng.toFixed(6) + "," + point.lat.toFixed(6),
      radius: Math.round(radius || 1000),
      types: "110000|140000",
      offset: 10,
      page: 1,
      extensions: "all"
    },
    success(res) {
      const j = res && res.data;
      if (!j || String(j.status) !== "1") return cb([]);
      cb((j.pois || []).map((p) => ({
        name: String(p.name || "").trim(),
        type: p.type || "",
        address: p.address || "",
        lng: parseFloat((p.location || "").split(",")[0]),
        lat: parseFloat((p.location || "").split(",")[1]),
        rating: p.biz_ext ? p.biz_ext.rating : null,
        photos: (Array.isArray(p.photos) ? p.photos : [])
          .map((x) => String((x && x.url) || "").replace(/^http:/i, "https:"))
          .filter((u) => /^https:\/\//i.test(u))
          .slice(0, 3)
      })));
    },
    fail() { cb(null); }
  });
}

// 扫描参数：与 spatial.scanParams 同口径，避免两处漂移
function scanParams(lengthM) {
  const L = lengthM || 0;
  const n = Math.min(SCAN_MAX, Math.max(SCAN_MIN, Math.ceil(L / SCAN_SPACING)));
  const ds = n ? L / n : 0;
  const radius = geo.clamp(Math.max(400, 0.6 * ds), SCAN_RADIUS_MIN, SCAN_RADIUS_MAX);
  return { n: n, ds: ds, radius: radius };
}

// 把路网折线按天分组；兼容 opts.paths（单组）与 opts.pathGroups（多天）
function pathGroupsOf(opts) {
  const o = opts || {};
  const raw = o.pathGroups || (o.paths ? [o.paths] : []);
  const groups = [];
  raw.forEach((group) => {
    const out = [];
    (group || []).forEach((detail) => {
      const list = (detail && detail.points) || [];
      list.forEach((p) => {
        const ll = geo.toLL(p);
        if (!ll) return;
        const last = out[out.length - 1];
        if (last && last.lng === ll.lng && last.lat === ll.lat) return;
        out.push(ll);
      });
    });
    if (out.length >= 2) groups.push(out);
  });
  return groups;
}

// 沿折线按弧长采样；两端各留 150m，短路线只取中点
function samplesFromPath(points, scan) {
  if (!points || points.length < 2) return [];
  const cum = geo.cumulative(points);
  const length = cum[cum.length - 1];
  if (!(length > 0)) return [];
  const params = scan || scanParams(length);
  const margin = Math.min(SAMPLE_MARGIN, length * 0.1);
  const span = Math.max(0, length - margin * 2);
  const out = [];
  for (let i = 0; i < params.n; i++) {
    const s = span > 0 ? margin + ((i + 0.5) * span) / params.n : length / 2;
    const at = geo.pointAt(points, cum, s);
    if (!at) continue;
    if (out.some((x) => geo.distance(x, at.point) < 120)) continue;
    out.push(at.point);
  }
  return out;
}

// 多天分组采样：按各天长度分配采样数，避免跨日连线
function samplesFromGroups(groups, scan) {
  if (!groups || !groups.length) return [];
  const lengths = groups.map((g) => geo.pathLength(g));
  const total = lengths.reduce((a, b) => a + b, 0);
  if (!(total > 0)) return [];
  const params = scan || scanParams(total);
  const out = [];
  groups.forEach((g, i) => {
    const share = Math.max(1, Math.round((params.n * lengths[i]) / total));
    const list = samplesFromPath(g, { n: share, ds: params.ds, radius: params.radius });
    list.forEach((p) => {
      if (out.some((x) => geo.distance(x, p) < 120)) return;
      out.push(p);
    });
  });
  return out.slice(0, SCAN_MAX);
}

// 沿路线取两侧候选点，返回 [{name,type,address,lng,lat,rating,near,nearKm}]
// opts.paths：path.routeDetails 的结果；缺失或全失败时退回两站直线采样。
function candidates(route, coordOf, opts, cb) {
  if (typeof opts === "function") {
    cb = opts;
    opts = {};
  }
  const o = opts || {};
  const groups = pathGroupsOf(o);
  const usePath = groups.length > 0;
  const totalLength = usePath ? groups.reduce((sum, g) => sum + geo.pathLength(g), 0) : 0;
  const scan = usePath ? (o.scan || scanParams(totalLength)) : null;
  const pts = usePath ? samplesFromGroups(groups, scan) : samples(route, coordOf);
  if (!pts.length) return cb([]);
  const radius = usePath ? scan.radius : 1000;

  const stops = [];
  (route.days || []).forEach((d) =>
    (d.stops || []).forEach((st) => {
      const c = coordOf(st.spot_id);
      if (c) stops.push({ name: st.name || "", c: c });
    })
  );

  const collected = [];
  let cursor = 0;
  let pending = 0;
  let empty = 0;
  let stopped = false;
  let done = false;

  const finish = () => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    const byName = {};
    collected.forEach((p) => {
      const name = String(p.name || "").replace(/\s+/g, "");
      if (!name || byName[name]) return;
      if (BAD_NAME.test(name) || ROAD_NAME.test(name) || BAD_TYPE.test(p.type || "")) return;
      if (p.type && !KEEP_TYPE.test(p.type)) return;
      if (!isFinite(p.lng) || !isFinite(p.lat)) return;
      let near = null;
      stops.forEach((s) => {
        const d = distKm([p.lng, p.lat], s.c);
        if (!near || d < near.km) near = { name: s.name, km: d };
      });
      byName[name] = {
        name: p.name,
        type: p.type,
        address: p.address,
        lng: p.lng,
        lat: p.lat,
        rating: p.rating != null ? p.rating : null,
        photos: Array.isArray(p.photos) ? p.photos : [],
        near: near ? near.name : "",
        nearKm: near ? Math.round(near.km * 10) / 10 : 0
      };
    });
    cb(Object.keys(byName).map((k) => byName[k]).slice(0, 40));
  };
  const timer = setTimeout(finish, OVERALL);

  // 并发 3，但请求按 200ms 间隔排队；连续 2 次成功返回但没有地标才早停
  let nextAt = 0;
  const run = () => {
    if (done) return;
    while (!done && !stopped && pending < 3 && cursor < pts.length) {
      const p = pts[cursor++];
      pending++;
      const now = Date.now();
      const wait = Math.max(0, nextAt - now);
      nextAt = Math.max(now, nextAt) + REQUEST_GAP;
      setTimeout(() => {
        if (done) return;
        around(p, radius, (list) => {
          if (done) return;
          pending--;
          // null = 网络/配置失败，不计入“空地标”，也不触发早停
          if (list) {
            collected.push.apply(collected, list);
            const hasLandmark = list.some((x) => x.type && KEEP_TYPE.test(x.type));
            empty = hasLandmark ? 0 : empty + 1;
            if (empty >= 2) stopped = true;
          }
          run();
        });
      }, wait);
    }
    if (pending === 0 && (stopped || cursor >= pts.length)) finish();
  };
  run();
}

const ENT = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": "\"", "&#39;": "'", "&apos;": "'", "&nbsp;": " " };

function decode(s) {
  return String(s || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (m) => ENT[m] || m)
    .replace(/&#(\d+);/g, (m, n) => String.fromCharCode(+n))
    .replace(/\s+/g, " ")
    .trim();
}

// 必应 RSS：<item><title/><link/><description/></item>
function parseRss(xml) {
  const items = [];
  const re = /<item>([\s\S]*?)<\/item>/gi;
  let m;
  while ((m = re.exec(xml))) {
    const block = m[1];
    const t = /<title>([\s\S]*?)<\/title>/i.exec(block);
    const l = /<link>([\s\S]*?)<\/link>/i.exec(block);
    const d = /<description>([\s\S]*?)<\/description>/i.exec(block);
    const title = decode(t && t[1]);
    const url = decode(l && l[1]);
    if (!title || !url) continue;
    items.push({ title: title, url: url, snippet: decode(d && d[1]).slice(0, 320) });
  }
  return items;
}

function searchOne(url, cb) {
  if (!wx.request) return cb([]);
  wx.request({
    url: url,
    method: "GET",
    timeout: 6000,
    dataType: "text",
    success(res) {
      const txt = typeof res.data === "string" ? res.data : "";
      cb(txt ? parseRss(txt) : []);
    },
    fail() { cb([]); }
  });
}

function search(query, cb) {
  const q = encodeURIComponent(query);
  const urls = [
    "https://cn.bing.com/search?q=" + q + "&format=rss&setlang=zh-Hans",
    "https://www.bing.com/search?q=" + q + "&format=rss&setlang=zh-Hans"
  ];
  let i = 0;
  const step = () => {
    if (i >= urls.length) return cb([]);
    searchOne(urls[i++], (list) => (list.length ? cb(list) : step()));
  };
  step();
}

// 两轮检索合并去重，给 LLM 当素材
function searchSpot(name, cb) {
  const queries = [name + " 历史 典故 来历", name + " 故事 传说 洛阳"];
  const out = [];
  let i = 0;
  const step = () => {
    if (i >= queries.length) {
      const seen = {};
      const list = out.filter((x) => {
        if (seen[x.url]) return false;
        seen[x.url] = true;
        return true;
      });
      return cb(list.slice(0, 8));
    }
    search(queries[i++], (list) => {
      out.push.apply(out, list);
      step();
    });
  };
  step();
}

// 图片兜底：高德 POI 没图时，从必应图片搜索 HTML 里取缩略图（不额外申请 key）
function imageSearch(name, cb) {
  const q = String(name || "").trim();
  if (!q || typeof wx === "undefined" || !wx.request) return cb("");
  const query = encodeURIComponent(q + " 洛阳");
  const urls = [
    "https://cn.bing.com/images/search?q=" + query + "&form=HDRSC2&first=1",
    "https://www.bing.com/images/search?q=" + query + "&form=HDRSC2&first=1"
  ];
  const pick = (html) => {
    if (!html) return "";
    const found = [];
    const push = (u) => {
      const v = String(u || "").replace(/\\\//g, "/").replace(/^http:/i, "https:");
      if (/^https:\/\//i.test(v) && found.indexOf(v) < 0) found.push(v);
    };
    const re = /class="[^"]*iusc[^"]*"[^>]*m="([^"]+)"/g;
    let m;
    while ((m = re.exec(html)) && found.length < 6) {
      try {
        const obj = JSON.parse(decode(m[1]));
        push(obj.turl || obj.murl);
      } catch (e) {}
    }
    if (!found.length) {
      const re2 = /(?:turl|murl)(?:&quot;|")\s*:\s*(?:&quot;|")(https?:[^"&]+)/g;
      while ((m = re2.exec(html)) && found.length < 6) push(m[1]);
    }
    return found[0] || "";
  };
  let i = 0;
  const step = () => {
    if (i >= urls.length) return cb("");
    wx.request({
      url: urls[i++],
      method: "GET",
      timeout: 6000,
      dataType: "text",
      success(res) {
        const url = pick(typeof res.data === "string" ? res.data : "");
        if (url) return cb(url);
        step();
      },
      fail: step
    });
  };
  step();
}

module.exports = { candidates, searchSpot, imageSearch };
