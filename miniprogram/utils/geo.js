/**
 * ============================================================
 * geo.js —— 地理「几何计算」基础工具箱（距离、方向、投影）
 * ============================================================
 *
 * 【这个文件是干什么的？】
 * 项目里凡是涉及「位置」的问题都靠这里算：
 *   - A 到 B 有多远？（distance）
 *   - B 在 A 的哪个方向？（bearing / compass）
 *   - 某个景点在路线的哪一段、马路左边还是右边？（projectToPath）
 *   - 一条路线几百个点，怎么精简成几个关键点？（simplify）
 *   - 怎么快速找一个位置附近最近的 N 个点？（GeoIndex 网格索引）
 * 它是纯数学文件：不调用任何 wx 接口，也不懂「景点」「路线」这些业务，
 * 只负责坐标和数字之间的换算，相当于一个「计算器」。
 *
 * 【关键概念】
 * - 经纬度：地球表面的「全球棋盘格」。纬度=南北位置（34.6 即北纬 34.6°），
 *   经度=东西位置（112.4 即东经 112.4°）。洛阳大约在东经 112.4、北纬 34.7。
 * - GCJ-02（火星坐标）：中国出于安全规定使用的加密坐标系。微信
 *   wx.getLocation({type:"gcj02"}) 和高德地图都用它，所以本文件的坐标
 *   天然与它们一致，不需要（也不能）再做坐标转换。
 * - 球面距离：地球是球，两点之间不能直接勾股定理算直线，要用
 *   Haversine 公式（见 distance 函数的图解）。
 * - 折线（polyline）：按顺序连接的一串点，本项目里代表一条步行/驾车路线。
 *
 * 【谁在用？】
 *   - utils/spatial.js（空间简报，大量调用本文件的数学函数）
 *   - utils/explore.js（沿路扫描 POI 时算距离、取采样点）
 *   - utils/order.js（游览顺序编排：算总路程、转向角）
 *   - pages/map/map.js（地图页：算缩放级别、距离、方位）
 */

// 几何与空间基础：GCJ-02 下的距离、方位、投影、折线、网格索引与简化。
// 坐标系与 wx.getLocation({type:"gcj02"})、高德返回一致，不做坐标系转换。
// 点位统一用 {lng, lat}；入参兼容 [lng,lat] 与 {longitude,latitude}。

// ========== 1. 常量：计算要用到的「尺子」和「汇率」 ==========

const R = 6371008.8; // 地球平均半径（米）：把「角度」换算成「实际距离」的乘数
const D2R = Math.PI / 180; // 度→弧度 的换算系数：JS 的三角函数只接受弧度，而经纬度习惯用度
const R2D = 180 / Math.PI; // 弧度→度 的换算系数：与上面互为倒数
const METERS_PER_DEG_LAT = 111320; // 纬度每相差 1 度约等于多少米（≈ 地球周长÷360°），用于米↔度快速换算

/**
 * clamp：「夹到范围内」——把数值 v 强行限制在 [lo, hi] 之间。
 * 什么时候用：任何需要约束数值的地方（比如地图缩放级别必须 3~17）。
 * @param {number} v 输入值 @param {number} lo 下限 @param {number} hi 上限
 * @returns {number} 夹好范围的数值
 */
function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

// ========== 2. 坐标格式统一 ==========

/**
 * toLL：「格式适配器」（LL = lng/lat 的缩写）。
 * 项目里一个点可能以三种形态出现：
 *   [lng, lat] 数组（coords.js 的约定）、{lng, lat}（本文件内部约定）、
 *   {longitude, latitude}（wx.getLocation 与高德接口的返回格式）。
 * 这个函数把它们统统变成 {lng, lat}；转换失败（缺字段、非数字）返回 null。
 * 其他函数第一步都先调它，这样调用方就不用操心传进来的格式对不对。
 * @param p 任意形态的点 @returns {{lng:number, lat:number}|null}
 */
