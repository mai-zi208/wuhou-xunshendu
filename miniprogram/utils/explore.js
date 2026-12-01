/**
 * ============================================================
 * explore.js —— 沿路「打探」工具（采样 + POI 搜索 + 故事素材检索）
 * ============================================================
 *
 * 【这个文件是干什么的？】
 * 想象你是武则天的「先遣探子」：在规划好的游览路线上，每隔一段距离
 * 就四处张望一下，看看路边有哪些值得讲的景点（POI，Point of Interest，
 * 兴趣点——地图上的地标、博物馆、寺庙等），同时上网搜一搜每个景点的
 * 历史典故，把素材打包好交给 utils/agent.js 里的大模型去写成讲解词。
 *
 * 本文件「只做取数，不生成内容」——它负责：
 *   1. 沿着路线每隔一段取一个「观察点」（采样）
 *   2. 用高德地图 API 搜索每个观察点附近的地标（周边搜索 POI）
 *   3. 用必应 RSS 搜索景点的历史故事素材
 *   4. 用必应图片搜索兜底找图片（高德没图时的备选）
 *
 * 【关键概念】
 * - POI（Point of Interest）：地图上的「兴趣点」，比如景点、博物馆、餐厅。
 *   高德 API 返回的每个 POI 都有名称、类型、经纬度、评分等字段。
 * - 采样（Sampling）：在连续的路线上每隔一段距离取一个点，就像在纸上
 *   每隔 1cm 扎一个孔。目的是把「无限多个可能位置」变成「有限个观察点」。
 * - RSS：一种简单的 XML 格式，网站用它发布最新文章列表。必应搜索支持
 *   RSS 输出，我们不用解析复杂 HTML，直接拿标题和摘要。
 * - wx.request：微信小程序的「发网络请求」API，相当于浏览器里的 fetch / XMLHttpRequest。
 *
 * 【谁在用？】
 * - utils/agent.js：智能体规划流程中调用 candidates() 取沿路地标候选，
 *   调用 searchSpot() 取故事素材，调用 imageSearch() 兜底找图片。
 */

// require 是「导入」语法，把别的文件导出的东西拿过来用。
// config 里有高德 API Key 等配置项；geo 是几何计算工具（距离、坐标转换等）。
const config = require("./config");
const geo = require("./geo");

// ============================================================
// 第 1 区块：过滤规则与限流常量
// ============================================================
// 下面 4 个「正则表达式」是地标名称/类型的过滤器，用来把高德返回的
// 大量 POI 中「不适合写进讲解」的杂点筛掉。正则 = 描述「字符串长什么样」
// 的模式，test() 方法用来判断一个字符串是否符合该模式。
// 举例：BAD_NAME.test("洛阳博物馆停车场") → true（含"停车场"，要剔除）

// 明显不适合写进讲解的名称（停车场、厕所、银行这类服务设施没有故事可讲）
const BAD_NAME = /(停车场|停车库|售票|检票|游客中心|游客服务|服务中心|公共厕所|卫生间|派出所|警务室|银行|ATM|小区|公寓|酒店|宾馆|饭店|餐厅|食堂|超市|便利店|药店|医院|诊所|学校|小学|中学|大学|幼儿园|培训|教育|公司|大厦|写字楼|办公|报社|电视台|广播|彩票|营业厅|加油站|充电站|快递|菜鸟|驿站|理发|洗衣)/;
// 道路名、门牌、店铺名不做新景（"中州路""XX 号院"不是景点）
const ROAD_NAME = /((路|街|巷|大道|胡同|弄)(\d+号)?$|号院|市场|商场|门店|商铺)/;
// 只保留地标级类型（风景名胜、博物馆、寺庙、遗址等）——白名单思路
const KEEP_TYPE = /(风景名胜|博物馆|展览馆|美术馆|纪念馆|寺庙道观|古迹遗址|纪念地|文物古迹|教堂|石窟)/;
// 混进风景名胜标签的政务/交通/商业点不要（高德分类偶尔不准，再兜一层黑名单）
const BAD_TYPE = /(政府机构及社会团体|交通设施服务|公司企业|金融保险|医疗保健|商务住宅|生活服务|购物服务|餐饮服务|住宿服务|汽车服务|摩托车服务)/;

