/**
 * ============================================================
 * spatial.js —— 「空间理解」模块：把路线变成大模型能读的文字简报
 * ============================================================
 *
 * 【这个文件是干什么的？】
 * 它在 geo.js 的数学工具之上，解决四个更「高级」的空间问题：
 *   1. 视野终点（pickViewEnd）：用户站在起点、有 3 小时预算，
 *      朝哪个方向走「最值回票价」？（比如一路向东能看到关林）
 *   2. 沿线取名（namesAlongPath）：路线两侧哪些地名值得在讲解里念出来？
 *   3. 左右判定（projectPois）：每个景点在路线的左边还是右边、离路多远？
 *   4. L0 文本简报（buildBrief）：把以上空间事实压缩成一段结构化文字，
 *      作为「事实依据」喂给大模型（LLM），让它写讲解时不会瞎编方位和距离。
 *
 * 【关键概念】
 * - POI：Point of Interest（兴趣点），地图上「值得标注的地方」的统称
 *   （景点、寺庙、博物馆……）。
 * - 基础景点 vs 外部候选：42 个精校景点（data/spots.js + coords.js）叫「基础」；
 *   从高德搜索拿回来的 POI 叫「外部」（extra）。外部数据质量没保证，
 *   算价值时要打 6 折（见 EXTRA_WEIGHT）。
 * - L0 简报：Level 0 = 纯事实层。同样的输入必须产出逐字一致的结果，
 *   这样大模型引用它才可靠（防幻觉的「锚」）。
 * - GCJ-02：火星坐标系，与微信定位、高德一致（详见 geo.js 文件头）。
 *
 * 【谁在用？】
 *   - tools/spatial-poc.js：开发验证脚本（node 运行，输出简报和地图图片）
 *   - utils/explore.js：沿路扫描的采样参数与本文件 scanParams「同口径」
 *   - 智能体链路中，本文件产出的简报会作为讲解生成的事实层输入
 */

// 空间表示：视野终点、沿线取名、左右判定、道路段与 L0 文本简报。
// 纯函数，不依赖 wx；候选 POI 由调用方传入，基础景点取自本地数据。
// 坐标统一 GCJ-02，点位统一 {lng,lat}。

// require 导入：geo=数学工具箱，coords=景点坐标字典，spotsData=42 个精校景点资料
const geo = require("./geo");
const coords = require("./coords");
const spotsData = require("../data/spots");

// ========== 1. 全局常量 ==========

const CITY_CENTER = { lng: 112.454, lat: 34.6197 };  // 洛阳老城中心参考点（鼓楼一带），用于「背离市中心」兜底
const EARTH_D2R = Math.PI / 180;   // 度→弧度系数：扇区打分时对角度差取 cos 用
// 外部周边 POI 的价值折减：基础景点是精校数据，应主导方向
const EXTRA_WEIGHT = 0.6;          // 外部 POI 的价值乘 0.6，防止高德噪声淹没精校数据

// ========== 2. 五道「硬过滤」正则（判断外部 POI 算不算地标） ==========
// 正则表达式：描述「什么样的文字算匹配」的模式，/xxx/.test(文本) 即测试文本里是否含 xxx。

// 地标硬过滤：与 explore.js 同口径，避免学校、公司、停车场进入简报
const BAD_NAME = /(停车场|停车库|售票|检票|游客中心|游客服务|服务中心|公共厕所|卫生间|派出所|警务室|银行|ATM|小区|公寓|酒店|宾馆|饭店|餐厅|食堂|超市|便利店|药店|医院|诊所|学校|小学|中学|大学|幼儿园|培训|教育|公司|大厦|写字楼|办公|报社|电视台|广播|彩票|营业厅|加油站|充电站|快递|菜鸟|驿站|理发|洗衣|公园|游园|广场|体育|汉服|妆造|跟拍|旅拍|摄影|租赁|市集|茶馆|咖啡|奶茶|酒吧|民宿|客栈|小卖部|商店|商铺|展厅|剧场|体验馆|剧本|密室|文创|纪念品|特产|服饰|服装|美妆|美容|美发|按摩|足浴|养生|酒楼|小吃|美食|雕像|祈福|廊|店|铺)/;
// 道路名/门牌/商场类：「XX路3号院」这种不是地标
const ROAD_NAME = /((路|街|巷|大道|胡同|弄)(\d+号)?$|号院|市场|商场|门店|商铺)/;
// 类型白名单：高德分类里「肯定可以保留」的类别
const KEEP_TYPE = /(风景名胜|博物馆|展览馆|美术馆|纪念馆|寺庙道观|古迹遗址|纪念地|文物古迹|教堂|石窟)/;
// 外部候选还须像“地标”：带寺/庙/塔/遗址/博物馆等后缀，挡掉诗意的店名
const LANDMARK_NAME = /(寺|庙|塔|阁|楼|宫|城|门|关|桥|祠|陵|墓|遗址|博物馆|纪念馆|美术馆|展览馆|展示馆|艺术馆|故居|会馆|教堂|石窟|书院|府|宅|坊|街|园|苑|亭|台|坛|观|庵|窟|碑|衙|渡|驿|码头|牌坊|泉|湖|山|峰|谷|洞|潭|瀑|溪)/;
// 类型黑名单：高德分类里「肯定不行」的类别
const BAD_TYPE = /(政府机构及社会团体|交通设施服务|公司企业|金融保险|医疗保健|商务住宅|生活服务|购物服务|餐饮服务|住宿服务|汽车服务|摩托车服务|公园广场|体育休闲服务)/;