function toLL(p) {
  if (!p) return null;
  if (Array.isArray(p)) {            // 数组形态：[经度, 纬度]（注意：经度在前！）
    const lng = +p[0];               // 一元 + 号把 "112.4" 这样的字符串也转成数字
    const lat = +p[1];
    return isFinite(lng) && isFinite(lat) ? { lng: lng, lat: lat } : null;
  }
  const lng = p.lng != null ? +p.lng : +p.longitude;   // 对象形态：优先取 lng，没有再取 longitude
  const lat = p.lat != null ? +p.lat : +p.latitude;
  return isFinite(lng) && isFinite(lat) ? { lng: lng, lat: lat } : null;
}

// ========== 3. 距离与方向 ==========

/**
 * distance：算两点沿地球表面的「直线距离」（米）。
 * 什么时候用：几乎到处都用——判断景点远近、路线总长、按距离排序等。
 *
 * 【算法原理：Haversine 公式】
 * 地球是球体，两点间的最短距离是球面上的弧线，不能勾股定理直接算。
 * 思路：先求两点对地心的「夹角」c，再 弧长 = 地球半径 R × 夹角弧度：
 *
 *          地心 O
 *         /  |  \
 *      R /   |   \ R        c = 两点对地心的夹角
 *       /    c    \         distance = R × c
 *      A-----------B
 *
 * Haversine 公式就是稳定计算 c 的方法：
 *   h = sin²(Δ纬度/2) + cos(纬度A)·cos(纬度B)·sin²(Δ经度/2)
 *   c = 2·asin(√h)，距离 = R × c
 * 乘 cos(纬度) 是因为：越往高纬度，经线间距越窄，1 度经度代表的实际距离越短。
 *
 * @param a,b 两个点（任意格式，内部先 toLL 统一）
 * @returns {number} 距离米数；任一点非法返回 Infinity（排序时自然垫底）
 */
