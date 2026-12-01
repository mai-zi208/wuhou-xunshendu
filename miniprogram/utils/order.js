/**
 * ============================================================
 * order.js —— 游览顺序优化器（把站点排成一条不走回头路的路线）
 * ============================================================
 *
 * 【这个文件是干什么的？】
 * 智能体选好景点后，景点的先后顺序可能是乱的：比如从应天门出发，
 * 却先安排去城东的龙门石窟，再折回城西的牡丹园——白白多走几十公里。
 * 本文件负责把每天的站点重新排序，目标是：
 *   首站离出发点近 + 单日整体单向推进 + 路线不自交（不走回头路）。
 * 算法组合：极角扫描给初始顺序 → 凸包挑首站 → 2-opt/Or-opt 反复优化。
 *
 * 【关键概念】
 * - TSP（旅行商问题）：给定若干城市，找一条"访问所有城市且总路程最短"
 *   的路径。这是数学上出了名的难题（精确解极慢），所以实践中用
 *   "启发式算法"——先快速造一个不错的初始解，再局部改进。
 * - 2-opt：局部改进手法。把路径中间的一段"翻转"（倒着走），
 *   如果翻转后总路程变短就接受。像把一段打结的绳子解开。
 * - Or-opt：另一种局部改进。把某个站点"摘出来"插到别的位置试试。
 * - 极角排序：以所有点的中心为原点，按每个点的"方位角"排序，
 *   得到一条绕中心一圈的螺旋状初始路线。
 * - 凸包（Convex Hull）：把最外圈一圈点用橡皮筋箍起来形成的多边形。
 *   凸包上的点一定是"边缘站点"，适合当起点。
 * - 贪心算法：每一步都选"当前看起来最好"的选择，不回头。
 *
 * 【谁在用？】
 * - utils/agent.js：require 本文件，用 anchorRoute() 逐日重排整条路线。
 *
 * 注意：本文件是「纯函数」集合——不调用任何 wx API、不读写缓存，
 * 只做数学计算，输入坐标输出顺序。这让它可以脱离微信环境单独测试。
 */

// 导入几何工具：distance 算两点距离（米）、bearing 算方位角、
// angleDiff 算角度差、toLL 把各种坐标格式统一成 {lng, lat}
const geo = require("./geo");

// ============================================================
// 第 1 区块：时间换算与坐标解析的小工具
// ============================================================

const DEFAULT_GAP = 5; // 站间缓冲（分钟）：到站后缓一缓再出发
const DEFAULT_DWELL = 120; // 缺失停留时长时的默认值（分钟）：默认每站玩 2 小时
const MAX_DWELL = 240; // 单站停留上限 4 小时
const MIN_DWELL = 30; // 单站停留下限 30 分钟

/**
 * toMin —— 把 "09:30" 这样的时间字符串换算成"从 0 点起的分钟数"
 * 干什么：时间字符串不能直接加减，先转成数字才好计算。
 * 参数：t 形如 "HH:MM" 的字符串
 * 返回值：分钟数（数字）；格式不对返回 null
 * 小知识：正则 ^([01]\d|2[0-3]):([0-5]\d)$ 精确限定合法时间——
 *        小时只能是 00-23，分钟只能是 00-59，防止脏数据混进来。
 */
function toMin(t) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(t || ""));
  return m ? +m[1] * 60 + +m[2] : null; // +m[1] 把字符串转成数字
}

/**
 * toTime —— toMin 的逆操作：分钟数 → "HH:MM" 字符串
 * 参数：m 分钟数（可能超过一天，会被夹住）
 * 返回值：如 "09:30"
 * 细节：Math.min(m, 23*60+30) 限制最晚 23:30 离开，padStart(2,"0")
 *       给个位数补前导零（"9" → "09"）。
 */
function toTime(m) {
  const v = Math.max(0, Math.min(m, 23 * 60 + 30));
  return String(Math.floor(v / 60)).padStart(2, "0") + ":" + String(v % 60).padStart(2, "0");
}

// ============================================================
// 第 2 区块：坐标与几何基础
// ============================================================