// —— 采样与限流参数（为什么要有这些数字？防止请求太多被高德限流、防止整体耗时太久）——
const SAMPLE_MAX = 12;        // 直线采样模式下最多取 12 个观察点
const SCAN_MIN = 4;           // 沿路网扫描时最少取 4 个观察点（再少就漏地标）
const SCAN_MAX = 12;          // 沿路网扫描时最多取 12 个观察点（再多就太慢）
const SCAN_SPACING = 500;     // 每隔约 500 米取一个观察点（决定采样密度）
const SCAN_RADIUS_MIN = 400;  // 每个观察点周边搜索的最小半径（米）
const SCAN_RADIUS_MAX = 900;  // 每个观察点周边搜索的最大半径（米）
const SAMPLE_MARGIN = 150;    // 折线两端各留 150 米不采样（起终点附近已有站点，不必重复搜）
const REQUEST_GAP = 200;      // 相邻两次高德请求至少间隔 200 毫秒（温柔一点，别把人家打挂）
const OVERALL = 9000;         // 整个 candidates 流程最多允许跑 9 秒，超时就提前收尾

// ============================================================
// 第 2 区块：距离计算与直线采样
// ============================================================

/**
 * distKm —— 计算两个经纬度点之间的「大圆距离」（单位：公里）
 * 干什么：地球是球体，地图上两点间的直线其实是一段弧线，
 *         这个函数用「Haversine 公式」算出这段弧的真实长度。
 * 什么时候被调用：samples() 内部估算两站间距、candidates() 收尾时
 *                 计算候选地标离哪个站点最近。
 * 参数：a、b 都是 [经度, 纬度] 数组，如 [112.47, 34.62]
 * 返回值：距离公里数（小数）
 * 思路举例：R=6371 是地球平均半径（公里）。公式先算两点纬差、经差，
 *          再用三角函数求出球心夹角对应的弧长。Math.min(1, ...) 是
 *          防止浮点误差让 sqrt 的参数略大于 1 导致 asin 报错。
 */