function distance(a, b) {
  const p = toLL(a);
  const q = toLL(b);
  if (!p || !q) return Infinity;
  const dLat = (q.lat - p.lat) * D2R;   // 纬度差，换算成弧度
  const dLng = (q.lng - p.lng) * D2R;   // 经度差，换算成弧度
  const h =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(p.lat * D2R) * Math.cos(q.lat * D2R) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  // Math.min(1, ...)：浮点误差可能让 √h 略大于 1，而 asin(>1) 会得到 NaN，先钳住再开方
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * bearing：算从 a 看 b 的「方位角」——以正北为 0°，顺时针量到目标方向的角度。
 * 什么时候用：判断视野终点在哪个方向、讲解里「朝东南方向走」这类描述。
 *
 * 【约定】0=正北，90=正东，180=正南，270=正西（和指南针/地图罗盘一致）。
 * 【算法原理】把「b 相对 a」的方向投影到局部的 北/东 平面上：
 * y 是向东分量、x 是向北分量，用 atan2(y, x) 求出夹角；
 * 公式里的 cos(纬度) 项是为了修正「经线随纬度收敛」的球面效应。
 *
 * @param a,b 两个点
 * @returns {number} 角度 0~360；任一点非法返回 0
 */
function bearing(a, b) {
  const p = toLL(a);
  const q = toLL(b);
  if (!p || !q) return 0;
  const dLng = (q.lng - p.lng) * D2R;
  const y = Math.sin(dLng) * Math.cos(q.lat * D2R);        // 方向向量的「向东」分量
  const x =
    Math.cos(p.lat * D2R) * Math.sin(q.lat * D2R) -
    Math.sin(p.lat * D2R) * Math.cos(q.lat * D2R) * Math.cos(dLng);  // 「向北」分量
  // atan2 返回 (-180, 180]；+360 再 %360 把它规范到 [0, 360)
  return (Math.atan2(y, x) * R2D + 360) % 360;
}

/**
 * angleDiff：两个方位角之间的「带符号夹角」，结果落在 [-180, 180]。
 * 正值表示 a 在 b 的顺时针方向，负值表示逆时针方向。
 * 什么时候用：spatial.pickViewEnd 判断候选 POI 是否落在某个扇区内。
 *
 * 【为什么要有 +540 这种奇怪写法？】
 * 直接算 (a-b) 会出现「350°」这种值：比如 0°（正北）和 350°（北偏西10°）
 * 实际只差 10°，但 0-350 = -350。加 540 再取模，能把角度差「折叠」回
 * [-180, 180] 里最接近真实转向的值。
 */
// a 与 b 的夹角，返回 [-180,180]
function angleDiff(a, b) {
  return (((a - b + 540) % 360) + 360) % 360 - 180;
}

/**
 * offset：从 p 出发，沿 bearingDeg 方向走 distM 米，返回到达的新点。
 * 什么时候用：spatial.pickViewEnd 算「朝最佳方向走 75% 可达半径」的落点。
 *
 * 【算法原理（局部平面近似）】
 * 几公里的尺度内，球面可以近似当平面处理：
 *   向北走的分量 = 距离 × cos(方位角)（方位角从正北起算，所以 cos 对应北）
 *   向东走的分量 = 距离 × sin(方位角)
 * 再把「米」换算成「度」：1 度纬度 ≈ 111320 米；
 * 1 度经度 ≈ 111320 × cos(纬度) 米（纬度越高经线越密，同样的米数跨的经度更多）。
 *
 * @param p 起点 @param distM 要走多少米 @param bearingDeg 方向（0=正北，顺时针）
 * @returns {{lng,lat}|null} 新点；起点非法返回 null
 */
function offset(p, distM, bearingDeg) {
  const origin = toLL(p);
  if (!origin) return null;
  const cosLat = Math.cos(origin.lat * D2R) || 1e-6;   // || 1e-6：防止在极点 cos=0 导致除零
  const dLat = (distM * Math.cos(bearingDeg * D2R)) / METERS_PER_DEG_LAT;
  const dLng = (distM * Math.sin(bearingDeg * D2R)) / (METERS_PER_DEG_LAT * cosLat);
  return { lng: origin.lng + dLng, lat: origin.lat + dLat };
}

// ========== 4. 折线（路线）分析 ==========

/**
 * bbox：算一组点的「外接矩形」——刚好框住所有点的最小经纬度矩形。
 * 什么时候用：地图页根据路线范围决定视野，保证整条路线都在屏幕内。
 * @param points 点数组（任意格式）
 * @returns {null|{minLng,minLat,maxLng,maxLat,center,widthM,heightM,spanM}}
 *          center=矩形中心；widthM/heightM=矩形宽/高（米）；spanM=两者取大（用于定缩放）
 */
function bbox(points) {
  const list = (points || []).map(toLL).filter(Boolean);
  if (!list.length) return null;
  let minLng = Infinity;   // 用 Infinity 开局，任何有限值都会比它小，自然被第一个点替换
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
  // 宽=在中间纬度上、左右边界间的球面距离；高=在中间经度上、上下边界间的距离
  // （用 distance 而不是简单相减，是为了正确处理「经线随纬度收敛」）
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

/**
 * mercatorZoom：根据「要显示多少米的内容、屏幕有多少像素」反推地图缩放级别。
 * 什么时候用：pages/map/map.js 请求高德静态地图时确定 zoom 参数。
 *
 * 【关键概念：Web Mercator 缩放级别】
 * 在线地图用「级别 z」表示缩放程度：级别越高画面越精细。
 * 在级别 z，1 个像素对应地面 156543.034 × cos(纬度) ÷ 2^z 米
 * （156543.034 是赤道处 1 像素对应的米数，是 Web Mercator 的固定常数）。
 * 【算法原理】要求 spanM 米的内容放进 px 像素里，即分辨率 ≤ spanM/px，
 * 解不等式得 z ≥ log2(156543.034 × cosLat × px ÷ spanM)。
 * JS 老环境没有 Math.log2，所以用 Math.log(x)/Math.LN2（换底公式）。
 * 用 floor 而不是 round：宁可多留边，避免路线被裁掉。
 *
 * @param spanM 要显示的内容跨度（米） @param px 可用像素宽度
 * @param lat 纬度（影响每像素米数），省略时按洛阳 34.66 估
 * @returns {number} 缩放级别，钳制在 3~17（高德静态图上限 17）
 */
function mercatorZoom(spanM, px, lat) {
  if (!spanM || !px) return 12;                       // 数据缺失 → 给个中间级别兜底
  const cosLat = Math.cos((lat == null ? 34.66 : lat) * D2R);
  const z = Math.log((156543.034 * cosLat * px) / spanM) / Math.LN2;
  return clamp(Math.floor(z), 3, 17);
}

/**
 * cumulative：算折线的「累积弧长」——每个点距离起点已走了多少米。
 * 什么时候用：projectToPath / pointAt 要把「第几个点」换算成「路线上第几米」。
 * 【示意】点 [A,B,C]，AB=100 米、BC=200 米 → 返回 [0, 100, 300]。
 * @param points 点数组
 * @returns {number[]} 与 points 等长的累积距离数组（米），首项恒为 0
 */
function cumulative(points) {
  const list = (points || []).map(toLL).filter(Boolean);
  const out = [];
  let sum = 0;
  list.forEach((p, i) => {
    if (i === 0) out.push(0);          // 起点自己距离起点 0 米
    else {
      sum += distance(list[i - 1], p); // 逐点累加「与上一点的间距」
      out.push(sum);
    }
  });
  return out;
}

/**
 * pathLength：折线的总长度（米）。
 * 什么时候用：算行程时长、决定步行/驾车模式、起点圆半径估算。
 * @param points 点数组 @param cum 可选的已算好的累积弧长（复用可避免重复计算）
 * @returns {number} 总长（米）
 */
function pathLength(points, cum) {
  const c = cum || cumulative(points);
  return c.length ? c[c.length - 1] : 0;   // 最后一个累积值就是总长
}

/**
 * pointAt：「沿路线走 s 米，会到哪个位置？」返回该处的精确坐标。
 * 什么时候用：explore.js 每隔几百米在路线上取一个采样点去搜周边 POI。
 *
 * 【算法原理】
 * 1. 累积弧长数组 c 是递增有序的，用二分查找定位 s 落在哪一段 [lo, hi]
 *    （满足 c[lo] ≤ s ≤ c[hi]），比逐个遍历快得多；
 * 2. 算出 s 在这一段内的比例 t，再按比例线性插值两端的经纬度得到精确点。
 * 小知识：(lo + hi) >> 1 是位运算「右移一位」，等价于除以 2 向下取整。
 *
 * @param points 点数组 @param cum 累积弧长（可省略，内部会算） @param s 目标弧长（米）
 * @returns {null|{point:{lng,lat}, index:number, t:number}} index=所在段起点下标，t=段内比例 0~1
 */
function pointAt(points, cum, s) {
  const list = (points || []).map(toLL).filter(Boolean);
  const c = cum || cumulative(list);
  if (list.length === 0) return null;
  if (list.length === 1) return { point: list[0], index: 0, t: 0 };  // 只有一个点：退化为它本身
  const total = c[c.length - 1];
  const target = clamp(s, 0, total);          // s 超出范围就钳到起点/终点
  let lo = 0;
  let hi = c.length - 1;
  // 二分查找：最终 lo 是满足 c[lo] ≤ target 的最大下标
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (c[mid] <= target) lo = mid;
    else hi = mid;
  }
  const seg = c[hi] - c[lo];                       // 这一小段的长度（米）
  const t = seg > 0 ? (target - c[lo]) / seg : 0;  // target 在段内的比例（0~1）
  return {
    point: {   // 线性插值：起点坐标 + 比例 × (终点坐标 - 起点坐标)
      lng: list[lo].lng + (list[hi].lng - list[lo].lng) * t,
      lat: list[lo].lat + (list[hi].lat - list[lo].lat) * t
    },
    index: lo,
    t: t
  };
}

// ========== 5. 局部平面坐标与「点到线」投影 ==========

/**
 * toXY：把经纬度换算成「局部平面米制坐标」——以 origin 为原点，
 * 向东为 x 正方向、向北为 y 正方向，单位是米。
 * 什么时候用：projectToSegment 要做向量点积/叉积运算，而经纬度是球面角度、
 * 没法直接做这些运算，必须先把原点附近的小范围「摊平」成平面。
 * 【原理】弧长 = 半径 R × 弧度角；经度差对应的东西距离还要乘 cosLat
 * （纬度越高经线越密，同样的经度差实际距离越短）。
 */
function toXY(p, origin) {
  const cosLat = Math.cos(origin.lat * D2R) || 1e-6;
  return {
    x: (p.lng - origin.lng) * D2R * R * cosLat,   // 东西方向距离（米）
    y: (p.lat - origin.lat) * D2R * R             // 南北方向距离（米）
  };
}

/**
 * fromXY：toXY 的逆运算——把局部米制坐标还原回经纬度。
 * 什么时候用：投影算出「垂足」的平面坐标后，用它换回真实经纬度。
 */
function fromXY(xy, origin) {
  const cosLat = Math.cos(origin.lat * D2R) || 1e-6;
  return {
    lng: origin.lng + xy.x / (D2R * R * cosLat),
    lat: origin.lat + xy.y / (D2R * R)
  };
}

/**
 * projectToSegment：把点 p「垂直落」到线段 a→b 上，求垂足、垂距、左右侧。
 * 什么时候用：projectToPath 逐段调用它；simplify 用它量「点到连线的偏离」。
 *
 * 【算法原理（向量投影）】
 * 以 a 为原点建平面坐标系，线段方向向量 d=(dx,dy)，p 的坐标是 pp：
 *   t = (pp·d) / (d·d)     ← 点积衡量 p 在 d 方向上的「影子」有多长
 *   t 钳制到 [0,1]：影子落在线段外时，吸附到最近的端点
 *   垂足 q = d × t；垂距 dist = |pp - q|（勾股定理，Math.hypot）
 *   叉积 cross = dx×py - dy×px 的符号判断左右：
 *     正 = p 在前进方向左侧，负 = 右侧，0 = 正好在线上
 * 示意：      p
 *            /|  ← 垂距 dist
 *      a----/--q----→ b     q 就是 p 在线段上的「影子」（垂足）
 *
 * @returns {null|{t, dist, side, point}} t=段内比例, dist=垂距（米）,
 *          side=1左/-1右/0线上, point=垂足的经纬度
 */
function projectToSegment(p, a, b) {
  const P = toLL(p);
  const A = toLL(a);
  const B = toLL(b);
  if (!P || !A || !B) return null;
  const pp = toXY(P, A);   // 换成以 A 为原点的平面米制坐标
  const bb = toXY(B, A);
  const dx = bb.x;
  const dy = bb.y;
  const len2 = dx * dx + dy * dy;   // |d|²，线段长度的平方
  const t = len2 > 0 ? clamp((pp.x * dx + pp.y * dy) / len2, 0, 1) : 0;  // len2=0 表示 a、b 重合的退化线段
  const q = { x: dx * t, y: dy * t };                 // 垂足的平面坐标
  const dist = Math.hypot(pp.x - q.x, pp.y - q.y);    // p 到垂足的距离（勾股）
  const cross = dx * pp.y - dy * pp.x;                // 叉积：符号决定左右侧
  return {
    t: t,
    dist: dist,
    side: cross > 0 ? 1 : cross < 0 ? -1 : 0,
    point: fromXY(q, A)
  };
}

/**
 * projectToPath：找一个点在整条折线（路线）上「最近的落点」。
 * 什么时候用：spatial.projectPois 用它确定每个 POI 在路线第几米（s）、
 * 离路多远（dist）、在路哪侧（side）——这是「您左手边约 80 米就是…」讲解的基础。
 * 【算法原理】对每一小段线段分别做 projectToSegment，保留垂距最小的那个。
 *
 * @returns {null|{s, dist, side, index, nearest}}
 *   s=落点距路线起点的弧长（米）；dist=点到路线的垂直距离（米）；
 *   side=1左/-1右/0线上；index=落在第几段；nearest=落点坐标
 */
function projectToPath(p, points, cum) {
  const list = (points || []).map(toLL).filter(Boolean);
  if (!list.length) return null;
  const P = toLL(p);
  if (!P) return null;
  if (list.length === 1) {   // 只有一个点没有线段，直接用球面距离兜底
    return { s: 0, dist: distance(P, list[0]), side: 0, index: 0, nearest: list[0] };
  }
  const c = cum || cumulative(list);
  let best = null;
  for (let i = 0; i < list.length - 1; i++) {
    const seg = projectToSegment(P, list[i], list[i + 1]);
    if (!seg) continue;
    const segLen = c[i + 1] - c[i];        // 本段自身的长度（米）
    const item = {
      s: c[i] + segLen * seg.t,            // 段起点弧长 + 段内比例 → 全局弧长
      dist: seg.dist,
      side: seg.side,
      index: i,
      nearest: seg.point
    };
    if (!best || item.dist < best.dist) best = item;  // 只留「垂距最小」的投影结果
  }
  return best;
}

/**
 * simplify：给路线「瘦身」——GPS 打点几百个，大部分其实近似在一条直线上，
 * 只保留关键的拐点，路线形状基本不变但点数大幅减少。
 * 什么时候用：spatial.buildBrief 把简化后的折线写进简报，节省大模型 token。
 *
 * 【算法原理：Douglas-Peucker 算法】
 * 1. 首尾两点必留，先用直线连起来；
 * 2. 找中间「离这条直线最远」的点；
 * 3. 若最远距离 > epsilon（容差），说明这个点很重要（是个真拐弯），
 *    保留它，并把线段分成左右两半继续各自处理；
 * 4. 若 ≤ epsilon，说明这一整段「够直」，中间点全部可以扔掉。
 * 这里用显式栈（stack）代替递归，避免路线极长时函数调用栈溢出。
 *
 * @param points 点数组 @param epsilonM 容差（米），默认 15；越大删得越狠
 * @returns {Array<{lng,lat}>} 简化后的点数组
 */
function simplify(points, epsilonM) {
  const list = (points || []).map(toLL).filter(Boolean);
  if (list.length <= 2) return list.slice();   // 2 个点以下没什么可简化
  const eps = epsilonM == null ? 15 : epsilonM;
  const keep = new Array(list.length).fill(false);  // 记录每个点最终留不留
  keep[0] = true;
  keep[list.length - 1] = true;               // 首尾必留

  const stack = [[0, list.length - 1]];       // 栈里放「待处理的区间」[起点下标, 终点下标]
  while (stack.length) {
    const pair = stack.pop();
    const first = pair[0];
    const last = pair[1];
    let maxDist = -1;
    let maxIdx = -1;
    // 在本区间内找离「首尾连线」最远的点
    for (let i = first + 1; i < last; i++) {
      const seg = projectToSegment(list[i], list[first], list[last]);
      const d = seg ? seg.dist : 0;
      if (d > maxDist) {
        maxDist = d;
        maxIdx = i;
      }
    }
    if (maxDist > eps && maxIdx > 0) {        // 超过容差 → 保留拐点，拆成两个子区间继续处理
      keep[maxIdx] = true;
      stack.push([first, maxIdx]);
      stack.push([maxIdx, last]);
    }
    // 否则：这一整段都「够直」，中间点全部丢弃
  }

  const out = [];
  for (let i = 0; i < list.length; i++) if (keep[i]) out.push(list[i]);
  return out;
}

// ========== 6. 转向角 ==========

/**
 * turnAngle：从 a 走到 b 再转向 c，在 b 处「拐了多大弯」（0~180 度）。
 * 0=基本直行，90=直角转弯，180=原路折返。
 * 什么时候用：order.js 识别路线上的关键转弯点，讲解「前方路口左转」之类。
 * 【原理】分别算进段方向（a→b 的方位角）和出段方向（b→c 的方位角），
 * 取两者夹角的绝对值（angleDiff 结果有正负，代表左转/右转，这里只关心幅度）。
 */
function turnAngle(a, b, c) {
  return Math.abs(angleDiff(bearing(b, c), bearing(a, b)));
}

// ========== 7. 网格索引 GeoIndex（快速找「附近最近的 N 个点」） ==========

/**
 * GeoIndex：把地图划成方格（像棋盘），每个点存进它所在的格子里。
 * 要找「离我最近的 3 个 POI」时，只需检查附近的格子，不必和全部点逐一比距离。
 * 什么时候用：候选 POI 数量多、需要频繁做 kNN（k-Nearest Neighbors，
 * 最近 K 邻居）搜索的场景。
 *
 * 【关键概念：0.01° ≈ 1.1km】
 * 1 度纬度约 111 公里，0.01 度就约 1.1 公里——每格大约 1 公里见方。
 * 【小知识】这是用函数当「类」的老式写法：new GeoIndex() 创建实例，
 * 方法挂在 GeoIndex.prototype 上，让所有实例共享同一份函数定义。
 *
 * @param cellDeg 网格边长（度），默认 0.01
 */
function GeoIndex(cellDeg) {
  this.cell = cellDeg || 0.01;   // 网格边长（度）
  this.grid = {};                // 字典：键是 "列|行"，值是落在该格里的点数组
  this.count = 0;                // 已存入的总点数
}

/**
 * keyOf：算一个点落在哪个格子，返回形如 "11245|3467" 的键。
 * Math.floor(经度/格宽) 得到格子的列号，行号同理，拼成字符串当字典键。
 */
GeoIndex.prototype.keyOf = function (p) {
  return Math.floor(p.lng / this.cell) + "|" + Math.floor(p.lat / this.cell);
};

/**
 * add：把一个点放进对应的格子。item 是挂在点上的业务数据（如 POI 对象）。
 * 返回 this 是为了支持链式调用：idx.add(a, 1).add(b, 2)。
 */
GeoIndex.prototype.add = function (point, item) {
  const p = toLL(point);
  if (!p) return this;
  const k = this.keyOf(p);
  if (!this.grid[k]) this.grid[k] = [];   // 这个格子第一次被用到，先建空数组
  this.grid[k].push({ point: p, item: item });
  this.count++;
  return this;
};

/**
 * knn：找离 point 最近的 k 个点（k-Nearest Neighbors，最近 K 邻居）。
 *
 * 【算法原理：环状扩展】
 * 从查询点所在的中心格出发，一圈一圈向外扩展（第 1 环=周围 8 格，第 2 环=再外一圈……），
 * 每环只扫最外圈的格子。提前停止的条件：
 * 当前第 want 近的点的距离 ≤ 环号 × 格边长——
 * 这说明再往外扫，新遇到的点必然更远，没必要继续了。
 * 相比「和全部点逐一比距离」的笨办法，点很多时快得多。
 *
 * @param point 查询中心 @param k 要找几个（默认 1） @param radiusM 最大搜索半径（默认 50km）
 * @returns {Array<{point, item, distance}>} 按距离升序，最多 k 条
 */
GeoIndex.prototype.knn = function (point, k, radiusM) {
  const p = toLL(point);
  if (!p) return [];
  const want = k || 1;
  const maxR = radiusM == null ? 50000 : radiusM;
  const cellM = this.cell * METERS_PER_DEG_LAT;          // 网格边长换算成米
  const maxRing = Math.max(0, Math.ceil(maxR / cellM));  // 最多扩到第几环才能覆盖搜索半径
  const ci = Math.floor(p.lng / this.cell);              // 查询点所在格子的列号
  const cj = Math.floor(p.lat / this.cell);              // 查询点所在格子的行号
  const found = [];                                      // 收集扫到的候选点

  // 扫一个格子：把格内所有点算出与查询点的真实距离，够近的收进 found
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
        // 只扫本环最外一圈的格子；里面的格子在更小的 ring 时已经扫过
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
  return found.slice(0, want);   // 取前 want 个 = 最近的 want 个点
};

// ========== 8. 定位稳健化与范围校验 ==========

/**
 * medianPoint：对多次定位样本「取中位数」，得到更稳定的位置。
 * 什么时候用：GPS 偶尔会「飘」（比如隧道里偏了 500 米），取中位数能过滤这种异常值，
 * 比取平均值稳健得多。
 * 【为什么用中位数？】中位数对极端值几乎不敏感：哪怕有一个样本飘到天涯海角，
 * 中位数几乎不变，而平均值会被带偏。
 * 这里对经度、纬度分别取中位数（分量中位数）。
 *
 * @param samples 定位样本数组（{lng,lat} 或 {latitude,longitude}，可带 accuracy 字段）
 * @param maxAccuracy 可接受的最大精度（米），默认 200；精度更差的样本会被丢弃
 * @returns {null|{lng, lat, count, low, accuracy}} count=有效样本数；low=true 表示样本不足 2 个（置信度低）；
 *          accuracy=有效样本中最差（最大）的精度值
 */
function medianPoint(samples, maxAccuracy) {
  const acc = maxAccuracy == null ? 200 : maxAccuracy;
  const list = (samples || [])
    .map((s) => {
      const p = toLL(s);
      if (!p) return null;
      p.accuracy = s && s.accuracy != null ? +s.accuracy : null;  // accuracy=精度半径（米），来自 wx.getLocation
      return p;
    })
    .filter((s) => s && (s.accuracy == null || s.accuracy <= acc)); // 丢掉精度差的样本
  if (!list.length) return null;
  const lngs = list.map((s) => s.lng).sort((a, b) => a - b);
  const lats = list.map((s) => s.lat).sort((a, b) => a - b);
  const mid = (arr) => arr[Math.floor(arr.length / 2)];   // 排序后取中间那个 = 中位数
  return {
    lng: mid(lngs),
    lat: mid(lats),
    count: list.length,
    low: list.length < 2,
    accuracy: list.reduce((m, s) => Math.max(m, s.accuracy || 0), 0)  // 取最大（最差）的精度
  };
}

// 洛阳市的经纬度「外接矩形」：用来快速判断一个定位点是否在洛阳范围内
const LUOYANG_BOX = { minLng: 111.0, maxLng: 113.0, minLat: 33.5, maxLat: 35.2 };

/**
 * inBox：点 p 是否落在指定矩形内（默认是洛阳外接矩形）。
 * 什么时候用：拿到用户定位后先判断「他还在洛阳吗？」——如果不在（比如到了别的城市
 * 或定位飘到省外），就不该用这个定位继续讲解。
 * @returns {boolean}
 */
function inBox(p, box) {
  const q = toLL(p);
  const b = box || LUOYANG_BOX;
  if (!q) return false;
  return q.lng >= b.minLng && q.lng <= b.maxLng && q.lat >= b.minLat && q.lat <= b.maxLat;
}

// ========== 9. 罗盘 ==========

// 八方位中文名（下标 0~7 对应 0°、45°、90°...315°）
const COMPASS_8 = ["北", "东北", "东", "东南", "南", "西南", "西", "西北"];

/**
 * compass：把方位角（度）转成「东北」「西南」之类的八方位中文词。
 * 什么时候用：spatial.buildBrief 把「视野终点在东南方向」写进简报，供大模型生成讲解。
 * 【原理】把 360° 切成 8 个 45° 的扇区，d/45 四舍五入得到最近的扇区下标；
 * %8 处理 360° 的「回绕」情况（例如 358° → round(7.96)=8 → %8=0 → 北）。
 */
function compass(deg) {
  const d = ((deg % 360) + 360) % 360;   // 把任意角度规范到 [0, 360)
  return COMPASS_8[Math.round(d / 45) % 8];
}

// ========== 10. 导出 ==========
// module.exports 是「导出」语法：别的文件 require("./geo") 后就能拿到这些函数/常量。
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