// ========== 3. 主题关键词表 ==========

// 主题关键词：用于视野终点与选点的主题匹配
// 用户选了「武周人文」这类主题后，名字/资料里含「唐、武则天、宫殿…」的 POI 得分更高
const THEME_KEYS = {
  武周人文: ["唐", "武则天", "宫殿", "遗址", "石窟", "寺庙", "佛教", "古城", "会馆"],
  文明探源: ["遗址", "考古", "博物馆", "夏", "商", "周", "汉", "魏", "故城"],
  夜游: ["夜", "街区", "古城", "灯光", "夜市", "十字街"],
  亲子: ["博物馆", "自然", "公园", "园林", "动物", "植物"],
  美食打卡: ["街区", "夜市", "美食", "小吃", "汤"]
};

// ========== 4. POI 特征提取（把「POI 长什么样」变成数字） ==========

/**
 * textOf：把 POI 的所有文字字段（名字、类别、地址、别名……）拼成一个长字符串。
 * 什么时候用：levelOf、themeScore 等需要在文本里搜关键词，这个是「备料」。
 * @returns {string} 拼接后的文本；空输入返回空字符串
 */
function textOf(p) {
  if (!p) return "";
  const parts = [
    p.name,
    p.category,
    p.type,
    p.address,
    Array.isArray(p.aliases) ? p.aliases.join(" ") : p.aliases,             // 数组字段用空格拼成字符串
    Array.isArray(p.recommended_for) ? p.recommended_for.join(" ") : p.recommended_for,
    Array.isArray(p.heritage_level) ? p.heritage_level.join(" ") : p.heritage_level
  ];
  return parts.filter(Boolean).join(" ");   // filter(Boolean) 把 null/undefined/空串都丢掉
}

/**
 * levelOf：从 POI 推断「文保等级」得分（0~1）。
 * 文保等级：世界遗产/国保 1.0，省保 0.8，市保 0.6，未知 0.3。
 * 什么时候用：poiValue 算 POI 价值时用到——文保等级越高，越值得推荐。
 * 【原理】如果 POI 已经带了数值 level，直接用；否则在文本里搜
 * 「全国重点文物保护单位」之类的关键词来定档。
 */
function levelOf(p) {
  if (!p) return 0.3;
  if (p.level != null && isFinite(p.level)) return geo.clamp(+p.level, 0, 1);  // 已有数值 → 钳到 0~1
  const text = textOf(p);
  if (/世界文化|世界遗产|全国重点|国家重点|国家级文物/.test(text)) return 1.0;
  if (/省级文物|省保|省级/.test(text)) return 0.8;
  if (/市级文物|市保|市级/.test(text)) return 0.6;
  return 0.3;   // 完全没线索 → 当作「未知」
}

/**
 * ratingOf：把 POI 的用户评分归一到 0~1；缺失则给中性分 0.5。
 * 什么时候用：poiValue。
 * 【注意】高德的评分是 5 分制（如 4.3），所以要除以 5 归一；
 * 如果遇到 ≤1 的值，说明已经是归一过的，直接用。
 * biz_ext 是高德返回结构里的「商业扩展信息」字段，评分藏在里面。
 */
function ratingOf(p) {
  if (!p) return 0.5;
  let v = p.rating;
  if (v == null && p.biz_ext) v = p.biz_ext.rating;   // 主字段没有，试试扩展字段
  const n = parseFloat(v);
  if (!isFinite(n) || n <= 0) return 0.5;              // 无效/0 → 中性分
  return geo.clamp(n > 1 ? n / 5 : n, 0, 1);           // 5 分制 → 除以 5
}

