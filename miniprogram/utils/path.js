/**
 * ============================================================
 * path.js —— 路网路径规划（把"两点直线"换成"沿真实道路走"）
 * ============================================================
 *
 * 【这个文件是干什么的？】
 * 地图上景点 A 到景点 B 画一条直线很好看，但游客实际要沿街道走，
 * 可能要绕桥、穿巷子。本文件调用高德「路径规划 API」，拿到沿道路
 * 行走的真实折线（一串密集坐标点），供地图画路线、供 explore.js
 * 沿路采样地标。
 * 它还自带一个「本地缓存」：同一段路的折线 7 天内不重复请求，
 * 省流量、省配额、加载更快。
 *
 * 【关键概念】
 * - 折线（polyline）：GPS 地图上表示一条路线的密集点序列。
 *   高德返回时是 "112.47,34.62;112.48,34.62;..." 的分号分隔字符串。
 * - leg（路段）：相邻两站之间的一段行程，如"明堂 → 应天门"。
 * - 缓存（Cache）：把网络请求的结果存到手机本地（wx.setStorageSync），
 *   下次直接读本地，不再联网。缓存有"过期时间（TTL）"，过期的不用。
 * - 回调函数（callback, 简称 cb）：本文件所有网络函数都不直接 return，
 *   而是"算好后调用你传进来的函数把结果给你"，这是异步编程的传统写法。
 *
 * 【谁在用？】
 * - utils/agent.js：require 本文件，规划路线时调 routeDetails() 取折线，
 *   调 getCachedPaths() 判断哪些路段已有缓存。
 * - pages/map/map.js：地图页 require 本文件（别名 pathUtil），用 routePaths()
 *   给地图画polyline。
 */

// config：里面有高德 Key；hasWx 等函数判断运行环境
const config = require("./config");

// ============================================================
// 第 1 区块：缓存读写
// ============================================================

const CACHE_KEY = "route_path_v3"; // 缓存的键名；v3 表示数据格式第 3 版（改了格式就升版本号，避免读到旧格式）
const TTL = 7 * 24 * 3600 * 1000;  // 缓存有效期 7 天（毫秒）：7天×24小时×3600秒×1000毫秒
const TIMEOUT = 5000;              // 单次高德请求超时 5 秒
const OVERALL = 12000;             // 整批请求最多等 12 秒，超时用已有结果收尾
const REQUEST_GAP = 150;           // 相邻请求间隔 150 毫秒（防高德限流）

/**
 * hasWx —— 判断当前是否运行在微信小程序环境
 * 干什么：wx 全局对象只在小程序里存在，在 Node/浏览器里是 undefined。
 * 为什么要判断：让这份代码将来能被单元测试脚本直接 require 而不崩溃。
 */
function hasWx() {
  return typeof wx !== "undefined";
}

/**
 * readCache —— 从本地存储读出整个路径缓存对象
 * 返回值：形如 { "经度|纬度|经度|纬度|walking": { at, points, roads, distance, duration } }
 *         读不到或格式不对一律返回空对象 {}（宁可没缓存也不能崩）
 * 小知识：wx.getStorageSync 是"同步读缓存"——立刻返回结果，
 *         小程序里数据量小，同步读不卡。
 */
function readCache() {
  if (!hasWx() || !wx.getStorageSync) return {};
  try {
    const c = wx.getStorageSync(CACHE_KEY);
    return c && typeof c === "object" ? c : {};
  } catch (e) {
    return {}; // 缓存损坏（极少发生）就当作没有
  }
}

/**
 * writeCache —— 把整个缓存对象写回本地存储
 * 参数：c 缓存对象；无返回值，失败静默忽略（缓存丢了下次重取即可）
 */
function writeCache(c) {
  if (!hasWx() || !wx.setStorageSync) return;
  try {
    wx.setStorageSync(CACHE_KEY, c);
  } catch (e) {}
}

// ============================================================
// 第 2 区块：键名与数据解析
// ============================================================

/**
 * num —— 安全地把任意值转成数字
 * 干什么：高德返回的 distance/duration 有时是字符串有时是数字，
 *         转不成数字（NaN/Infinity）就归 0，保证后续计算不炸。
 */
function num(v) {
  const n = parseFloat(v);
  return isFinite(n) ? n : 0;
}

/**
 * keyOf —— 生成一条路段的缓存键
 * 干什么：把"起点+终点+交通方式"拼成一个唯一字符串当缓存的钥匙。
 * 参数：o 起点 {longitude, latitude}；d 终点；mode "walking"/"driving"
 * 返回值：如 "112.4723,34.6182|112.4521,34.6210|walking"
 * 为什么保留 4 位小数：toFixed(4) 精度约 11 米——同一景点的坐标
 *   通常完全相同，11 米内视为同一个点，既提高命中率又不会混淆不同路口。
 */
function keyOf(o, d, mode) {
  return [num(o.longitude).toFixed(4), num(o.latitude).toFixed(4), num(d.longitude).toFixed(4), num(d.latitude).toFixed(4), mode].join("|");
}