function distKm(a, b) {
  const R = 6371; // 地球平均半径，单位公里
  const rad = (v) => (v * Math.PI) / 180; // 角度转弧度的小工具（三角函数要用弧度）
  const dLat = rad(b[1] - a[1]); // 纬度差（弧度）
  const dLng = rad(b[0] - a[0]); // 经度差（弧度）
  // Haversine 公式的核心部分：h = sin²(Δlat/2) + cos(lat1)·cos(lat2)·sin²(Δlng/2)
  const h =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * samples —— 直线采样：在相邻两站之间的连线上均匀取点
 * 干什么：这是「没有路网折线」时的兜底方案。把每个站点本身、以及
 *         每两站连线中间插入的几个点，全部收集成观察点列表。
 * 什么时候被调用：candidates() 里当 opts.paths（路网折线）缺失时退回用它。
 * 参数：
 *   - route：行程对象，形如 { days: [ { stops: [ {name, spot_id}, ... ] }, ... ] }
 *   - coordOf：函数，spot_id → [经度, 纬度]，查不到返回 null/假值
 * 返回值：[{ lng, lat }, ...] 观察点数组
 * 思路举例：A 站到 B 站相距 3.6km，除以 1.2 得 3，即在连线上取 3 段、
 *          中间插 2 个点（k=1,2），加上 A 站本身共 3 个点。
 *          最后若总数超过 SAMPLE_MAX(12)，就等间隔「抽稀」保留。
 */
function samples(route, coordOf) {
  const out = [];
  // 外层遍历每一天；(route.days || []) 防止 days 字段缺失时报错
  (route.days || []).forEach((d) => {
    // 把当天的站点映射成 {name, c:[lng,lat]}，filter 掉查不到坐标的站
    const stops = (d.stops || [])
      .map((st) => ({ name: st.name, c: coordOf(st.spot_id) }))
      .filter((x) => x.c);
    stops.forEach((s, i) => {
      out.push({ lng: s.c[0], lat: s.c[1] }); // 站点本身就是一个观察点
      const b = stops[i + 1]; // 下一站
      if (!b) return; // 最后一站后面没有连线，跳过
      // 两站之间分成 n 段（n 在 1~5 之间），即插入 n-1 个中间点
      const n = Math.min(5, Math.max(1, Math.round(distKm(s.c, b.c) / 1.2)));
      for (let k = 1; k < n; k++) {
        // 线性插值：从 s 到 b 走 k/n 的比例位置
        // 例如 k=1, n=3 → 取连线的 1/3 处
        out.push({
          lng: s.c[0] + (b.c[0] - s.c[0]) * (k / n),
          lat: s.c[1] + (b.c[1] - s.c[1]) * (k / n)
        });
      }
    });
  });
  // 限流：点太多就等间隔抽样，保证总数 ≤ SAMPLE_MAX
  if (out.length <= SAMPLE_MAX) return out;
  const keep = [];
  const step = Math.ceil(out.length / SAMPLE_MAX); // 每隔 step 个保留 1 个
  for (let i = 0; i < out.length; i += step) keep.push(out[i]);
  // 确保最后一个原始点被保留（终点附近的地标很重要，不能抽丢掉）
  if (keep[keep.length - 1] !== out[out.length - 1]) keep.push(out[out.length - 1]);
  return keep.slice(0, SAMPLE_MAX);
}

/**
 * around —— 高德「周边搜索」：查一个观察点附近的兴趣点（POI）
 * 干什么：以某个点为圆心、radius 米为半径，问高德"周围有什么地标"。
 * 什么时候被调用：candidates() 的并发流水线里，每个观察点调一次。
 * 参数：
 *   - point：{ lng, lat } 圆心
 *   - radius：搜索半径（米），可省略（省略时第 2 个参数其实是回调）
 *   - cb：回调 cb(list)。list 是 POI 数组；网络/配置失败时是 null；
 *         请求成功但没有结果时是空数组 []。区分 null 和 [] 很重要——
 *         candidates() 靠它判断要不要「早停」。
 * 返回：无（结果通过回调异步给出）
 */
function around(point, radius, cb) {
  // 参数自适应：如果第二个参数直接传了函数，说明调用方省略了 radius
  if (typeof radius === "function") {
    cb = radius;
    radius = 1000;
  }
  // 前置检查：没配高德 Key、或不在微信环境（wx 不存在）→ 不发请求，直接回调 null
  if (!config.amapKey || typeof wx === "undefined" || !wx.request) return cb(null);
  // wx.request 是微信小程序发 HTTP 请求的 API（类似浏览器的 fetch）
  wx.request({
    url: "https://restapi.amap.com/v3/place/around", // 高德周边搜索 v3 接口
    method: "GET",
    timeout: 4000, // 单次请求最多等 4 秒
    data: {
      key: config.amapKey, // 高德开发者 Key（鉴权用）
      location: point.lng.toFixed(6) + "," + point.lat.toFixed(6), // 圆心，注意"经度,纬度"顺序
      radius: Math.round(radius || 1000),
      types: "110000|140000", // 高德 POI 分类编码：110000=风景名胜，140000=科教文化
      offset: 10,  // 每页最多返回 10 条
      page: 1,     // 只取第 1 页
      extensions: "all" // 返回详细信息（含评分、图片等）
    },
    success(res) {
      // res.data 是高德返回的 JSON。status 为 "1" 才表示成功
      // （高德习惯用字符串 "1"/"0"，所以用 String() 统一类型再比较）
      const j = res && res.data;
      if (!j || String(j.status) !== "1") return cb([]);
      // 把高德原始 POI 精简成我们需要的字段，统一成内部格式
      cb((j.pois || []).map((p) => ({
        name: String(p.name || "").trim(),
        type: p.type || "", // 类型串如 "风景名胜;风景名胜;纪念馆"，供 KEEP_TYPE 过滤
        address: p.address || "",
        // location 是 "112.47,34.62" 形式的字符串，按逗号拆开转成数字
        lng: parseFloat((p.location || "").split(",")[0]),
        lat: parseFloat((p.location || "").split(",")[1]),
        rating: p.biz_ext ? p.biz_ext.rating : null, // 评分藏在 biz_ext（商业扩展信息）里
        // photos 可能是 http 链接，微信小程序只允许 https 加载资源，
        // 所以用正则把开头 http: 替换成 https:，再过滤掉无效链接，最多留 3 张
        photos: (Array.isArray(p.photos) ? p.photos : [])
          .map((x) => String((x && x.url) || "").replace(/^http:/i, "https:"))
          .filter((u) => /^https:\/\//i.test(u))
          .slice(0, 3)
      })));
    },
    fail() { cb(null); } // 网络失败回调 null（区别于"成功但没结果"的 []）
  });
}

// ============================================================
// 第 3 区块：沿路网折线采样
// ============================================================

/**
 * scanParams —— 根据路线总长计算扫描参数
 * 干什么：决定"取几个观察点、每隔多远、搜索半径多大"。
 * 什么时候被调用：samplesFromPath / samplesFromGroups / candidates 内部。
 * 参数：lengthM 路线总长度（米）
 * 返回值：{ n: 观察点个数, ds: 相邻两点间距（米）, radius: 周边搜索半径（米） }
 * 思路举例：路线 3000 米 ÷ 间距 500 = 6 个点；半径取间距的 0.6 倍
 *          （300 米）但最低 400、最高 900，用 geo.clamp 夹在范围内。
 * 注释说明：与 utils/spatial.js 的 scanParams 保持同一套算法，
 *          "避免两处漂移"指防止两个文件参数规则不一致。
 */
function scanParams(lengthM) {
  const L = lengthM || 0;
  // ceil 向上取整保证覆盖全程，再用 min/max 夹在 [SCAN_MIN, SCAN_MAX] 之间
  const n = Math.min(SCAN_MAX, Math.max(SCAN_MIN, Math.ceil(L / SCAN_SPACING)));
  const ds = n ? L / n : 0; // 实际间距 = 总长 ÷ 点数
  const radius = geo.clamp(Math.max(400, 0.6 * ds), SCAN_RADIUS_MIN, SCAN_RADIUS_MAX);
  return { n: n, ds: ds, radius: radius };
}

/**
 * pathGroupsOf —— 把 opts 里的路网折线整理成"按天分组"的点列
 * 干什么：调用方可能传 opts.paths（一整条线）或 opts.pathGroups（每天一条），
 *         这里统一成 [[{lng,lat},...], ...] 的二维数组方便后续处理。
 * 参数：opts 选项对象
 * 返回值：分组后的折线数组，每组是连续点列（至少 2 个点才算有效）
 * 细节：相邻重复点会被去掉——高德返回的折线在路段衔接处常出现重复坐标，
 *       不去掉会干扰弧长计算。
 */
function pathGroupsOf(opts) {
  const o = opts || {};
  // 优先用 pathGroups（多天）；否则把 paths（单组）包成一组
  const raw = o.pathGroups || (o.paths ? [o.paths] : []);
  const groups = [];
  raw.forEach((group) => {
    const out = [];
    // 一组里有多条"路段详情"（每站一段），把它们的 points 首尾相接
    (group || []).forEach((detail) => {
      const list = (detail && detail.points) || [];
      list.forEach((p) => {
        const ll = geo.toLL(p); // 统一转成 {lng, lat} 内部格式
        if (!ll) return;
        const last = out[out.length - 1];
        if (last && last.lng === ll.lng && last.lat === ll.lat) return; // 跳过重复点
        out.push(ll);
      });
    });
    if (out.length >= 2) groups.push(out); // 少于 2 个点连不成线，丢弃
  });
  return groups;
}

/**
 * samplesFromPath —— 在一条折线上按"弧长"均匀取观察点
 * 干什么：区别于 samples() 的直线插值，这里沿着真实的道路曲线取点。
 * 参数：
 *   - points：折线点列 [{lng,lat}, ...]
 *   - scan：可选的扫描参数（scanParams 的返回值），不传就现算
 * 返回值：观察点数组
 * 思路举例：路线总长 2000m，两端各留 150m 空白（margin），
 *          中间 1700m 分成 n 段，每段取中点（i+0.5 的位置）。
 *          若两点距离 < 120m 则去重，避免密集采样浪费请求。
 */
function samplesFromPath(points, scan) {
  if (!points || points.length < 2) return [];
  // cumulative：算出从起点到每个折点的累计距离，如 [0, 300, 700, ...]
  const cum = geo.cumulative(points);
  const length = cum[cum.length - 1]; // 最后一个累计值 = 全程长度
  if (!(length > 0)) return [];
  const params = scan || scanParams(length);
  // 两端留白不能超过总长的 10%（短路线自动缩小留白）
  const margin = Math.min(SAMPLE_MARGIN, length * 0.1);
  const span = Math.max(0, length - margin * 2);
  const out = [];
  for (let i = 0; i < params.n; i++) {
    // (i + 0.5) 取每段的中点；span=0（超短路线）时退化为取全程中点
    const s = span > 0 ? margin + ((i + 0.5) * span) / params.n : length / 2;
    // pointAt：根据累计距离数组，找出"沿折线走 s 米"落在哪个点
    const at = geo.pointAt(points, cum, s);
    if (!at) continue;
    // 与已选点距离太近（<120m）就跳过，避免重复采样
    if (out.some((x) => geo.distance(x, at.point) < 120)) continue;
    out.push(at.point);
  }
  return out;
}

/**
 * samplesFromGroups —— 多天折线统一采样
 * 干什么：把每天的折线按当天长度"公平分配"观察点名额。
 *         为什么要分组？如果 3 天的路线连成一条线采样，第二天末尾
 *         和第三天开头之间会凭空画一条"跨日直线"，采样点就飘到
 *         不存在的路上了。
 * 参数：groups 分组折线；scan 全局扫描参数（决定总名额 params.n）
 * 返回值：合并后的观察点数组（最多 SCAN_MAX 个）
 * 思路举例：3 天路线长度比 1:2:1，总名额 12 → 各分 3/6/3 个采样点。
 */
function samplesFromGroups(groups, scan) {
  if (!groups || !groups.length) return [];
  const lengths = groups.map((g) => geo.pathLength(g)); // 每组（每天）的长度
  // reduce 是数组方法：把所有元素"累加"成一个值。这里求总长
  const total = lengths.reduce((a, b) => a + b, 0);
  if (!(total > 0)) return [];
  const params = scan || scanParams(total);
  const out = [];
  groups.forEach((g, i) => {
    // 按长度占比分配名额，至少 1 个（Math.max(1, ...) 保证短天也有采样）
    const share = Math.max(1, Math.round((params.n * lengths[i]) / total));
    const list = samplesFromPath(g, { n: share, ds: params.ds, radius: params.radius });
    // 合并时再做一次近距离去重（不同天可能在同一区域采样）
    list.forEach((p) => {
      if (out.some((x) => geo.distance(x, p) < 120)) return;
      out.push(p);
    });
  });
  return out.slice(0, SCAN_MAX);
}

// ============================================================
// 第 4 区块：核心导出函数 candidates（并发取候选地标）
// ============================================================

/**
 * candidates —— 沿路线搜集"两侧候选地标"（本文件最核心的函数）
 * 干什么：把采样点逐个丢给高德周边搜索，收集返回的 POI，
 *         经过滤、去重、找最近站点后，打包成候选地标列表。
 * 什么时候被调用：utils/agent.js 在规划路线时调用，结果喂给 LLM 挑选。
 * 参数：
 *   - route：行程对象（含 days/stops）
 *   - coordOf：spot_id → [lng, lat] 的坐标查询函数
 *   - opts：选项对象，可带 paths/pathGroups（路网折线）、scan、可省略
 *   - cb：回调，收到候选数组
 *         [{ name, type, address, lng, lat, rating, photos, near, nearKm }]
 *         near/nearKm = 离它最近的行程站点名和距离（公里）
 * 返回：无（异步回调）
 * 整体流程：
 *   1. 有路网折线就沿折线采样，否则退回两站直线采样
 *   2. 用"并发 3 + 每 200ms 发一个"的流水线请求高德
 *   3. 连续 2 个观察点都没搜到地标 → 早停（说明这段路没什么可看的）
 *   4. 9 秒总超时兜底，到点强制收尾
 *   5. 收尾时过滤（4 个正则）、按名称去重、计算最近站点、最多留 40 个
 */
function candidates(route, coordOf, opts, cb) {
  // 允许省略 opts 直接传回调
  if (typeof opts === "function") {
    cb = opts;
    opts = {};
  }
  const o = opts || {};
  const groups = pathGroupsOf(o);
  const usePath = groups.length > 0; // 有路网折线就走精确模式
  // reduce 累加各组长度得到全程总长
  const totalLength = usePath ? groups.reduce((sum, g) => sum + geo.pathLength(g), 0) : 0;
  const scan = usePath ? (o.scan || scanParams(totalLength)) : null;
  const pts = usePath ? samplesFromGroups(groups, scan) : samples(route, coordOf);
  if (!pts.length) return cb([]);
  const radius = usePath ? scan.radius : 1000;

  // 先把所有行程站点收集成 [{name, c}]，收尾时用来计算"候选离哪个站最近"
  const stops = [];
  (route.days || []).forEach((d) =>
    (d.stops || []).forEach((st) => {
      const c = coordOf(st.spot_id);
      if (c) stops.push({ name: st.name || "", c: c });
    })
  );

  // —— 流水线状态变量 ——
  const collected = []; // 所有请求返回的原始 POI 汇总
  let cursor = 0;       // 下一个待请求的观察点下标
  let pending = 0;      // 正在飞行中（已发出未返回）的请求数
  let empty = 0;        // 连续"成功但无地标"的次数（早停用）
  let stopped = false;  // 是否已早停
  let done = false;     // 是否已结束（防止重复回调）

  // finish —— 收尾：过滤 + 去重 + 计算最近站点 + 回调
  const finish = () => {
    if (done) return; // 幂等保护：可能被超时定时器或流水线多次触发
    done = true;
    clearTimeout(timer); // 取消总超时定时器（正常完成时不需要了）
    // byName 用"去空格后的名称"做 key 实现按名去重
    const byName = {};
    collected.forEach((p) => {
      const name = String(p.name || "").replace(/\s+/g, ""); // \s+ 匹配所有空白字符
      if (!name || byName[name]) return; // 无名或已收录，跳过
      // 套用第 1 区块的 4 个正则过滤掉杂点
      if (BAD_NAME.test(name) || ROAD_NAME.test(name) || BAD_TYPE.test(p.type || "")) return;
      if (p.type && !KEEP_TYPE.test(p.type)) return;
      if (!isFinite(p.lng) || !isFinite(p.lat)) return; // 坐标无效的丢弃
      // 线性扫描找最近站点（stops 只有几个，不需要更复杂的算法）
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
        // Math.round(x*10)/10 是"保留 1 位小数"的经典写法
        nearKm: near ? Math.round(near.km * 10) / 10 : 0
      };
    });
    cb(Object.keys(byName).map((k) => byName[k]).slice(0, 40)); // 最多返回 40 个
  };
  // setTimeout 在 OVERALL 毫秒后强制调用 finish（总超时保险丝）
  const timer = setTimeout(finish, OVERALL);

  // 并发 3，但请求按 200ms 间隔排队；连续 2 次成功返回但没有地标才早停
  let nextAt = 0; // 下一个请求"最早允许发出"的时间戳
  const run = () => {
    if (done) return;
    // 只要"在途请求 < 3"且还有没处理的观察点，就继续补发请求
    while (!done && !stopped && pending < 3 && cursor < pts.length) {
      const p = pts[cursor++];
      pending++;
      const now = Date.now();
      // wait = 距离"允许发送"还差多少毫秒（排队削峰）
      const wait = Math.max(0, nextAt - now);
      // 更新下次允许发送的时间：不早于当前时间，再加 200ms 间隔
      nextAt = Math.max(now, nextAt) + REQUEST_GAP;
      setTimeout(() => {
        if (done) return;
        around(p, radius, (list) => {
          if (done) return;
          pending--;
          // null = 网络/配置失败，不计入“空地标”，也不触发早停
          if (list) {
            // push.apply(arr, list) 把 list 里的元素逐个追加进 arr（展开合并）
            collected.push.apply(collected, list);
            // some：只要有一个元素的类型命中白名单，就算"这附近有地标"
            const hasLandmark = list.some((x) => x.type && KEEP_TYPE.test(x.type));
            empty = hasLandmark ? 0 : empty + 1; // 有地标清零，没有就累加
            if (empty >= 2) stopped = true;      // 连续 2 次空 → 早停
          }
          run(); // 递归驱动：这个请求回来后立刻尝试补发下一个
        });
      }, wait);
    }
    // 所有请求都回来了，且（早停了 或 观察点用完了）→ 收尾
    if (pending === 0 && (stopped || cursor >= pts.length)) finish();
  };
  run();
}

// ============================================================
// 第 5 区块：必应 RSS 检索（故事素材）
// ============================================================

// HTML 实体对照表：RSS/XML 里 & 会被转义成 &amp; 等，读回来要还原
const ENT = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": "\"", "&#39;": "'", "&apos;": "'", "&nbsp;": " " };