/**
 * resolveCoord —— 从一个站点对象里"想尽办法"解析出坐标
 * 干什么：不同来源的站点数据格式不一，这里做统一适配。
 * 参数：
 *   - coordOf：可能是函数（coordOf(id) 查表），也可能是对象映射 {id:[lng,lat]}，
 *              也可能干脆是 null（那就只能靠站点自带坐标）
 *   - stop：站点对象
 * 返回值：{ lng, lat } 或 null
 * 思路：按"外部提供的优先、自带的兜底"顺序依次尝试 4 种来源。
 */
function resolveCoord(coordOf, stop) {
  if (!stop) return null;
  const key = stop.spot_id || stop.id; // 站点 ID 字段名不统一，两个都试
  if (typeof coordOf === "function") {
    const c = geo.toLL(coordOf(key)); // 方式一：调用查询函数
    if (c) return c;
  } else if (coordOf && typeof coordOf === "object" && key && coordOf[key]) {
    const c = geo.toLL(coordOf[key]); // 方式二：把 coordOf 当字典直接查
    if (c) return c;
  }
  if (stop.coords) return geo.toLL(stop.coords); // 方式三：站点自带 coords 字段
  return geo.toLL(stop); // 方式四：站点对象本身就是坐标（toLL 内部识别 lng/lat）
}

/**
 * centroid —— 求一组点的"平均中心点"
 * 干什么：算极角排序时的"原点"。把所有经纬度加起来除以个数。
 * 参数：points 形如 [{lng, lat}, ...]
 * 返回值：中心点 { lng, lat }
 */
function centroid(points) {
  let lng = 0;
  let lat = 0;
  points.forEach((p) => {
    lng += p.lng;
    lat += p.lat;
  });
  return { lng: lng / points.length, lat: lat / points.length };
}

/**
 * project —— 把经纬度换算成"局部平面坐标（米）"
 * 干什么：经纬度是球面坐标，不能直接算角度和凸包；在小范围内
 *         可以近似当成平面——以中心点为原点，换算成 x/y 米制坐标。
 * 参数：points 经纬度点列
 * 返回值：每个点附加 x、y 字段的新数组（原经纬度保留，方便换算回去）
 * 小知识：111320 ≈ 地球每 1 度纬线的米数（111.32km/度）。
 *        经度方向每度的实际距离随纬度增大而缩短，所以乘 cos(纬度) 修正。
 *        注意：这个近似只在"一个城市范围内"成立，跨洲就不准了。
 */
function project(points) {
  const c = centroid(points); // 先定中心当原点
  const cosLat = Math.cos(c.lat * (Math.PI / 180)); // 纬度转弧度后取余弦
  return points.map((p) => ({
    lng: p.lng,
    lat: p.lat,
    x: (p.lng - c.lng) * 111320 * cosLat, // 东西方向（米）
    y: (p.lat - c.lat) * 111320 // 南北方向（米）
  }));
}

/**
 * cross —— 二维向量叉积（判断三点转向方向的数学工具）
 * 干什么：算向量 o→a 与 o→b 的叉积。结果 >0 表示 b 在 o→a 的左侧
 *         （逆时针转），<0 表示在右侧（顺时针/右转）。凸包算法靠它判断
 *         "该不该把上一个点踢出去"。
 */