// ============================================================
// 第 3 区块：解析高德返回的数据
// ============================================================

/**
 * roadsFromSteps —— 把高德的 steps 数组压缩成"道路段"列表
 * 干什么：讲解词要说"沿中州路向东走 300 米"，就需要知道每段路
 *         走的是哪条街、从全程第几米到第几米。
 * 参数：steps 高德返回的分段数组，每段有 road（路名）、distance（米）
 * 返回值：[{ road: "中州东路", s0: 0, s1: 320 }, ...]
 *         s0/s1 是"沿全程的累计距离"（米），方便定位。
 * 思路举例：steps = [中州东路200m, 中州东路120m, 定鼎大道300m]
 *          → 相邻同名路段自动合并成 [中州东路 s0:0 s1:320, 定鼎大道 s0:320 s1:620]。
 *          无名路段（高德偶尔给空路名）不产生条目，但距离照常累计。
 */
function roadsFromSteps(steps) {
  const out = [];
  let s = 0;    // 当前累计到的全程位置（米）
  let cur = null; // 上一个已合并的路段（用于连续同名合并）
  (steps || []).forEach((st) => {
    const d = num(st && st.distance);
    const name = String((st && st.road) || "").trim();
    if (!name) {
      cur = null; // 路名断了，下一段即使同名也不与之前合并
      s += d;
      return;
    }
    // 与前一段同名且首尾相接（误差 1 米内）→ 直接延长上一段
    if (cur && cur.road === name && Math.abs(cur.s1 - s) < 1) {
      cur.s1 = s + d;
    } else {
      cur = { road: name, s0: s, s1: s + d };
      out.push(cur);
    }
    s += d;
  });
  return out.filter((r) => r.s1 > r.s0); // 过滤掉零长度段
}

/**
 * parseRoute —— 把高德路径规划响应解析成内部统一格式
 * 干什么：高德返回的 JSON 层级深、polyline 是字符串，这里"拆包"成
 *         干净的 { points, roads, distance, duration }。
 * 参数：j 高德响应的 JSON 对象
 * 返回值：解析结果；数据不完整返回 null
 * 细节：polyline 字符串形如 "lng,lat;lng,lat;..."，
 *       先按分号拆段、再按逗号拆经纬度；相邻重复点去掉
 *       （路段衔接处高德常重复给出同一个坐标）。
 */
function parseRoute(j) {
  // 高德把路线放在 route.paths[0]（paths 是备选方案数组，取第一条）
  const path = j && j.route && j.route.paths && j.route.paths[0];
  if (!path || !Array.isArray(path.steps)) return null;

  const points = [];
  path.steps.forEach((step) => {
    String(step.polyline || "")
      .split(";")   // 拆成 "lng,lat" 小段
      .forEach((seg) => {
        const p = seg.split(",");
        const lng = parseFloat(p[0]);
        const lat = parseFloat(p[1]);
        if (!isFinite(lng) || !isFinite(lat)) return; // 脏数据跳过
        const last = points[points.length - 1];
        if (last && last.longitude === lng && last.latitude === lat) return; // 去相邻重复点
        points.push({ longitude: lng, latitude: lat });
      });
  });
  if (points.length < 2) return null; // 少于 2 个点连不成线

  return {
    points: points,
    roads: roadsFromSteps(path.steps),
    distance: num(path.distance), // 全程距离（米）
    duration: num(path.duration)  // 预计耗时（秒）
  };
}

// ============================================================
// 第 4 区块：网络请求
// ============================================================

/**
 * fetchLeg —— 向高德请求单个路段的路径规划
 * 干什么：本文件唯一真正发网络请求的函数。
 * 参数：o 起点、d 终点、mode "walking"/"driving"、cb 回调
 * 返回：无；cb(detail) 收到 parseRoute 的结果或 null
 * 小知识：高德 v3 接口 URL 是 https://restapi.amap.com/v3/direction/walking
 *         （或 /driving），响应里 status:"1" 才算成功。
 */
function fetchLeg(o, d, mode, cb) {
  if (!config.amapKey || !hasWx() || !wx.request) return cb(null);
  wx.request({
    url: "https://restapi.amap.com/v3/direction/" + mode,
    method: "GET",
    timeout: TIMEOUT,
    // 立即执行函数（IIFE）在这里的作用：先组装 data 对象再传参，
    // 让"驾车时追加 strategy 参数"的条件逻辑写在对象字面量里不别扭
    data: (() => {
      const data = {
        key: config.amapKey,
        origin: num(o.longitude) + "," + num(o.latitude),      // 起点"经度,纬度"
        destination: num(d.longitude) + "," + num(d.latitude)  // 终点
      };
      // 驾车默认是速度优先，会绕出比最短距离更长的线；改为距离优先
      if (mode === "driving") data.strategy = 2;
      return data;
    })(),
    success(res) {
      const j = res && res.data;
      if (!j || j.status !== "1") {
        // 高德用字符串 "1" 表示成功；失败时 info/infocode 说明原因，打日志方便排查
        console.warn("[path] amap", mode, (j && (j.info || j.infocode)) || "bad response");
        return cb(null);
      }
      cb(parseRoute(j));
    },
    fail() {
      cb(null); // 网络失败也回调 null，调用方退回直线连接
    }
  });
}