/**
 * decode —— 把 XML/HTML 片段清洗成纯文本
 * 干什么：RSS 内容里混着标签、转义字符、CDATA 块，直接展示会乱码。
 * 处理顺序：去 CDATA 外壳 → 删所有 <标签> → 还原命名实体 → 还原数字实体
 *          → 压缩空白 → 去首尾空格。
 * 参数/返回：输入可能是任意值，输出保证是干净字符串。
 */
function decode(s) {
  return String(s || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1") // $1 = 括号里捕获的内容，即原样保留 CDATA 内部
    .replace(/<[^>]+>/g, " ")                      // 把所有 <...> 标签替换成空格
    .replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (m) => ENT[m] || m) // 查表还原实体
    .replace(/&#(\d+);/g, (m, n) => String.fromCharCode(+n)) // 数字实体如 &#20013; → 按码点转字符
    .replace(/\s+/g, " ")                          // 连续空白压成一个空格
    .trim();
}

/**
 * parseRss —— 用正则从必应 RSS 的 XML 文本中提取条目
 * 干什么：不引入 XML 解析库（小程序里也没有 DOMParser），
 *         直接用正则抠 <item> 块里的 title/link/description。
 * 参数：xml 字符串
 * 返回值：[{ title, url, snippet }]，snippet 截断到 320 字符防止过长
 * 小知识：[\s\S]*? 是"非贪婪匹配任意字符（含换行）"，
 *        /gi 里 g=全局匹配多个、i=忽略大小写。
 *        while ((m = re.exec(xml))) 是逐个提取匹配项的经典循环。
 */
function parseRss(xml) {
  const items = [];
  const re = /<item>([\s\S]*?)<\/item>/gi;
  let m;
  // exec 每次调用返回下一个匹配项（因为正则带 g 标志会记住上次位置），
  // 匹配不到时返回 null，循环自然结束
  while ((m = re.exec(xml))) {
    const block = m[1]; // 一个 <item> 块的内部文本
    // 在块内分别抠出标题、链接、摘要
    const t = /<title>([\s\S]*?)<\/title>/i.exec(block);
    const l = /<link>([\s\S]*?)<\/link>/i.exec(block);
    const d = /<description>([\s\S]*?)<\/description>/i.exec(block);
    const title = decode(t && t[1]); // t && t[1]：没匹配到就传 undefined，decode 兜底成 ""
    const url = decode(l && l[1]);
    if (!title || !url) continue; // 标题和链接缺一不可
    items.push({ title: title, url: url, snippet: decode(d && d[1]).slice(0, 320) });
  }
  return items;
}

/**
 * searchOne —— 向单个必应 RSS 地址发请求并解析结果
 * 干什么：search() 的最小执行单元。
 * 参数：url 完整请求地址；cb(list) 收到解析好的条目数组
 * 注意：dataType: "text" 很关键——告诉 wx.request 不要尝试把响应
 *       当 JSON 解析，RSS 是 XML 文本，默认 json 会解析失败。
 */
function searchOne(url, cb) {
  if (!wx.request) return cb([]);
  wx.request({
    url: url,
    method: "GET",
    timeout: 6000,
    dataType: "text", // 按纯文本接收 XML，再交给 parseRss 处理
    success(res) {
      const txt = typeof res.data === "string" ? res.data : "";
      cb(txt ? parseRss(txt) : []);
    },
    fail() { cb([]); } // 失败返回空数组，让上层 search() 尝试下一个域名
  });
}

/**
 * search —— 必应 RSS 检索（带域名降级）
 * 干什么：先试 cn.bing.com，拿不到结果再试 www.bing.com。
 * 参数：query 搜索词（中文即可）；cb(list) 收到条目数组
 * 返回：无（异步回调）
 * 小知识：encodeURIComponent 把中文、空格等特殊字符转成 %xx 形式，
 *        否则拼进 URL 会出错。
 */
function search(query, cb) {
  const q = encodeURIComponent(query);
  const urls = [
    "https://cn.bing.com/search?q=" + q + "&format=rss&setlang=zh-Hans", // format=rss 要求返回 RSS
    "https://www.bing.com/search?q=" + q + "&format=rss&setlang=zh-Hans"
  ];
  let i = 0;
  // step 递归：当前域名有结果就回调，没结果就试下一个，都失败回调 []
  const step = () => {
    if (i >= urls.length) return cb([]);
    searchOne(urls[i++], (list) => (list.length ? cb(list) : step()));
  };
  step();
}

/**
 * searchSpot —— 搜某个景点的故事素材（导出函数）
 * 干什么：用两个不同的搜索词各搜一轮，合并去重后返回，给 LLM 当写作素材。
 * 什么时候被调用：utils/agent.js 生成景点讲解词之前。
 * 参数：name 景点名称；cb(list) 收到 [{title, url, snippet}]，最多 8 条
 * 返回：无（异步回调）
 * 思路举例：搜"明堂天堂 历史 典故 来历"和"明堂天堂 故事 传说 洛阳"，
 *          两轮结果按 url 去重（seen 对象当"已见过"的集合用），
 *          避免同一篇文章被两个搜索词都命中而重复。
 */
function searchSpot(name, cb) {
  // 两个角度的查询词：一个偏史实，一个偏传说故事
  const queries = [name + " 历史 典故 来历", name + " 故事 传说 洛阳"];
  const out = [];
  let i = 0;
  const step = () => {
    if (i >= queries.length) {
      // 两轮都跑完，按 url 去重：filter 时第一次见到的 url 保留，重复的丢弃
      const seen = {};
      const list = out.filter((x) => {
        if (seen[x.url]) return false;
        seen[x.url] = true;
        return true;
      });
      return cb(list.slice(0, 8));
    }
    // 串行执行（一轮回来再发下一轮），避免同时打两个请求被限流
    search(queries[i++], (list) => {
      out.push.apply(out, list); // 把本轮结果追加进总池
      step();
    });
  };
  step();
}

// ============================================================
// 第 6 区块：图片兜底搜索
// ============================================================

/**
 * imageSearch —— 从高德没给图时，去必应图片搜索"抠"一张图（导出函数）
 * 干什么：直接请求必应图片搜索页的 HTML，用正则提取真实图片地址。
 * 什么时候被调用：utils/agent.js 里景点缺配图时的兜底。
 * 参数：name 景点名；cb(url) 收到图片地址，找不到返回 ""
 * 返回：无（异步回调）
 * 为什么这么做：必应图片搜索不需要 API key，白嫖；但返回的是 HTML
 *              而非结构化数据，所以只能靠正则从页面里"刮"出图片链接。
 *              页面结构变了就可能失效——这也是它只做兜底的原因。
 */
function imageSearch(name, cb) {
  const q = String(name || "").trim();
  if (!q || typeof wx === "undefined" || !wx.request) return cb("");
  const query = encodeURIComponent(q + " 洛阳"); // 加"洛阳"限定，减少重名干扰
  const urls = [
    "https://cn.bing.com/images/search?q=" + query + "&form=HDRSC2&first=1",
    "https://www.bing.com/images/search?q=" + query + "&form=HDRSC2&first=1"
  ];
  // pick —— 从一段 HTML 里提取候选图片地址，返回第一张（或 ""）
  const pick = (html) => {
    if (!html) return "";
    const found = [];
    // push —— 清洗一个 URL：还原被转义的 \/，http 升级 https，
    //         只保留合法 https 链接且未重复的
    const push = (u) => {
      const v = String(u || "").replace(/\\\//g, "/").replace(/^http:/i, "https:");
      if (/^https:\/\//i.test(v) && found.indexOf(v) < 0) found.push(v);
    };
    // 主策略：必应结果卡片 class 含 iusc，其 m="..." 属性是一段 JSON，
    // 里面 turl/murl 字段就是原图地址
    const re = /class="[^"]*iusc[^"]*"[^>]*m="([^"]+)"/g;
    let m;
    while ((m = re.exec(html)) && found.length < 6) {
      try {
        // m 属性值里的引号被转义过，先 decode 还原再 JSON.parse
        const obj = JSON.parse(decode(m[1]));
        push(obj.turl || obj.murl);
      } catch (e) {} // 单条解析失败不影响其他，静默跳过
    }
    // 备用策略：主正则没抓到，就直接全文找 turl/murl 字段
    if (!found.length) {
      const re2 = /(?:turl|murl)(?:&quot;|")\s*:\s*(?:&quot;|")(https?:[^"&]+)/g;
      while ((m = re2.exec(html)) && found.length < 6) push(m[1]);
    }
    return found[0] || "";
  };
  // 域名降级循环：cn.bing 拿不到图就换 www.bing，都没有则回调 ""
  let i = 0;
  const step = () => {
    if (i >= urls.length) return cb("");
    wx.request({
      url: urls[i++],
      method: "GET",
      timeout: 6000,
      dataType: "text", // 同样按文本接收 HTML 页面
      success(res) {
        const url = pick(typeof res.data === "string" ? res.data : "");
        if (url) return cb(url); // 拿到图就立刻返回，不再试下一个域名
        step();
      },
      fail: step // 请求失败直接试下一个域名
    });
  };
  step();
}

// ============================================================
// 第 7 区块：导出
// ============================================================
// module.exports 决定别的文件 require("./explore") 时能拿到什么。
// 其余函数（samples、around、search 等）是内部辅助，不对外暴露。
module.exports = { candidates, searchSpot, imageSearch };