/**
 * themeScore：POI 与用户所选主题的匹配程度（0~1）。
 * 主题匹配：命中主题数 / 主题总数；无主题时中性 0.5。
 * 什么时候用：poiValue、pickViewEnd。
 * 【原理】每个主题对应一组关键词（见 THEME_KEYS），POI 文本里只要包含
 * 该主题的任一关键词，就算「命中」这个主题。
 * 如果主题名不在表里，就把主题名本身当关键词用（|| [t] 兜底）。
 */
function themeScore(p, themes) {
  const list = themes || [];
  if (!list.length) return 0.5;
  const text = textOf(p);
  let hit = 0;
  list.forEach((t) => {
    const keys = THEME_KEYS[t] || [t];
    // indexOf >= 0 表示文本里包含该关键词
    if (keys.some((k) => k && text.indexOf(k) >= 0)) hit++;
  });
  return hit / list.length;
}

/**
 * poiValue：POI 的综合「值得去」得分（0~1）。
 * POI 价值：0.5 文保 + 0.3 评分 + 0.2 主题——三个因素的加权和。
 * 什么时候用：pickViewEnd 把它当作方向扫描时每个候选的「权重」。
 * @returns {number} 0~1
 */
function poiValue(p, themes) {
  return geo.clamp(0.5 * levelOf(p) + 0.3 * ratingOf(p) + 0.2 * themeScore(p, themes), 0, 1);
}

// ========== 5. 构建候选集 ==========

/**
 * baseCandidates：把 42 个本地精校景点转成带坐标的「候选列表」。
 * 什么时候用：mergeCandidates 把它和外部 POI 合并成完整候选池。
 * 42 个基础景点 → 候选；无坐标的跳过。
 * @returns {Array} 候选对象数组，source 标记为 "base"
 */