// ============================================================
// 第 5 区块：缓存查询与批量取路径
// ============================================================

/**
 * cachedOf —— 在缓存对象里查一条路段，有效则返回详情
 * 干什么：缓存有效需同时满足 3 个条件——存在、没过期（TTL 内）、
 *         points 是数组。任一不满足返回 null（视为未命中）。
 * 参数：leg 路段请求 {o, d, mode}；cache 缓存对象；now 当前时间戳
 */
function cachedOf(leg, cache, now) {
  if (!leg || !leg.o || !leg.d) return null;
  // mode 归一化：非 driving 一律按 walking，保证键名一致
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

/**
 * getCachedPaths —— 只查缓存、不发请求（导出函数）
 * 干什么：规划阶段先问一句"这些路段的折线本地已经有了吗？"，
 *         全有就跳过网络请求，直接渲染。
 * 参数：legs 路段数组
 * 返回值：与 legs 等长的数组，命中给详情、未命中给 null
 */
function getCachedPaths(legs) {
  const list = legs || [];
  const cache = readCache();
  const now = Date.now();
  // map：对每个 leg 查缓存，结果按原位置对齐
  return list.map((leg) => cachedOf(leg, cache, now));
}

/**
 * routeDetails —— 批量获取多个路段的路网详情（核心导出函数）
 * 干什么：对一批 legs，先查缓存、未命中的排队请求高德，
 *         全部完成（或 12 秒超时）后一次性回调结果。
 * 什么时候被调用：utils/agent.js 排好站点顺序后取全程折线。
 * 参数：
 *   - legs：[{ o:{longitude,latitude}, d:{...}, mode:"walking"|"driving" }]
 *   - cb(details)：与 legs 等长的数组，取不到的位置是 null
 * 返回：无（异步回调）
 * 流程举例：3 条路段，第 1 条命中缓存直接填好；第 2、3 条进队列，
 *          间隔 150ms 依次发出；两条都回来后（或超时）写缓存并回调。
 */
function routeDetails(legs, cb) {
  const list = legs || [];
  // out 预先填 null：保证回调数组与入参 legs 严格等长、位置对齐
  const out = [];
  for (let i = 0; i < list.length; i++) out.push(null);
  if (!list.length) return cb(out);

  const cache = readCache();
  const now = Date.now();
  let dirty = false;    // 是否有新数据写入缓存（有才值得写回本地）
  let finished = false; // 幂等标志：防止超时和完成竞态导致回调两次
  let pending = 0;      // 在途请求数

  // finish —— 统一收尾：取消定时器、落盘缓存、回调
  const finish = () => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    if (dirty) writeCache(cache);
    cb(out);
  };
  // 总超时保险丝：12 秒没齐也先把已有的交出去（部分结果比没有强）
  const timer = setTimeout(finish, OVERALL);

  // 第一遍：把命中缓存的直接填好，未命中的进请求队列（记录原始下标 i）
  const queue = [];
  list.forEach((leg, i) => {
    if (!leg || !leg.o || !leg.d) return; // 参数不全的路段静默跳过（out[i] 保持 null）
    const hit = cachedOf(leg, cache, now);
    if (hit) {
      out[i] = hit;
      return;
    }
    queue.push({ leg: leg, i: i, mode: leg.mode === "driving" ? "driving" : "walking" });
  });

  pending = queue.length;
  if (!pending) return finish(); // 全命中，无需请求

  // 第二遍：排队发请求，每个间隔 REQUEST_GAP 毫秒
  let nextAt = 0; // 下一个请求"最早允许发出"的时间戳
  queue.forEach((item) => {
    const now = Date.now();
    const wait = Math.max(0, nextAt - now); // 还没到发送时间就等一等
    nextAt = Math.max(now, nextAt) + REQUEST_GAP;
    setTimeout(() => {
      if (finished) return; // 已超时收尾，结果作废
      fetchLeg(item.leg.o, item.leg.d, item.mode, (detail) => {
        if (detail) {
          out[item.i] = detail; // 按原始下标回填，保证顺序对齐
          // 写入内存缓存（连同时间戳 at），等 finish 时统一落盘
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
        if (--pending <= 0) finish(); // 最后一个请求回来了
      });
    }, wait);
  });
}

/**
 * routePaths —— 只要折线点的简化版（导出函数）
 * 干什么：地图页画 polyline 不需要 roads/distance 等详情，
 *         这里把 routeDetails 的结果精简成"只有 points"。
 * 参数：legs 路段数组；cb(list) 收到与 legs 等长的 points 数组（取不到为 null）
 */
function routePaths(legs, cb) {
  routeDetails(legs, (list) => {
    cb(list.map((d) => (d && d.points ? d.points : null)));
  });
}

// ============================================================
// 第 6 区块：导出
// ============================================================
module.exports = { routePaths, routeDetails, getCachedPaths, roadsFromSteps };