function cross(o, a, b) {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

/**
 * hullIndices —— 求凸包顶点的下标（Andrew 单调链算法）
 * 干什么：找出"最外圈"的点。为什么首站要选凸包点？因为内圈的点
 *         当起点必然要往外走再绕回来，容易走回头路。
 * 参数：points 已经过 project() 换算的平面点列
 * 返回值：凸包顶点在原数组中的下标列表
 * 思路举例：想象一堆钉子上蒙橡皮筋，橡皮筋贴到的钉子就是凸包顶点。
 *          算法先把点按 x 排序，然后从左到右扫一遍"绷下边界"（lower），
 *          再从右到左扫一遍"绷上边界"（upper）：每次加入新点，若导致
 *          "右转"（cross <= 0）就弹出上一个点，直到变"左转"为止。
 *          最后两段拼接（各自 pop 掉重复的端点）即得凸包。
 */
function hullIndices(points) {
  if (points.length <= 2) return points.map((p, i) => i); // 1~2 个点谈不上凸包，全是顶点
  // 按 x 升序（x 相同按 y），i 记录原始下标以便返回
  const sorted = points
    .map((p, i) => ({ x: p.x, y: p.y, i: i }))
    .sort((a, b) => a.x - b.x || a.y - b.y); // 排序比较函数：返回负/0/正决定先后
  const lower = [];
  sorted.forEach((p) => {
    // 维护"左转"性质：一旦新点造成右转或共线（<=0），弹出上一个点
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  });
  const upper = [];
  for (let i = sorted.length - 1; i >= 0; i--) { // 反向再扫一遍得上边界
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop(); // 去掉首尾重复端点（上下边界共享最左最右两点）
  upper.pop();
  return lower.concat(upper).map((p) => p.i);
}

// ============================================================
// 第 3 区块：路线打分与局部优化算法
// ============================================================

/**
 * pathCost —— 按给定顺序计算总路程（米）
 * 干什么：评价一个排序"好不好"的基础指标——总里程。
 * 参数：
 *   - order：访问顺序，是下标数组，如 [2,0,3,1] 表示先访问 points[2]
 *   - points：点列
 *   - start：出发点（可空）。有 start 时把"出发点到首站"也算进成本
 * 返回值：总距离米数
 */
function pathCost(order, points, start) {
  if (!order.length) return 0;
  let total = start ? geo.distance(start, points[order[0]]) : 0;
  for (let i = 0; i < order.length - 1; i++) {
    total += geo.distance(points[order[i]], points[order[i + 1]]);
  }
  return total;
}

// 转向惩罚：连续两段方向夹角超过 90° 时按超出部分计费，抑制“先东后西”
const TURN_PENALTY_M = 1200; // 每超出 90° 折算的米数

/**
 * turnPenalty —— 统计路线里"急转弯"的严重程度
 * 干什么：光看总里程不够——一条 10km 但来回折返的路线，体验远不如
 *         8km 一路向前的路线。夹角 >90° 的转弯视为"折返倾向"。
 * 参数：order 下标顺序；points 点列
 * 返回值：惩罚分（无量纲），每转 180°（完全掉头）记 1 分
 * 思路举例：bearing() 算"从 A 到 B 面朝哪个方向（0°=北, 90°=东）"。
 *          进段朝东(90°)、出段朝西(270°)，夹角 180° → 惩罚 (180-90)/90 = 1。
 */
function turnPenalty(order, points) {
  if (order.length < 3) return 0; // 至少 3 个点才有"转弯"可言
  // 只约束站与站之间；从出发点到首站的接近角不算折返
  const seq = order.map((i) => points[i]);
  let penalty = 0;
  for (let i = 1; i < seq.length - 1; i++) {
    const inBearing = geo.bearing(seq[i - 1], seq[i]); // 进入本站的方向
    const outBearing = geo.bearing(seq[i], seq[i + 1]); // 离开本站的方向
    const t = Math.abs(geo.angleDiff(outBearing, inBearing)); // 方向夹角（0~180）
    if (t > 90) penalty += (t - 90) / 90;
  }
  return penalty;
}

/**
 * scoreOrder —— 给一个排序打总分（越小越好）
 * 干什么：把"总里程"和"折返惩罚"合成一个可比较的分数。
 * 公式：score = 里程(米) + 1200 × 折返惩罚分
 *       即一次 180° 大掉头 ≈ 多走 1200 米，用里程来"赎罪"。
 */
function scoreOrder(order, points, start) {
  return pathCost(order, points, start) + TURN_PENALTY_M * turnPenalty(order, points);
}

/**
 * twoOpt —— 2-opt 局部优化：尝试翻转中间段
 * 干什么：反复枚举所有 (i, j) 组合，把第 i 到 j 站"倒着走"，
 *         只要总分变低就接受，直到没有可改进为止。
 * 参数：order 初始顺序；maxIter 最多迭代轮数（默认 40，防止死循环）
 * 返回值：{ order, cost, score }
 * 思路举例：顺序 A→B→C→D→E，翻转 B~D 段得到 A→D→C→B→E。
 *          如果原路径里 B→C 段和 D→E 段在地图上交叉，翻转后
 *          交叉被解开，总里程必然变短（几何事实：交叉必然不优）。
 * 细节：i 从 1 开始——首站固定不动（首站由外层凸包逻辑挑选）。
 *       slice().concat().reverse() 是"不改原数组、生成新候选"的函数式写法。
 */
function twoOpt(order, points, start, maxIter) {
  let best = order.slice(); // slice() 复制一份，不污染调用方的数组
  let bestScore = scoreOrder(best, points, start);
  let improved = true;
  let iter = 0;
  // 只要这一轮还有改进就再来一轮；iter 兜底防止无限循环
  while (improved && iter++ < (maxIter || 40)) {
    improved = false;
    for (let i = 1; i < best.length - 1; i++) {
      for (let j = i + 1; j < best.length; j++) {
        // 拼接三段：前段不变 + 中段翻转 + 尾段不变
        const cand = best.slice(0, i).concat(best.slice(i, j + 1).reverse(), best.slice(j + 1));
        const score = scoreOrder(cand, points, start);
        // -1e-6 是浮点容差：分数必须"真的更低"才算改进，避免舍入误差导致震荡
        if (score < bestScore - 1e-6) {
          best = cand;
          bestScore = score;
          improved = true;
        }
      }
    }
  }
  return { order: best, cost: pathCost(best, points, start), score: bestScore };
}

/**
 * orOpt —— Or-opt 局部优化：把单个站挪到别的位置
 * 干什么：2-opt 只能翻转，改不了"某个站放错了位置"的情况；
 *         Or-opt 把每个站摘出来插到每个可能的位置试试。
 * 参数/返回：同 twoOpt；maxIter 默认 30
 * 思路举例：顺序 A→B→C→D，把 C 摘出来（rest=A→B→D），
 *          尝试插到 D 后面得到 A→B→D→C，若更优就接受。
 * 细节：k 从 1 开始同样是为了保护首站；p 从 1 开始保证不会插回头站之前。
 */
function orOpt(order, points, start, maxIter) {
  let best = order.slice();
  let bestScore = scoreOrder(best, points, start);
  let improved = true;
  let iter = 0;
  while (improved && iter++ < (maxIter || 30)) {
    improved = false;
    for (let k = 1; k < best.length; k++) {
      const node = best[k]; // 被摘出来的站
      const rest = best.slice(0, k).concat(best.slice(k + 1)); // 摘掉后剩下的序列
      for (let p = 1; p <= rest.length; p++) {
        // 插回 rest 的第 p 个位置
        const cand = rest.slice(0, p).concat([node], rest.slice(p));
        const score = scoreOrder(cand, points, start);
        if (score < bestScore - 1e-6) {
          best = cand;
          bestScore = score;
          improved = true;
        }
      }
    }
  }
  return { order: best, cost: pathCost(best, points, start), score: bestScore };
}

/**
 * optimize —— 交替执行 2-opt 和 Or-opt 直到收敛
 * 干什么：两种手法各有盲区，交替使用效果更好：
 *         2-opt 解开交叉 → Or-opt 挪错位的站 → 再 2-opt ……
 * 参数：order 初始顺序；points 点列；start 出发点
 * 返回值：{ order, cost, score }
 * 细节：最多 5 轮；若一整轮下来分数没下降就提前 break（收敛了）。
 */
function optimize(order, points, start) {
  let best = order.slice();
  let score = scoreOrder(best, points, start);
  for (let cycle = 0; cycle < 5; cycle++) {
    const a = twoOpt(best, points, start);
    const b = orOpt(a.order, points, start);
    if (b.score < score - 1e-6) {
      best = b.order;
      score = b.score;
    } else {
      // 没改进：接受本轮结果（顺序可能变了但分数持平）并停止
      best = b.order;
      score = b.score;
      break;
    }
  }
  return { order: best, cost: pathCost(best, points, start), score: score };
}

// ============================================================
// 第 4 区块：总调度 orderPoints（极角排序 + 首站择优）
// ============================================================

/**
 * orderPoints —— 对一组坐标点排序，给出最优游览下标顺序
 * 干什么：本文件的"主算法"。分三步：
 *   1. 极角排序造初始环：算每个点相对中心的方位角，按角度排一圈
 *   2. 首站候选：凸包上的每个顶点都轮流当一次首站
 *   3. 每个首站再试"顺时针/逆时针"两个方向，各跑 optimize()，
 *      用总分（里程+转向惩罚）选出全局最优
 * 参数：
 *   - points：坐标点列（任意格式，内部用 geo.toLL 统一）
 *   - start：出发点（用户位置/前一天末站），可空
 *   - opts：预留选项（当前未使用）
 * 返回值：{ order: 下标数组, cost: 总里程米, score: 总分 }
 * 思路举例：5 个点绕中心一圈，极角排序得到 [0,3,1,4,2]；
 *          若凸包顶点是 0/1/2，则分别以 0、1、2 为首站各试正反两向，
 *          共 6 个种子解，optimize 后取分数最低者。
 * 为什么要试所有凸包顶点而不是只挑离出发点最近的？
 *   最近的首站可能把路线"堵"在中间，综合里程反而更长。
 */
function orderPoints(points, start, opts) {
  // 统一坐标格式并过滤无效点；不足 2 个点无需排序，原样返回
  const list = (points || []).map(geo.toLL).filter(Boolean);
  if (list.length < 2) return { order: list.map((p, i) => i), cost: 0 };

  const xy = project(list); // 转成平面米制坐标
  // atan2(y, x) 返回点相对原点的方位角（-π ~ π）；r 是到中心的距离
  const items = xy.map((p, i) => ({
    i: i,
    angle: Math.atan2(p.y, p.x),
    r: Math.sqrt(p.x * p.x + p.y * p.y)
  }));
  // 排序比较函数：先按角度（绕圈顺序），角度相同按半径（近的在前）
  items.sort((a, b) => a.angle - b.angle || a.r - b.r);

  // 首站：不只看“最近凸包顶点”，而是每个凸包顶点都试一次，
  // 正反两个方向都做 2-opt/Or-opt，再用“里程 + 转向惩罚”择优。
  const hull = hullIndices(xy);
  const anchor = geo.toLL(start); // 出发点统一格式（可为 null）
  // 候选池 = 凸包顶点；凸包退化（点太少）时所有点都当候选
  const pool = hull.length >= 2 ? hull : list.map((p, i) => i);
  let best = null;

  pool.forEach((first) => {
    // 把极角环"旋转"到以 first 开头：[a,b,c,d] 中选 c → [c,d,a,b]
    const pos = items.findIndex((x) => x.i === first);
    if (pos < 0) return;
    const rotated = items.slice(pos).concat(items.slice(0, pos)).map((x) => x.i);
    // 反向环：首站不动，其余倒序（相当于绕圈反方向走）
    const reversed = [rotated[0]].concat(rotated.slice(1).reverse());
    [rotated, reversed].forEach((seed) => {
      const res = optimize(seed, list, anchor);
      if (!best || res.score < best.score) {
        best = { order: res.order, cost: res.cost, score: res.score };
      }
    });
  });

  // 理论上不会发生（pool 非空），兜底：直接优化极角序
  if (!best) {
    const res = optimize(items.map((x) => x.i), list, anchor);
    best = { order: res.order, cost: res.cost, score: res.score };
  }
  return { order: best.order, cost: best.cost, score: best.score };
}

// ============================================================
// 第 5 区块：时间轴重排
// ============================================================

/**
 * dwellOf —— 读出某站的"停留时长"（分钟）
 * 干什么：从 arrive/leave 时间字符串推算停留多久。
 * 返回值：分钟数；时间缺失或不合法时用 DEFAULT_DWELL(120) 兜底。
 * 细节：Math.max(MIN_DWELL, Math.min(MAX_DWELL, ...)) 把停留夹在
 *       [30, 240] 分钟之间，防止异常数据（如 leave < arrive 或停 10 小时）。
 */
function dwellOf(stop) {
  const a = toMin(stop && stop.arrive);
  const l = toMin(stop && stop.leave);
  if (a != null && l != null && l > a) return Math.max(MIN_DWELL, Math.min(MAX_DWELL, l - a));
  return DEFAULT_DWELL;
}

/**
 * legMinutes —— 估算两站之间的交通耗时（分钟）
 * 干什么：重排时间轴时需要知道"路上花多久"。
 * 参数：a、b 两个坐标点；mode 交通方式（"driving" 驾车，否则步行）
 * 返回值：分钟数，至少 5 分钟
 * 速度取值：驾车约 300 米/分钟（=18km/h 市区均速）；
 *           步行约 72 米/分钟（=4.3km/h 正常步速）；
 *           步行但超过 1.8km 时建议打车，也按 300 米/分钟算。
 */
function legMinutes(a, b, mode) {
  const d = geo.distance(a, b);
  if (!isFinite(d)) return DEFAULT_GAP; // 距离算不出（坐标异常）就用默认缓冲
  const speed = mode === "driving" ? 300 : d > 1800 ? 300 : 72;
  return Math.max(5, Math.round(d / speed));
}

/**
 * applyTimes —— 按新顺序重算每站的到达/离开时间
 * 干什么：顺序变了，原来的时间轴就作废了，这里从起始时间开始
 *         一站一站往后推：到达 → 停留 → 缓冲 → 赶路 → 下一站。
 * 参数：
 *   - stops：已按新顺序排列的站点对象数组（会原地修改 arrive/leave）
 *   - points：与 stops 对齐的坐标数组
 *   - opts：可带 gapMin（站间缓冲）、mode（交通方式）
 *   - startTime：首站到达时间字符串，缺失默认 08:30
 * 返回值：同一个 stops 引用（原地修改）
 * 注意：函数直接改 st.arrive/st.leave，所以 orderStops 特意保持
 *       站点对象引用不变——页面里持有的对象能"自动"看到新时间。
 */
function applyTimes(stops, points, opts, startTime) {
  const o = opts || {};
  const gap = o.gapMin == null ? DEFAULT_GAP : o.gapMin;
  let cursor = toMin(startTime) == null ? 8 * 60 + 30 : toMin(startTime); // cursor = 当前时刻（分钟）
  stops.forEach((st, i) => {
    const dwell = dwellOf(st);
    st.arrive = toTime(cursor);          // 到达 = 当前时刻
    st.leave = toTime(cursor + dwell);   // 离开 = 到达 + 游玩
    cursor += dwell + gap;               // 加上游玩和缓冲
    if (i < stops.length - 1 && points[i] && points[i + 1]) {
      cursor += legMinutes(points[i], points[i + 1], o.mode); // 再加赶路时间
    }
  });
  return stops;
}

// ============================================================
// 第 6 区块：对外导出函数
// ============================================================

/**
 * orderStops —— 对一天的行程站点排序（面向业务的封装）
 * 干什么：把 orderPoints 的数学结果应用到真实 stops 对象上，
 *         并处理坐标缺失等异常情况。
 * 什么时候被调用：anchorRoute() 逐日调用；utils/agent.js 离线兜底也会用。
 * 参数：
 *   - stops：站点对象数组（含 spot_id/name/arrive/leave 等）
 *   - start：出发点坐标（任意格式）
 *   - coordOf：坐标查询函数/映射（见 resolveCoord）
 *   - opts：{ startTime, mode, gapMin, preserveTimes }
 * 返回值：{ stops: 新顺序数组, changed: 是否真的变了顺序,
 *          length: 新总里程, originalLength: 原总里程, reason: 跳过原因 }
 * 关键设计：新数组里装的还是【原来的对象引用】，只是换了顺序、
 *           改了时间字段——页面持有的对象不会被替换掉。
 */
function orderStops(stops, start, coordOf, opts) {
  const list = stops || [];
  if (list.length < 2) {
    // 只有 0~1 站没什么可排的，reason:"few" 告诉调用方跳过原因
    return { stops: list.slice(), changed: false, length: 0, originalLength: 0, reason: "few" };
  }
  const points = [];
  for (let i = 0; i < list.length; i++) {
    const c = resolveCoord(coordOf, list[i]);
    if (!c) {
      // 任何一个站缺坐标就整体放弃重排（宁可不排也不排错）
      return { stops: list.slice(), changed: false, length: 0, originalLength: 0, reason: "coord" };
    }
    points.push(c);
  }

  const res = orderPoints(points, start, opts);
  // 用下标把排序结果映射回原始站点对象（保持引用！）
  const ordered = res.order.map((i) => list[i]);
  // 原顺序的总里程，用于日志对比"优化前→优化后"
  const originalLength = pathCost(list.map((p, i) => i), points, geo.toLL(start));
  // some：只要有一个位置的下标和原来不同，就说明顺序变了
  const changed = res.order.some((v, i) => v !== i);
  // 顺序变了且调用方没要求保留原时间（preserveTimes 默认保留=重算时间）
  if (changed && !(opts && opts.preserveTimes === false)) {
    applyTimes(ordered, res.order.map((i) => points[i]), opts, (opts && opts.startTime) || (list[0] && list[0].arrive));
  }
  return { stops: ordered, changed: changed, length: res.cost, originalLength: originalLength, reason: "" };
}

/**
 * anchorRoute —— 对整条多日行程逐日重排（最常用的导出入口）
 * 干什么：第一天以用户当前位置为锚点排序；
 *         第二天以第一天最后一站为锚点排序……逐日传递。
 * 什么时候被调用：utils/agent.js 在智能体产出路线后、或离线兜底生成路线后。
 * 参数：
 *   - route：{ days: [ { stops: [...] }, ... ] } 完整行程
 *   - opts：{ location: 用户位置, coordOf: 坐标查询, startTime, mode, gapMin,
 *            preserveTimes, dayStarts: 每天预设出发点 }
 * 返回值：同一个 route 引用（原地修改 day.stops）
 * 细节：day.legs = [] 清空旧的路段详情——顺序变了，之前请求的
 *       高德路径折线不再适用，需要重新获取。
 */
function anchorRoute(route, opts) {
  const o = opts || {};
  if (!route || !Array.isArray(route.days)) return route; // 结构不对原样返回
  let start = geo.toLL(o.location); // 首日锚点 = 用户位置

  route.days.forEach((day, di) => {
    const stops = day.stops || [];
    if (stops.length >= 2) {
      const res = orderStops(stops, start, o.coordOf, {
        startTime: (stops[0] && stops[0].arrive) || o.startTime, // 尽量沿用当天原出发时间
        mode: o.mode,
        gapMin: o.gapMin,
        preserveTimes: o.preserveTimes
      });
      // 日志用：把排前排后的 spot_id 串成 "a>b>c" 方便肉眼对比
      const before = stops.map((s) => s.spot_id).join(">");
      const after = res.stops.map((s) => s.spot_id).join(">");
      if (res.changed) {
        day.stops = res.stops;
        day.legs = []; // 顺序变了，旧路段作废，待上层重新请求路径
        console.info(
          "[order] 第" + (di + 1) + "日 " + before + " ⇒ " + after +
          " (" + Math.round(res.originalLength) + "→" + Math.round(res.length) + "m)"
        );
      } else if (res.reason) {
        // 跳过原因（"few" 站太少 / "coord" 缺坐标）记日志，方便排查
        console.warn("[order] 第" + (di + 1) + "日跳过：" + res.reason);
      } else {
        console.info("[order] 第" + (di + 1) + "日保持原序 " + after);
      }
    }
    // 关键：把"锚点"传递到下一天——今天的最后一站就是明天的出发点。
    // 若末站坐标缺失，退而求其次用调用方预设的次日出发点 dayStarts。
    const last = (day.stops || [])[day.stops.length - 1];
    const c = resolveCoord(o.coordOf, last);
    if (c) start = c;
    else if (o.dayStarts && o.dayStarts[di + 1]) start = geo.toLL(o.dayStarts[di + 1]);
  });

  return route; // 原地修改后返回同一个对象，方便链式调用
}

/**
 * pathLengthOf —— 计算当前顺序下的总路程（米）
 * 干什么：不参与排序，只做"验收"——回放或测试时验证路线长度。
 * 参数：stops 站点数组；start 出发点；coordOf 坐标查询
 * 返回值：总里程米数；任一站点缺坐标返回 null（表示"算不了"）
 */
function pathLengthOf(stops, start, coordOf) {
  const points = [];
  for (let i = 0; i < (stops || []).length; i++) {
    const c = resolveCoord(coordOf, stops[i]);
    if (!c) return null;
    points.push(c);
  }
  // 下标 0,1,2... 即"保持当前顺序"，pathCost 按此顺序累加距离
  return pathCost(points.map((p, i) => i), points, geo.toLL(start));
}

// ============================================================
// 第 7 区块：导出
// ============================================================
// 对外提供的能力清单：
// - anchorRoute：整条路线逐日重排（agent.js 主入口）
// - orderStops / orderPoints：单日/纯点集排序
// - pathLengthOf / pathCost：里程计算（验收用）
// - hullIndices / resolveCoord：几何工具（spatial.js 等复用）
module.exports = {
  orderPoints,
  orderStops,
  anchorRoute,
  pathLengthOf,
  pathCost,
  hullIndices,
  resolveCoord
};