function baseCandidates() {
  const out = [];
  (spotsData.spots || []).forEach((s) => {
    const c = coords[s.id];   // 按景点 id 在 coords.js 里查 [lng,lat]
    if (!c) return;           // 没坐标 → 没法参与空间计算，跳过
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

/**
 * cleanExtraName：去掉外部 POI 名字里的「子地点」后缀，方便同名合并。
 * 什么时候用：normalizeCandidates。
 * 清掉“-第三展厅”“(龙门大道辅路)”这类后缀，便于同名合并。
 * 【原理】第一个 replace 去掉末尾的括号「(xxx)」；第二个 replace 去掉
 * 连字符后面的「第N展厅/-xx分馆」；最后 trim 去首尾空白。
 * 例："洛阳博物馆(第三展厅)" → "洛阳博物馆"
 */
function cleanExtraName(name) {
  return String(name || "")
    .replace(/[（(][^）)]*[）)]\s*$/g, "")          // 去掉末尾的括号
    .replace(/[-—–]\s*(第?[一二三四五六七八九十\d]+展厅|.*?分馆)$/g, "")  // 去掉「-展厅/-分馆」后缀
    .trim();
}

/**
 * normalizeCandidates：把高德周边搜索结果转成本文件统一的候选结构。
 * 什么时候用：pickViewEnd、buildBrief 的调用方。
 * 归一化外部候选（高德周边搜索结果）。
 * @param list 高德原始 POI 数组 @returns {Array} 统一后的候选数组；没坐标/没名字的条目被丢弃
 */
function normalizeCandidates(list) {
  return (list || [])
    .map((p) => {
      const ll = geo.toLL(p);
      if (!ll || !p || !p.name) return null;   // 没坐标或没名字 → 无效，返回 null 供下面过滤掉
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
    .filter(Boolean);   // .filter(Boolean) 把上面返回的 null 都去掉
}

/**
 * normalizeName：去掉名字里的所有空白，方便比较。
 */
function normalizeName(name) {
  return String(name || "").replace(/\s+/g, "");   // \s+ 匹配任意空白；替换成空字符串
}

/**
 * sameName：判断两个名字是否指同一个地方。
 * 什么时候用：mergeCandidates（去重）和 namesAlongPath（同名合并）。
 * 同名或包含关系视为同一处（“周公庙”与“洛阳周公庙博物馆”）。
 * 【原理】去掉空白后完全相同 → 是同一处；或者互相包含且长度都 ≥3 → 也算同一处
 * （≥3 是为了防止「会」匹配「会市」这种短词误判）。
 */
function sameName(a, b) {
  const x = normalizeName(a);
  const y = normalizeName(b);
  if (!x || !y) return false;
  if (x === y) return true;
  if (x.length >= 3 && y.length >= 3 && (x.indexOf(y) >= 0 || y.indexOf(x) >= 0)) return true;
  return false;
}

/**
 * isLandmark：这个候选「值得在讲解里被提起吗？」
 * 什么时候用：pickViewEnd、buildBrief 在选点前过滤候选池。
 * 地标判定：基础景点直接放行；外部候选须过名称与类型硬过滤。
 * 【原理】基础景点是精校的，无条件放行；外部 POI 要过 4 道关：
 *   ① 名字不含黑名单词（停车场、酒店……）
 *   ② 名字不是路/街/门牌号
 *   ③ 名字含地标后缀（寺、塔、遗址……）
 *   ④ 类型在白名单且不在黑名单
 */
function isLandmark(p) {
  if (!p) return false;
  if (p.source === "base") return true;
  const name = normalizeName(p.name);
  if (!name) return false;
  if (BAD_NAME.test(name) || ROAD_NAME.test(name)) return false;   // 命中名字黑名单 → 拒绝
  if (!LANDMARK_NAME.test(name)) return false;                     // 不像地标 → 拒绝
  if (p.type && BAD_TYPE.test(p.type)) return false;               // 命中类型黑名单 → 拒绝
  if (p.type && !KEEP_TYPE.test(p.type)) return false;             // 不在类型白名单 → 拒绝
  return true;
}

/**
 * mergeCandidates：把基础 + 外部候选合并，按名字去重。
 * 什么时候用：pickViewEnd。
 * 基础候选 + 外部候选，同名保留基础景点。
 * 【为什么保留基础？】基础数据是精校的（坐标更准、名字更规范），
 * 高德的「官方名」结果往往只是基础景点的「别名」，没有额外信息。
 * @returns {Array} 合并后的候选数组
 */
function mergeCandidates(base, extra) {
  const out = (base || []).slice();     // slice() 复制一份数组，避免改动入参
  (extra || []).forEach((p) => {
    if (out.some((x) => sameName(x.name, p.name))) return;  // 同名已存在 → 跳过
    out.push(p);
  });
  return out;
}

// ========== 6. 视野终点选择（本文件最核心的算法） ==========

/**
 * pickViewEnd：「站在起点，朝哪个方向走最有的看？」
 * 什么时候用：tools/spatial-poc.js；智能体链路用它确定「远处能看到…」
 * 这类讲解所指向的视野终点。
 *
 * 【算法原理：36 方向扇区价值积分】
 * 1. 先算「最远能走到哪」：dmax = 速度 × 时间预算 × 效率系数
 *    （往返要除以 2，还要被 capM 封顶）：
 *      步行约 72 米/分钟（≈4.3km/h），驾车约 300 米/分钟（≈18km/h，市区速度）
 * 2. 把起点周围 360° 切成 36 个扇区（每 10° 一个），逐个方向 θ 打分：
 *      score(θ) = Σ  w · e^(−d/dmax) · cos(Δ)
 *    其中 w=POI 价值（外部候选再 ×0.6 折减），d=POI 距离（越远贡献越小，
 *    指数衰减），Δ=POI 方位与该方向的夹角（越正对贡献越大，cos 衰减）。
 *    一句话：又多、又好、又近、又正对的 POI，会把该方向的分数推高。
 * 3. 取分数最高的方向 θ*，从起点沿它走 0.75×dmax（至少 400 米）。
 * 4. 若理想落点附近有 POI（snapM 米内），把终点「吸附」到 POI 实际位置。
 * 5. 若所有方向得分都很低（说明该方向没什么可看）→ 兜底「背离市中心直行」。
 *
 * @param start 起点（任意格式）
 * @param opts 选项：{mode walking|driving 出行方式, budgetMin 时间预算分钟, eta 效率系数,
 *             capM 半径上限米, roundTrip 是否往返, sectorDeg 扇区半角, dirStep 方向扫描步长,
 *             snapM 吸附半径米, themes 主题数组, candidates 外部POI数组}
 * @returns {null|{point, rawPoint, bearing, distance, theta, score, dmax, fallback, snapped, candidateCount}}
 *          point=最终终点坐标; rawPoint=吸附前的理想落点; theta=选定的方向角;
 *          fallback=是否走了兜底规则; snapped=吸附到的 POI 信息
 */
function pickViewEnd(start, opts) {
  const s = geo.toLL(start);
  if (!s) return null;
  const o = opts || {};
  const mode = o.mode || "walking";
  const v = mode === "driving" ? 300 : 72;        // 速度（米/分钟）
  const budget = o.budgetMin || 180;              // 时间预算（分钟），默认 3 小时
  const eta = o.eta == null ? 0.7 : o.eta;        // 效率系数：只有 70% 的时间在赶路（其余在游览）
  const cap = o.capM || (mode === "driving" ? 30000 : 8000);  // 半径硬上限
  const roundTrip = !!o.roundTrip;                // 往返行程 → 单程半径减半
  const dmax = Math.min(cap, (v * budget * eta) / (roundTrip ? 2 : 1));  // 最大可达半径
  if (!(dmax > 0)) return null;                   // 预算非法 → 无法规划

  const sector = o.sectorDeg == null ? 30 : o.sectorDeg;   // 扇区半角：中心方向 ±30° 内都算「这个方向上」
  const step = o.dirStep || 10;                            // 方向扫描步长：每 10° 测一个方向，共 36 个
  const snapM = o.snapM == null ? 300 : o.snapM;           // 吸附半径：落点 300m 内的 POI 可「接管」终点
  const themes = o.themes || [];
  // 完整候选池 = 基础景点 + 外部 POI，再过滤掉不算地标的
  const cands = mergeCandidates(baseCandidates(), normalizeCandidates(o.candidates)).filter(isLandmark);

  // 预计算每个候选：距离 d、方位角 brg、权重 w；为 50m 内（就在脚边）或超出 dmax 的不参与
  const prepared = cands
    .map((p) => {
      const d = geo.distance(s, p);
      return {
        p: p,
        d: d,
        brg: geo.bearing(s, p),   // 该 POI 相对起点的方位角
        w: poiValue(p, themes) * (p.source === "base" ? 1 : EXTRA_WEIGHT),  // 外部候选打 6 折
        level: p.level == null ? levelOf(p) : p.level
      };
    })
    .filter((x) => x.d > 50 && x.d <= dmax);

  if (!prepared.length) return null;   // 范围内没有候选 → 没有视野终点可言

  // 核心循环：36 个方向逐一打分，记录最高分方向
  let bestTheta = 0;
  let bestScore = -1;
  for (let theta = 0; theta < 360; theta += step) {
    let score = 0;
    prepared.forEach((x) => {
      const diff = geo.angleDiff(x.brg, theta);       // POI 方位与该方向的夹角
      if (Math.abs(diff) > sector) return;            // 不在扇区内 → 不贡献分数
      // 权重 × 距离衰减 × 正对度：
      //   Math.exp(-d/dmax)：POI 越远贡献越小（指数衰减，dmax 处约剩 37%）
      //   Math.cos(夹角)：POI 越正对该方向贡献越大（±30° 时约 0.87）
      score += x.w * Math.exp(-x.d / dmax) * Math.cos(diff * EARTH_D2R);
    });
    if (score > bestScore) {
      bestScore = score;
      bestTheta = theta;
    }
  }

  // 退化判断：最好方向的得分还不到总权重的 5% → 说明哪个方向都不值一提，
  // 兜底改为「背离市中心直行」（往外走视野更开阔，也避免往城里绕）
  const totalW = prepared.reduce((sum, x) => sum + x.w, 0);
  const fallback = bestScore < 0.05 * totalW;
  let theta = fallback ? geo.bearing(CITY_CENTER, s) : bestTheta;
  if (!isFinite(theta)) theta = 45;   // 极端异常数据的最后兜底：东北方向

  // 走最大可达半径的 75%（给游览留余量），但至少 400m（太近谈不上「远眺」）
  const dist = Math.min(dmax, Math.max(400, 0.75 * dmax));
  const raw = geo.offset(s, dist, theta);   // 沿选定方向走 dist 米得到理想落点

  // 只在不退化时吸附；优先近，其次文保等级高
  let snapped = null;
  if (!fallback) {
    let best = null;
    prepared.forEach((x) => {
      const dd = geo.distance(raw, x.p);
      if (dd > snapM) return;               // 离理想落点太远 → 没资格吸附
      // 排名值 = 距离 − 文保加成：等级每高 1.0 相当于距离打 60m 折扣，
      // 让「稍远一点但更重要」的 POI 能赢过「很近但没什么看头」的
      const rank = dd - x.level * 60;
      if (!best || rank < best.rank) best = { p: x.p, dist: dd, rank: rank };
    });
    snapped = best;
  }

  // 吸附成功就用 POI 的真实坐标当终点，否则用理想落点
  const point = snapped ? { lng: snapped.p.lng, lat: snapped.p.lat } : raw;
  return {
    point: point,                              // 最终视野终点
    rawPoint: raw,                             // 吸附前的理想落点
    bearing: geo.bearing(s, point),            // 起点看终点的方位角
    distance: geo.distance(s, point),          // 起点到终点的直线距离（米）
    theta: theta,                              // 选定的方向角
    score: Math.max(0, bestScore),             // 该方向的价值得分
    dmax: dmax,                                // 最大可达半径
    fallback: fallback,                        // 是否走了「背离市中心」兜底
    snapped: snapped ? { name: snapped.p.name, distance: snapped.dist } : null,  // 吸附到的 POI
    candidateCount: prepared.length            // 参与计算的候选数量
  };
}

// ========== 7. 路径与 POI 投影 ==========

/**
 * buildPath：把「一串点」打包成路径信息对象 {points, cum, length}。
 * 什么时候用：projectPois、namesAlongPath、buildBrief 都先经过它拿统一的路径结构。
 * 折线信息：{points, cum, length}。
 * 【原理】如果入参已经是打包好的对象，只补算缺失的总长就原样返回（避免重复计算）；
 * 否则把点统一成 {lng,lat} 并计算累积弧长。
 * @param points 原始点数组，或已打包好的对象
 * @returns {{points, cum, length}} length=路线总长（米）
 */
function buildPath(points) {
  if (points && points.points && points.cum) {   // 已打包过 → 补个总长直接复用
    if (points.length == null) {
      points.length = points.cum.length ? points.cum[points.cum.length - 1] : 0;
    }
    return points;
  }
  const list = (points || []).map(geo.toLL).filter(Boolean);
  const cum = geo.cumulative(list);              // 累积弧长（见 geo.js）
  return {
    points: list,
    cum: cum,
    length: cum.length ? cum[cum.length - 1] : 0
  };
}

/**
 * projectPois：给每个 POI「挂」到路线上——算出它在路线第几米（s）、
 * 离路多远（dist）、在路的哪一侧（side：正=左手边，负=右手边）。
 * 什么时候用：namesAlongPath。
 * 把 POI 投影到路径：s / dist / side。
 * @param pathInfo 路径（点数组或 buildPath 对象） @param pois POI 数组
 * @returns {Array} 带 s/dist/side 的 POI 数组；无效条目被丢弃
 */
function projectPois(pathInfo, pois) {
  const info = buildPath(pathInfo);
  if (!info.points.length) return [];
  return (pois || [])
    .map((p) => {
      const ll = geo.toLL(p);
      if (!ll || !p.name) return null;
      const pr = geo.projectToPath(ll, info.points, info.cum);  // 核心：调 geo 的投影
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

/**
 * namesAlongPath：从路线两侧的 POI 里挑出「值得念出来」的地名清单。
 * 什么时候用：buildBrief 生成简报的 [S] 行。
 * 沿线取名：过滤半径、同名去重、按优先级截断，最后按 s 排序。
 * 【算法原理】四步走：
 *   ① 投影 + 半径过滤：只留离路线 radius 米以内的 POI；
 *   ② 同名去重：「周公庙」和「洛阳周公庙博物馆」只留一个（基础景点优先）；
 *   ③ 邻域去重：同一处建筑的多个别名/入口只留排名最高的；
 *   ④ 截断到 limit 个，再按弧长 s（沿线行走顺序）排序。
 *
 * @param pathInfo 路径 @param pois POI 数组
 * @param opts {radiusM 过滤半径, limit 最多条数, minSeparationM 邻域间距（默认 120）}
 * @returns {Array} 按 s 升序排列的 POI 数组
 */
function namesAlongPath(pathInfo, pois, opts) {
  const info = buildPath(pathInfo);
  const o = opts || {};
  const radius = o.radiusM || startCircleRadius(info.length);  // 没指定 → 按路线长度估算
  const limit = o.limit || 40;

  // 第①步：只留半径内的；离路线越近排越前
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
  // 第③步准备：先按「优先级」排序——基础景点 > 外部；文保等级高 > 低；离路近 > 远
  const ranked = kept.slice().sort((a, b) => {
    const baseDiff = (b.source === "base" ? 1 : 0) - (a.source === "base" ? 1 : 0);
    if (baseDiff) return baseDiff;
    if (Math.abs(b.level - a.level) > 0.01) return b.level - a.level;
    return a.dist - b.dist;
  });
  // 第③步：按优先级依次过筛，与已保留点距离 < minSep 米的视为「同一处」丢弃
  const minSep = o.minSeparationM == null ? 120 : o.minSeparationM;
  const spaced = [];
  ranked.forEach((p) => {
    if (spaced.some((k) => geo.distance(k, p) < minSep)) return;
    spaced.push(p);
  });

  // 第④步：截断 limit 个，再按弧长 s 恢复成「沿线行走顺序」
  const out = spaced.slice(0, limit);
  out.sort((a, b) => a.s - b.s);
  return out;
}

// ========== 8. 道路段与扫描参数 ==========

/**
 * roadsFromSteps：把高德路径规划返回的 steps（分段转向指引）转成「道路段」。
 * 什么时候用：buildBrief 写简报的 [R] 行。
 * 高德路径规划 steps[] → 道路段 [{road,s0,s1}]。
 * 【原理】按步骤累加弧长 s；连续同名的路段合并成一个 [s0, s1] 区间；
 * 遇到没有路名的步骤（比如「直行 200 米」）就断开当前段。
 * @param steps 高德 direction 结果的 steps 数组（每项有 road/distance 字段）
 * @returns {Array<{road, s0, s1}>} 道路段数组，按弧长升序
 */
function roadsFromSteps(steps) {
  const out = [];
  let s = 0;          // 当前弧长位置（米）
  let cur = null;     // 正在延伸的当前路段
  (steps || []).forEach((st) => {
    const d = parseFloat(st && st.distance) || 0;
    const name = String((st && st.road) || "").trim();
    if (!name) {      // 这一步没有路名 → 当前段到此为止
      cur = null;
      s += d;
      return;
    }
    if (cur && cur.road === name && Math.abs(cur.s1 - s) < 1) {
      cur.s1 = s + d;   // 同一条路且首尾相接 → 延长当前段
    } else {
      cur = { road: name, s0: s, s1: s + d };
      out.push(cur);    // 否则新开一段
    }
    s += d;
  });
  // 丢掉不足 50m 的碎段，同名且间隔很小的段合并
  // （高德有时把同一条路拆成两步、中间隔着几十米的转向距离）
  const cleaned = [];
  out.forEach((r) => {
    if (r.s1 - r.s0 < 50) return;
    const last = cleaned[cleaned.length - 1];
    if (last && last.road === r.road && r.s0 - last.s1 < 30) {
      last.s1 = r.s1;   // 同名且间隔 <30m → 视为同一段，合并
      return;
    }
    cleaned.push({ road: r.road, s0: r.s0, s1: r.s1 });
  });
  return cleaned;
}

/**
 * startCircleRadius：「起点圆」半径——起点周边多大范围值得在讲解里提及。
 * 【原理】取路线全长的 12% 左右，并钳制在 250~800 米
 * （太小没内容可讲，太大就重复啰嗦）。
 */
function startCircleRadius(lengthM) {
  return geo.clamp(0.12 * (lengthM || 0), 250, 800);
}

/**
 * scanParams：「沿路扫描 POI」的采样参数。
 * 什么时候用：explore.js 与本文件保持同口径，避免两处算法漂移。
 * 【原理】大约每 500 米设一个扫描窗口，最少 4 个、最多 12 个；
 * 窗口半径 = 窗口间距的 60%（让相邻窗口略有重叠、不漏搜），
 * 再钳制在 400~900 米。
 * @returns {{n:number, ds:number, radius:number}} n=窗口数, ds=窗口间距（米）, radius=扫描半径（米）
 */
function scanParams(lengthM) {
  const L = lengthM || 0;
  const n = Math.min(12, Math.max(4, Math.ceil(L / 500)));
  const ds = n ? L / n : 0;
  const radius = geo.clamp(Math.max(400, 0.6 * ds), 400, 900);
  return { n: n, ds: ds, radius: radius };
}

/**
 * modeFor：按两点间距离决定出行方式（3 公里以内步行，更远建议驾车）。
 */
function modeFor(distanceM) {
  return distanceM <= 3000 ? "walking" : "driving";
}

// ========== 9. 格式化工具（把数字变成简报里的短字符串） ==========

/**
 * fmtM：格式化距离——≥1000 米写成 "1.2km"，否则写成 "850m"。
 */
function fmtM(m) {
  if (!isFinite(m)) return "0m";
  return m >= 1000 ? (m / 1000).toFixed(1) + "km" : Math.round(m) + "m";
}

/**
 * fmtLL：把坐标格式化成 "经度,纬度"（5 位小数，精度约 1 米）。
 * 为什么要限制小数位？简报要喂给大模型，位数太多浪费 token。
 */
function fmtLL(p) {
  const q = geo.toLL(p);
  return q ? q.lng.toFixed(5) + "," + q.lat.toFixed(5) : "";
}

/**
 * fmtLL4：同 fmtLL 但只保留 4 位小数（约 10 米精度），
 * 用于简报里的简化折线——路线点很多，少一位省空间。
 */
function fmtLL4(p) {
  const q = geo.toLL(p);
  return q ? q.lng.toFixed(4) + "," + q.lat.toFixed(4) : "";
}

// ========== 10. L0 文本简报（本模块的最终产物） ==========

/**
 * buildBrief：把路线的空间事实压缩成一段结构化文字简报（「L0 事实层」）。
 * 什么时候用：作为事实依据传给大模型生成讲解词；tools/spatial-poc.js 会把它落盘检查。
 * L0 文本简报：事实层，同输入必须逐字一致
 * （所以这里不用随机数、不读时间，纯由输入推导——这是「防幻觉锚点」的关键）。
 *
 * 【简报行格式】每行以标签开头，方便大模型识别内容用途：
 *   [GEO] 坐标系与方向约定声明
 *   [O]   起点坐标 + 起点圆半径
 *   [G]   视野终点：坐标、罗盘方位、直线距离、选定规则
 *   [P]   路线：出行方式、总长、耗时、简化折线坐标串
 *   [R]   道路段：路名与起止弧长
 *   [S]   沿线地名：弧长位置、左右侧与垂距、名称
 *
 * @param input {start 起点, end 视野终点(pickViewEnd结果), path 路线点, mode 方式,
 *              durationMin 时长, roadSegments 道路段, pois 候选POI, circleRadiusM, scanRadiusM, limit}
 * @returns {string} 多行文本简报；起点非法返回空字符串
 */
function buildBrief(input) {
  const o = input || {};
  const info = buildPath(o.path);
  const start = geo.toLL(o.start);
  if (!start) return "";

  const mode = o.mode || "walking";
  // 起点圆与扫描窗口是两个半径，不能混用
  const circleR = o.circleRadiusM || startCircleRadius(info.length);   // 起点圆：「起点周边」
  const scanR = o.scanRadiusM || scanParams(info.length).radius;       // 扫描半径：「离路多远算沿途」
  const lines = [];

  lines.push("[GEO] 洛阳 GCJ02 上北");   // 声明坐标系与方向约定（上北下南）
  lines.push("[O] " + fmtLL(start) + " 起点 圆r=" + fmtM(circleR));

  const end = o.end || null;
  if (end) {
    // end 可能是 pickViewEnd 的返回对象（带 .point），也可能是裸坐标
    const ep = geo.toLL(end.point || end);
    if (ep) {
      const dist = geo.distance(start, ep);
      const brg = geo.bearing(start, ep);
      lines.push(
        "[G] " + fmtLL(ep) + " 视野终点 方位" + geo.compass(brg) +   // compass：方位角转「东南」等中文
        " 直线" + fmtM(dist) + " 规则=" + (end.fallback ? "背离市中心" : "最大价值方向")
      );
    }
  }

  // 简化折线（容差 15 米）以节省 token；时长 = 路程 ÷ 速度（米/分钟）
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

  // 沿线地名：先过滤出地标，再走 namesAlongPath 的四步筛选
  const pois = namesAlongPath(info, (o.pois || []).filter(isLandmark), {
    radiusM: scanR,
    limit: o.limit || 40
  });

  if (!pois.length) lines.push("[S] (none)");
  else {
    pois.forEach((p, i) => {
      // 垂距很近时不标左右，直接给名称，省 token
      // L=路线左手边，R=右手边；垂距取整到 10 米（如 "L80m"）
      const side = p.dist < 15
        ? ""
        : (p.side > 0 ? "L" : p.side < 0 ? "R" : "") + Math.round(p.dist / 10) * 10 + "m ";
      lines.push((i === 0 ? "[S] " : "    ") + "s=" + fmtM(p.s) + " " + side + p.name);
    });
  }

  return lines.join("\n");   // 各行用换行拼成完整简报文本
}

// ========== 11. 导出 ==========
// module.exports 是「导出」语法：其他文件 require("./spatial") 后就能拿到这些函数/常量。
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
