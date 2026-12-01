/**
 * ============================================================
 * agent.js —— 智能体路线规划的「大脑」
 * ============================================================
 *
 * 【这个文件是干什么的？】
 * 用户在首页选好天数/主题点「开始规划」后，本文件负责整条链路：
 *   1. 拼装提示词：把洛阳的景点、美食整理成「数据卡」塞进 prompt，
 *      发给大模型（LLM），要求它返回一份 JSON 格式的行程单；
 *   2. 本地校验：模型返回的 JSON 要逐条检查（id 是否存在、时间是否
 *      倒挂、站点是否重复……），因为模型会「一本正经地胡说八道」；
 *   3. 失败重试：校验不过就在提示词尾部追加一句纠错提醒，再试一次；
 *   4. 离线兜底：两次都失败（或断网、超时），用内置算法机械地排一份
 *      简版路线，保证用户永远能看到结果；
 *   5. 沿路补景：路线出来后，扫描沿途地标、让模型写成新景点+掌故，
 *      插回路线；
 *   6. 路线持久化：把当前路线/历史清单/游览进度写进本地缓存，
 *      支持跨页面使用与冷启动恢复。
 *
 * 【关键概念】
 *  - 大模型（LLM）：能理解自然语言并生成文本的 AI，如豆包、DeepSeek。
 *    你给它一段「提示词」（prompt），它回给你一段文本（completion）。
 *  - system / user 消息：提示词分两部分——system 定角色和规则，
 *    user 放本次的具体请求数据。
 *  - 回调函数 cb：网络请求是异步的，不能用 return 拿结果。本文件统一
 *    用「错误优先回调」约定：函数结束时调用 cb(err, result)，
 *    err 为 null 表示成功，result 才是数据。
 *  - JSON：一种文本数据格式。JSON.stringify(对象) 把对象变字符串，
 *    JSON.parse(字符串) 把字符串变回对象。
 *
 * 【谁在用？】（grep 确认）
 *  - pages/index/index.js：planRoute（规划）、enrichRoute（补景）、
 *    saveRoute / restoreActive（存取路线）、continueContext（续游判断）
 *  - pages/map/map.js：storyCount（掌故数）、loadProgress / saveProgress
 *    （游览进度）、clearActive（清空当前路线）
 */

// ========== 1. 导入依赖，建立数据索引 ==========

// 智能体路线规划：云函数优先（密钥在云端），其次本地直连（仅开发），校验失败重试一次，最后离线兜底。
// 同时负责路线持久化：当前路线（跨页面/冷启动恢复）与历史路线清单。
const config = require("./config");                 // 全局配置：LLM 通道开关、超时、云环境 id
const coords = require("./coords");                 // 内置景点坐标表：{ "LY-001": [经度, 纬度], ... }
const spotsData = require("../data/spots");         // 内置景点档案（23 处主景点的详细介绍）
const wztData = require("../data/stories-wzt");     // 掌故卷一：武则天本人相关故事
const genData = require("../data/stories-general"); // 掌故卷二：通史故事
const extraData = require("../data/stories-extra"); // 掌故卷三：补充故事
const foodData = require("../data/food");           // 美食数据（喂给模型安排顺路用餐）
const dyn = require("./dyn");            // 「动态景点」：补景时新生成的景点，存本机缓存
const explore = require("./explore");    // 沿路打探：POI 候选搜索 + 故事素材检索
const order = require("./order");        // 本地几何重排算法（极角排序 + 2-opt 优化）
const pathUtil = require("./path");      // 高德路径规划：把两点直线换成真实沿路折线

const spots = spotsData.spots;      // 内置景点数组
const foods = foodData.foods || []; // 美食数组；|| [] 防止数据文件缺失时后面报错

// 下面两个是「查询字典」：数据源是数组，按 id 找对象本来要整个数组扫一遍；
// 先花一次遍历建好 id→对象 的映射表，之后每次查找就是一次直接命中。
const SPOT_BY_ID = {};
spots.forEach((s) => (SPOT_BY_ID[s.id] = s));
const FOOD_BY_ID = {};
foods.forEach((f) => (FOOD_BY_ID[f.id] = f));

// ========== 2. 数据查询助手：统一「内置景点」与「沿路新景」 ==========
// 内置景点写死在 data/spots.js；「沿路补景」（见第 8 区块）会动态新增景点
// 并存进本机缓存（dyn 模块）。为了让规划、校验、取名都看到完整集合，
// 所有查询都走下面这几个函数，而不是直接访问 spots 数组。

// 基础景点 + 沿路新景：规划、校验、取名都以合并后的为准
// 返回：景点对象数组（先内置后新增）。concat 生成新数组，不改动原数据。
function allSpots() {
  return spots.concat(dyn.spots());
}

// 按 id 找景点对象：先查内置索引表，查不到再查动态景点；都没有返回空
function spotById(id) {
  return SPOT_BY_ID[id] || dyn.byId(id);
}

// 按 id 取坐标，返回 [经度, 纬度]（GCJ-02 坐标系，与 wx.getLocation 一致）。
// 动态景点的坐标存在自己对象里（补景时从高德 POI 带来），优先用它；
// 内置景点则查 coords.js 那张静态表。
function coordOf(id) {
  const d = dyn.byId(id);
  if (d && Array.isArray(d.coords)) return d.coords;
  return coords[id];
}

// 某景点的掌故总条数 = 内置三卷之和 + 动态新增条数（地图页显示角标用）
function storyCountOf(id) {
  return (storyCount[id] || 0) + dyn.storiesOf(id).length;
}

// 每个景点的掌故总数（三卷合并）
// 启动时一次性算好：把三卷故事数据按景点 id 累加成 { "LY-006": 8, ... }。
// 之所以预先算好，是因为 storyCountOf() 调用非常频繁（每次组数据卡、
// 地图页渲染都会用），现算的话每调用一次都要扫一遍全部故事数据。
const storyCount = {};
[wztData, genData, extraData].forEach((d) =>
  (d.spots || []).forEach((g) => {
    storyCount[g.id] = (storyCount[g.id] || 0) + (g.stories || []).length;
  })
);

// 本地缓存（wx.setStorageSync / getStorageSync 这对 API 用于读写手机上的
// 键值对数据）用的三个 key。这里只是定义常量，真正读写它们在第 9 区块。
const ACTIVE_KEY = "active_route";     // 当前路线：app.js 冷启动时按此 key 恢复
const HISTORY_KEY = "route_history";   // 历史路线清单（最多 10 条）
const PROGRESS_KEY = "route_progress"; // 游览进度：哪些站点已打卡（续游模式用）

// ========== 3. 拼装提示词：把数据整理成模型能读懂的「数据卡」 ==========
// 模型并不认识洛阳有哪些景点，必须把资料「喂」给它。
// 数据卡 = 从完整档案里只挑规划需要的字段，压成紧凑的 JSON 数组。
// 为什么要挑字段？完整档案太大（含全部讲解词），塞进 prompt 既费钱
// 又容易超出模型的上下文长度；只留 id/坐标/门票/时长这些决策必需项即可。
// 字段名用下划线风格（spot_id、must_see），与提示词约定的输出格式一致，
// 降低模型写错字段名的概率。

// 组装景点数据卡（喂给 LLM）
// 返回：[{ id, name, district, lng, lat, ticket, hours, duration,
//         must_see, recommend, stories, highlights }, ...]
function spotCards() {
  return allSpots().map((s) => {
    const c = coordOf(s.id);
    return {
      id: s.id, name: s.name, district: s.district,
      lng: c ? c[0] : null, lat: c ? c[1] : null, // 缺坐标给 null，让模型知道数据不全
      ticket: s.visit.ticket, hours: s.visit.hours,
      duration: s.visit.suggested_duration,   // 建议游玩时长，模型据此排时间表
      must_see: !!s.must_see,                 // !! 把任意值强制转成 true/false
      recommend: s.recommended_for || [],     // 适合的主题标签（亲子/夜游…）
      stories: storyCountOf(s.id),            // 掌故条数：内容越多越值得排进去
      highlights: (s.highlights || []).map((h) => h.name).slice(0, 3).join("、") // 只取前3个看点，省 token
    };
  });
}

// 美食卡：供智能体安排顺路用餐（near 字段告诉模型这家店挨着哪个景点）
// 返回：[{ id, name, type, district, near, avg_price, hours, dishes, must_eat }, ...]
function foodCards() {
  return foods.map((f) => ({
    id: f.id, name: f.name, type: f.type, district: f.district,
    near: f.near, avg_price: f.avg_price, hours: f.hours, dishes: f.dishes,
    must_eat: !!f.must_eat
  }));
}

/**
 * systemPrompt() —— 拼出提示词的「系统消息」部分（本文件的灵魂之一）
 * 干什么：生成发给大模型的角色设定 + 输出格式 + 13 条规则 + 全部数据卡。
 * 什么时候被调用：payloadOf() 里；每次规划/重试都会重新生成（因为
 *   动态景点可能变多，数据卡要现拼最新的）。
 * 返回：一个很长的字符串，即 prompt 的 system 部分。
 *
 * 拼装结构（四段式，理解提示词工程的基本套路）：
 *   ① 角色设定：「你是……行程规划引擎」——先给模型定身份，约束输出风格；
 *   ② 输出格式：直接写一段 JSON 骨架（可理解为简化版 JSON Schema），
 *      明确 days/stops/meals/legs 的字段名和取值样式，模型照葫芦画瓢；
 *   ③ 规则 1~13：全是针对大模型常见毛病的「补丁」——模型天生爱折返、
 *      爱编造不存在的 id、时间容易写倒挂，所以逐条明令禁止；
 *   ④ 数据卡：把景点/美食数组序列化拼在最尾部，模型只能从里面选 id。
 */
function systemPrompt() {
  // ① 角色设定 + 输出纪律（"不要markdown代码块外的任何文字"是为了少做解析）
  return "你是洛阳旅游小程序里的武则天行程规划引擎。基于用户位置与偏好，从给定景点与美食数据卡中挑选并排序，输出JSON（不要markdown代码块外的任何文字）：" +
    // ② 输出格式骨架：days=按天分组；stops=当天站点（到达/离开时间、贴士、推荐故事）；
    //    meals=用餐；legs=相邻两站间的交通段（方式+耗时）；wzt_message=武则天口吻寄语
    '{"days":[{"stops":[{"spot_id":"LY-xxx","arrive":"HH:MM","leave":"HH:MM","note":"一句话贴士","story_hint":"推荐故事标题"}],"meals":[{"food_id":"FD-xxx","time":"HH:MM","note":"一句话推荐"}],"legs":[{"from":"起点","to":"LY-xxx","mode":"步行|地铁|打车","min":数字}]}],"wzt_message":"武则天口吻的一句行程寄语"}' +
    // ③ 规则 1~3：地理要求——聚类顺路、严禁折返、首末站讲究（模型最容易犯的错）
    "规则：1)以用户位置为起点做地理聚类，站点按一条顺路方向串联，减少折返；" +
    "2)严禁折返路与两头跑：不得出现 A→B→A、同一天先向东再折回西、同一片区被拆到当天两端；同一片区一次走完，路线整体呈单向推进；" +
    "3)首站优先靠近用户位置，末站便于收尾（靠近地铁、主路或餐饮街区）；" +
    // ③ 规则 4~8：数据合规——开放时间、每日数量上限、只能用数据卡内 id、用餐顺路
    "4)遵守开放时间，周一避开闭馆景点；5)每日3-4个主景点，半日则2-3个；6)只能使用数据卡内的spot_id与food_id；" +
    "7)主题偏好尽量匹配recommend；8)每天安排1-2餐，优先选near为该日景点的美食，用餐点应落在相邻两站之间、不额外绕路；" +
    // ③ 规则 9~10：改单模式——在原路线基础上增删，而不是推倒重来
    "9)若给出base_route与refine，请在原路线基础上做增删调整，结构保持一致；10)多日行程输出多个days元素；" +
    // ③ 规则 11：续游模式——用户走了一半重新规划时，排除已逛的、不许回头
    "11)若continue_mode为true：用户正在执行base_route，visited_ids是已游览景点，current_spot是当前位置附近的站点；请优先按地理位置重排尚未游览的站点，严禁输出visited_ids中的景点；剩余不足时可补充附近新景点，但不得走回头路返回已游览景点。" +
    // ③ 规则 12~13：定位锚定——首站必须离用户近，之后单向向外推进
    "12)若给出user_location：第一站必须从距该点最近的三处景点中选，直线距离超过8km的不得作为首站；之后一路向外推进，不得先远后近。" +
    "13)行程必须从用户当前位置出发：第一站是距 user_location 最近的景点，legs 第一条 from 写“当前位置”，to 为首站；严禁先到远处再折回经过当前位置。" +
    // ④ 数据卡：景点+美食的 JSON 数组，模型的「原材料库」
    "景点数据卡：" + JSON.stringify(spotCards()) +
    "美食数据卡：" + JSON.stringify(foodCards());
}

/**
 * payloadOf(opts) —— 把用户选项打包成一次 LLM 调用的完整请求
 * 干什么：system（固定规则+数据卡）+ user（本次请求参数）+ 超时设置。
 * 什么时候被调用：planRoute() 开头调一次；重试时基于它再拼。
 * 参数 opts（来自首页表单）：
 *   location     { latitude, longitude } 用户当前定位（可能为 null）
 *   days         "半日" / "1日" / "2日" / "3日"
 *   themes       选中的主题数组，如 ["武周人文", "夜游"]
 *   must/avoid   必去 / 不想去的景点 id 数组
 *   transport    出行偏好，如 "地铁+打车"
 *   refine       用户输入的改单要求文字（配合 baseRoute 使用）
 *   baseRoute    已有路线对象（改单/续游时传入，让模型在原路线上调整）
 *   continueMode true = 续游模式（用户正走在半路，中途重新规划）
 *   visited      已游览景点 id 数组；currentSpot 当前所在站点 id
 * 返回：{ system, user, timeout }，交给 attempt()/callCloud()/callHttp()。
 */
function payloadOf(opts) {
  return {
    system: systemPrompt(),
    // user 消息 = 本次请求的具体参数，整体序列化成 JSON 字符串给模型
    user: JSON.stringify({
      user_location: opts.location || null,
      days: opts.days, themes: opts.themes || [],
      must: opts.must || [], avoid: opts.avoid || [], transport: opts.transport || "地铁+打车",
      refine: opts.refine || "",
      base_route: opts.baseRoute || null,
      continue_mode: !!opts.continueMode,
      visited_ids: opts.visited || [],
      current_spot: opts.currentSpot || ""
    }),
    // 规划 prompt 较大，20 秒不够；与整体兜底时限保持 45/60 秒
    timeout: 45000
  };
}

// ========== 4. 本地校验工具 ==========

/**
 * isTime(t) —— 检查字符串是否是合法的 "HH:MM" 24 小时制时间
 * 参数：t 待检查的字符串；返回：true/false。
 * 正则含义：([01]\d|2[0-3]) 匹配 00~19 或 20~23 的小时，
 * [0-5]\d 匹配 00~59 的分钟；|| "" 防止传入 null/undefined 报错。
 */
function isTime(t) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(t || "");
}

/**
 * distKm(a, b) —— 计算两个经纬度点之间的直线距离（公里）
 * 参数：a/b 均为 { latitude: 纬度, longitude: 经度 }。
 * 算法：Haversine（半正矢）公式——把地球近似成半径 6371km 的球体，
 * 用球面三角算两点的大圆距离。地球是球形的，直接对经纬度用勾股定理
 * 误差会随纬度变大，所以采用这个标准近似公式。
 * 返回：距离公里数（直线距离，不是实际路程）。
 */
function distKm(a, b) {
  const R = 6371;
  const rad = (v) => (v * Math.PI) / 180; // 角度转弧度：三角函数只认弧度
  const dLat = rad(b.latitude - a.latitude);
  const dLng = rad(b.longitude - a.longitude);
  const h =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h))); // Math.min(1,...) 防浮点误差导致 sqrt>1 出 NaN
}

/**
 * validate(route, opts) —— 本地校验模型返回的路线是否可用
 * 干什么：这是「防模型胡说八道」的关键闸门。模型的常见问题：编造不存在的
 *   spot_id/food_id、同一天站点重复、离开时间早于到达时间、前后站点时间
 *   倒挂、续游时把已逛过的景点又排进来——这里逐条拦截。
 * 什么时候被调用：planRoute() 每次拿到模型返回后（含重试）都先过一遍它；
 *   返回 false 就触发重试或离线兜底。
 * 参数：route = 模型输出的路线对象；opts = 规划选项（用到其中的 visited）。
 * 返回：true = 路线合格可用；false = 有任何一项问题。
 */
// 本地校验：id 存在、结构完整、时间不倒挂、站点不重复、美食合法；续游时不得包含已游览景点
function validate(route, opts) {
  if (!route || !Array.isArray(route.days) || !route.days.length) return false; // 基本结构：必须有非空 days 数组
  if (route.days.length > 5) return false; // 最多 5 天，防止模型乱加天数
  const ids = {};                // 合法景点 id 集合（内置 + 动态）
  allSpots().forEach((s) => (ids[s.id] = true));
  const foodIds = {};            // 合法美食 id 集合
  foods.forEach((f) => (foodIds[f.id] = true));
  const visited = {};            // 续游模式下已游览的景点，不允许再出现
  ((opts && opts.visited) || []).forEach((id) => (visited[id] = true));

  for (const d of route.days) {
    const stops = d.stops;
    if (!Array.isArray(stops) || !stops.length || stops.length > 6) return false; // 每天 1~6 站
    const seenDay = {}; // 当天已出现的站点，用于查重
    let prevLeave = ""; // 上一站的离开时间，用于检查时间不倒挂
    for (const st of stops) {
      if (!st || !ids[st.spot_id]) return false;   // 景点 id 必须在数据卡里存在
      if (seenDay[st.spot_id]) return false;       // 同一天不得重复排同一景点
      if (visited[st.spot_id]) return false;       // 续游：已游览的不得再出现
      seenDay[st.spot_id] = true;
      if (st.arrive && !isTime(st.arrive)) return false;
      if (st.leave && !isTime(st.leave)) return false;
      // "HH:MM" 格式的字符串按字典序比较恰好等于按时间先后比较，可直接用 < 号
      if (st.arrive && st.leave && st.leave < st.arrive) return false;       // 本站：离开不能早于到达
      if (st.arrive && prevLeave && st.arrive < prevLeave) return false;     // 本站到达不能早于上一站离开
      if (st.leave) prevLeave = st.leave;
      else if (st.arrive) prevLeave = st.arrive;
    }
    // 检查用餐安排：food_id 必须存在，时间格式必须合法
    for (const m of d.meals || []) {
      if (!m || !m.food_id || !foodIds[m.food_id]) return false;
      if (m.time && !isTime(m.time)) return false;
    }
  }
  return true;
}

/**
 * attachNames(route) —— 给每个站点补上景点中文名
 * 干什么：模型只输出 spot_id（省 token、防写错名字），这里按 id 查数据把
 *   名字写进 st.name，页面渲染时就不用再逐个查表。
 * 什么时候被调用：planRoute 的 done() 里，路线定稿交还页面之前。
 * 参数/返回：原地修改 route 并返回它（方便链式使用）。
 */
function attachNames(route) {
  (route.days || []).forEach((d) =>
    (d.stops || []).forEach((st) => {
      const s = spotById(st.spot_id);
      if (s) st.name = s.name; // 查不到（如异常 id）就跳过，不写坏数据
    })
  );
  return route;
}

// ========== 5. 调用大模型的通道（云函数 / 本地直连） ==========

// 云函数通用调用：密钥与 prompt 都在云端；加超时保护，避免未部署时无限挂起
/**
 * callCloudFn(name, payload, cb) —— 通用的「调用云函数」封装
 * 干什么：把 payload 发给名为 name 的云函数，拿回结果。
 * 为什么要自己加 setTimeout：如果云函数没部署或云端卡住，
 *   wx.cloud.callFunction 可能一直不回调，界面就会无限转圈；
 *   到点强制报 "cloud timeout" 错，让上层尽快走重试/兜底。
 * wx.cloud.callFunction：小程序调用云函数的标准 API——把参数发到微信
 *   云端、执行 cloudfunctions/<name> 目录下的函数、拿回其返回值。
 * 参数：name = 云函数名（如 "plan"）；payload = 发送的数据；
 *       cb(err, result) = 错误优先回调。
 */
function callCloudFn(name, payload, cb) {
  // 云开发未开启、或当前微信基础库不支持云能力 → 本通道直接判定不可用
  if (!config.useCloud || !wx.cloud || !wx.cloud.callFunction) return cb(new Error("cloud unavailable"));
  let done = false;
  // finish 保证回调只执行一次：超时闹钟和 success/fail 可能赛跑，
  // 用 done 标志位挡住后到的那一个，避免上层收到两次结果。
  const finish = (err, result) => {
    if (done) return;
    done = true;
    cb(err, result);
  };
  const timer = setTimeout(() => finish(new Error("cloud timeout")), payload.timeout || config.timeout);
  wx.cloud.callFunction({
    name: name,
    data: payload,
    success(res) {
      clearTimeout(timer); // 正常回来了，撤掉超时闹钟
      const r = res && res.result; // res.result 就是云函数 return 的对象
      if (!r) return finish(new Error("empty cloud result"));
      if (r.error) return finish(new Error(r.error)); // 云函数内部出错时用 error 字段传回原因
      finish(null, r);
    },
    fail(e) {
      clearTimeout(timer);
      finish(new Error((e && e.errMsg) || "cloud call failed"));
    }
  });
}

/**
 * callCloud(payload, cb) —— 走云函数 plan 调模型（生产推荐通道）
 * 干什么：把 system/user 提示词发给云函数，由云函数在云端拿着密钥请求模型，
 *   密钥全程不经过手机。返回的路线可能藏在 r.route 或 r.data 字段——
 *   兼容云函数的两种返回格式。
 * 参数：payload = payloadOf() 的产物（maxTokens/timeout/temperature 按需透传）；
 *       cb(err, route)。
 */
function callCloud(payload, cb) {
  const data = { system: payload.system, user: payload.user };
  if (payload.maxTokens) data.max_tokens = payload.maxTokens;
  if (payload.timeout) data.timeout = payload.timeout;
  if (payload.temperature) data.temperature = payload.temperature;
  callCloudFn("plan", data, (err, r) => {
    if (err) return cb(err);
    if (r.route) return cb(null, r.route);
    if (r.data) return cb(null, r.data);
    cb(new Error("empty cloud result"));
  });
}

/**
 * balanceJSON(s) —— 修复「被截断或带非法字符」的 JSON 文本
 * 干什么：逐字符扫描字符串，做两件事：
 *   ① 在字符串外，用栈记录每个 { 和 [，结尾把没闭合的括号补齐
 *      —— 应对模型输出到一半被 max_tokens 截断的情况；
 *   ② 在字符串内，把裸换行/回车/Tab 转义成 \n \r \t
 *      —— JSON 规范不允许字符串里出现真实换行，模型偶尔会犯这个错。
 * 实现要点：inStr 标记「当前是否在双引号字符串内部」，esc 标记
 *   「上一个字符是不是反斜杠转义符」，两种上下文下的处理完全不同。
 * 参数：s 原始文本；返回：修复后的文本（不保证一定能 parse，但成功率大增）。
 */
// 从模型输出里截出第一个完整 JSON（容忍前后夹带的说明文字）
// 模型偶发输出被截断或带尾逗号：按括号配对补齐，再把字符串里的裸换行转义
function balanceJSON(s) {
  let out = "";
  let inStr = false;
  let esc = false;
  const stack = [];
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (esc) {
        out += ch;
        esc = false;
      } else if (ch === "\\") {
        out += ch;
        esc = true;
      } else if (ch === '"') {
        inStr = false;
        out += ch;
      } else if (ch === "\n") {
        out += "\\n";
      } else if (ch === "\r") {
        out += "\\r";
      } else if (ch === "\t") {
        out += "\\t";
      } else {
        out += ch;
      }
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
    } else if (ch === "{" || ch === "[") {
      stack.push(ch);
      out += ch;
    } else if (ch === "}" || ch === "]") {
      const open = ch === "}" ? "{" : "[";
      if (stack.length && stack[stack.length - 1] === open) stack.pop();
      out += ch;
    } else {
      out += ch;
    }
  }
  if (inStr) out += '"'; // 扫描结束时还停在字符串里 → 补一个闭合引号
  while (stack.length) out += stack.pop() === "{" ? "}" : "]"; // 把没闭合的括号从内到外补齐
  return out;
}

/**
 * extractJSON(text) —— 从模型回复里抠出第一个完整 JSON 对象
 * 干什么：模型回复经常夹带解释文字或 markdown 代码块（```json ... ```），
 *   本函数层层容错地把它变成可用对象：
 *   ① 去掉 ```json / ``` 围栏标记；
 *   ② 取第一个 { 到最后一个 } 的片段，直接 JSON.parse（最理想情况）；
 *   ③ 失败则调 balanceJSON 补括号，再用正则删掉 } ] 前的尾逗号，再 parse；
 *   ④ 还不行就抛 "bad json"（上层归类为 format 错误，走重试/兜底）。
 * 参数：text 模型回复原文；返回：解析出的对象；抛错：文本里根本没有 JSON。
 */
function extractJSON(text) {
  const clean = String(text || "").replace(/```json|```/g, "").trim(); // ① 剥掉 markdown 围栏
  const start = clean.indexOf("{");
  if (start < 0) throw new Error("bad json"); // 连 { 都没有，肯定不是 JSON
  const end = clean.lastIndexOf("}");
  if (end > start) {
    try {
      return JSON.parse(clean.slice(start, end + 1)); // ② 先赌一把最理想的情况
    } catch (e) {} // 失败不慌，进入修复流程
  }
  // ③ 修复：补括号 + 删尾逗号（正则把 ", }" / ",]" 这类非法写法洗掉）
  const fixed = balanceJSON(clean.slice(start)).replace(/,\s*([}\]])/g, "$1");
  try {
    return JSON.parse(fixed);
  } catch (e) {
    // ④ 彻底救不回来：打印头尾片段方便排查，抛错交给上层处理
    console.warn("[json] parse failed", clean.slice(0, 160), clean.slice(-160));
    throw new Error("bad json");
  }
}

/**
 * callHttp(payload, cb) —— 本地直连大模型（开发调试通道）
 * 干什么：小程序直接向 OpenAI 兼容接口（baseUrl + /chat/completions）
 *   发 HTTP 请求拿模型回复。
 * wx.request：小程序里发网络请求的 API，相当于浏览器里的 fetch；
 *   注意正式小程序必须在微信公众平台后台配置 request 合法域名才能调通。
 * 参数优先级：用户自填配置 > 开发者 config.local 配置；
 *   baseUrl/apiKey/model 缺任何一个就报 "llm not configured"。
 * temperature（温度参数）：控制模型输出的随机性——0 最保守稳定，
 *   越大越发散有创意；行程规划默认取 0.7 兼顾稳定与灵活。
 */
// 直连：用户自填配置优先（密钥只存本机），其次开发者配置；生产建议走云函数
function callHttp(payload, cb) {
  const user = config.userConfig();
  const baseUrl = (user && user.baseUrl) || config.baseUrl;
  const apiKey = (user && user.apiKey) || config.apiKey;
  const model = (user && user.model) || config.model;
  if (!baseUrl || !apiKey || !model) return cb(new Error("llm not configured"));
  wx.request({
    // replace(/\/$/, "") 去掉 baseUrl 末尾可能多写的 "/"，避免拼出双斜杠
    url: baseUrl.replace(/\/$/, "") + "/chat/completions",
    method: "POST",
    timeout: payload.timeout || config.timeout,
    // Bearer Token 鉴权：把密钥放进请求头，这是 OpenAI 兼容服务的通用做法
    header: { "content-type": "application/json", Authorization: "Bearer " + apiKey },
    // 请求体：立即执行函数（IIFE）现场构造，只为少写几行 if 赋值
    data: (() => {
      const body = {
        model: model,
        temperature: payload.temperature || 0.7,
        messages: [
          { role: "system", content: payload.system },
          { role: "user", content: payload.user }
        ]
      };
      if (payload.maxTokens) body.max_tokens = payload.maxTokens; // 限制回复长度上限
      return body;
    })(),
    success(res) {
      try {
        // OpenAI 风格响应结构：res.data.choices[0].message.content = 模型回复正文
        // 这一长串 && 是逐层判空，任何一层缺失都退回空串，防止直接报错
        const text = (res.data && res.data.choices && res.data.choices[0] &&
          res.data.choices[0].message && res.data.choices[0].message.content) || "";
        cb(null, extractJSON(text)); // 把回复文本抠成 JSON 对象再回传
      } catch (e) {
        cb(new Error("bad json")); // extractJSON 抛错 → 归类为格式错误
      }
    },
    fail(e) { cb(new Error((e && e.errMsg) || "http fail")); }
  });
}

/**
 * attempt(payload, cb) —— 一次完整的「取 JSON」尝试（含通道自动切换）
 * 干什么：按优先级选通道并自动降级：
 *   用户自填了配置 → 先直连，失败再试云函数；
 *   没自填 → 先云函数，失败再试直连。
 * 为什么这样排：用户自己填的服务通常更可控（云函数可能没部署或没配密钥）；
 *   反过来没自填时云函数才是正路。两条通道都失败时，挑「更能说明真实原因」
 *   的那个错误往外报（见函数内注释）。
 * 注意：这里只管「拿到 JSON 对象」，不管内容是否合规——校验在 planRoute 做。
 * 参数：payload 同 payloadOf 的返回；cb(err, obj)。
 */
function attempt(payload, cb) {
  // 用户已自填 LLM 服务时直连优先，避免云函数未配置导致的无效等待
  if (config.userConfig()) {
    return callHttp(payload, (err, route) => {
      if (!err) return cb(null, route);
      // 云函数也失败时，优先回报告直连的错误（更能说明问题，如域名未配置）
      callCloud(payload, (err2, r2) => {
        if (!err2) return cb(null, r2);
        cb(err);
      });
    });
  }
  callCloud(payload, (err, route) => {
    if (!err) return cb(null, route);
    callHttp(payload, (err2, r2) => {
      if (!err2) return cb(null, r2);
      // 用户没填配置时，"llm not configured" 比云函数未部署更贴近原因
      cb(err2 && err2.message !== "llm not configured" ? err2 : err);
    });
  });
}

// ========== 6. 离线兜底：不靠模型也能排出路线 ==========
// 触发条件：模型连不上、输出校验两次都不过、或整体超时（见第 7 区块）。
// 思路：用人工预设的「经典游览顺序」+ 主题偏好，按每天 N 站机械切片，
//   时间从早 8:30 起每站 +130 分钟顺排，保证结构合法、肯定能显示。

// ---- 离线兜底：按天数与主题生成，不再恒定四站 ----

// 人工排定的基础顺序：把 23 个内置景点按「地理位置顺路 + 重要性」预先串好。
// 兜底算法就按这个顺序依次取景点，保证路线至少看起来是「顺路」的。
const BASE_ORDER = [
  "LY-006", "LY-011", "LY-010", "LY-004", "LY-012", "LY-013", "LY-015", "LY-016",
  "LY-003", "LY-001", "LY-002", "LY-007", "LY-005", "LY-008", "LY-009", "LY-014",
  "LY-018", "LY-020", "LY-017", "LY-019", "LY-021", "LY-022", "LY-023"
];

// 主题偏好：用户选了某主题时，把对应景点提到队列前面优先安排。
// 例如选「夜游」就把应天门(012)、天堂明堂(013)、洛邑古城(014)放最前。
const THEME_PREF = {
  "武周人文": ["LY-006", "LY-002", "LY-012", "LY-017"],
  "文明探源": ["LY-005", "LY-008", "LY-006", "LY-004"],
  "夜游": ["LY-012", "LY-013", "LY-014"],
  "亲子": ["LY-004", "LY-005", "LY-009", "LY-010"],
  "美食打卡": ["LY-012", "LY-013", "LY-015"]
};

/**
 * daySpec(days) —— 把「半日/1日/2日/3日」换算成排期参数
 * 参数：days 用户输入的字符串；
 * 返回：{ n: 天数, per: 每天站点数 }。
 *   半日 → 1 天 2 站；单日 → 4 站；多日 → 每天 3 站。
 *   多日时 n 被 clamp 到 1~3（超过 3 天也按 3 天算，避免排太满）。
 */
function daySpec(days) {
  if (days === "半日") return { n: 1, per: 2 };
  const m = /(\d+)/.exec(String(days || "")); // 从字符串里抓出数字
  const n = Math.min(3, Math.max(1, m ? +m[1] : 1)); // +m[1] 把字符串转数字
  return { n: n, per: n === 1 ? 4 : 3 }; // 单日 4 站，多日每天 3 站
}

/**
 * themedOrder(themes) —— 生成主题加权后的景点 id 队列
 * 干什么：把用户所选主题对应的偏好景点依次去重排到队首，
 *   再把 BASE_ORDER 里剩下的景点按原顺序接在后面。
 *   没选主题就直接返回 BASE_ORDER 的副本（slice() 复制一份）。
 */
function themedOrder(themes) {
  const pref = [];
  // 把各主题的偏好景点依次塞进 pref，已出现过的跳过（去重）
  (themes || []).forEach((t) => (THEME_PREF[t] || []).forEach((id) => {
    if (pref.indexOf(id) < 0) pref.push(id);
  }));
  if (!pref.length) return BASE_ORDER.slice();
  // 队首 = 偏好景点；队尾 = BASE_ORDER 里没进队首的其余景点
  return pref.concat(BASE_ORDER.filter((id) => pref.indexOf(id) < 0));
}

/**
 * orderFor(opts) —— 决定兜底算法用哪条景点 id 队列
 * 干什么：普通模式直接用 themedOrder 的主题加权队列；
 *   续游模式：先收集原路线(baseRoute)里尚未游览的站点（尊重用户已有规划），
 *   再把主题队列里其他没去过的景点补在后面；全被排光则退回主题队列。
 * 参数：opts 包含 continueMode / visited / baseRoute / themes。
 * 返回：景点 id 数组。
 */
// 续游时优先原路线中未游览的站点，再补其他未游览景点
function orderFor(opts) {
  if (!opts || !opts.continueMode) return themedOrder(opts && opts.themes);
  const visited = {};
  (opts.visited || []).forEach((id) => (visited[id] = true));
  const ids = [];
  // push：把 id 加入队列，但跳过「已游览」和「已存在」的
  const push = (id) => {
    if (id && !visited[id] && ids.indexOf(id) < 0) ids.push(id);
  };
  // 第一步：按原路线顺序把未游览的站点都收进来
  ((opts.baseRoute && opts.baseRoute.days) || []).forEach((d) =>
    (d.stops || []).forEach((s) => push(s.spot_id))
  );
  // 第二步：把主题队列里其他没去过的景点补在后面
  themedOrder(opts.themes).forEach(push);
  return ids.length ? ids : themedOrder(opts.themes); // 全被排光时退回主题队列
}

// 时间工具："HH:MM" 字符串 ↔ 从 0 点起算的分钟数，互相换算，方便做加减法
// toMin("08:30") → 510；toTime(630) → "10:30"
function toMin(t) { const p = String(t).split(":"); return +p[0] * 60 + (+p[1] || 0); }
function toTime(m) {
  const v = Math.min(m, 23 * 60 + 30); // 超过 23:30 一律截断，防止排到半夜
  return String(Math.floor(v / 60)).padStart(2, "0") + ":" + String(v % 60).padStart(2, "0");
}

// 给当天站点挑一家「顺路」餐馆：优先 near 字段命中当天景点的、且没被用过的；
// 都没有就随便找一家没用过的，再不行用第一家兜底
function nearFood(stopIds, used) {
  const hit = foods.find((f) => stopIds.indexOf(f.near) >= 0 && !used[f.id]);
  return hit || foods.find((f) => !used[f.id]) || foods[0];
}

/**
 * fallbackPlan(opts) —— 生成离线简版路线（本文件兜底链路的最后一环）
 * 干什么：完全不调模型，纯本地算法排一份「一定能用」的路线。
 * 算法思路：
 *   ① daySpec 定出天数 n 和每天站点数 per；
 *   ② orderFor 拿到景点 id 队列，按 [0,per)、[per,2per)… 切片分给每天；
 *   ③ 每天从 08:30 开始，每站停留 120 分钟、路上留 10 分钟（cursor += 130）；
 *   ④ 每天 ≥3 站时安排一顿 12:30 的午餐（nearFood 顺路选店）；
 *   ⑤ 打上 offline: true 标记，页面会显示「离线简版」提示。
 * 参数：opts 与 planRoute 的 opts 同构；
 * 返回：与模型输出同构的路线对象 { days, wzt_message, offline }。
 */
function fallbackPlan(opts) {
  const spec = daySpec(opts && opts.days);
  const order = orderFor(opts);
  const days = [];
  for (let d = 0; d < spec.n; d++) {
    // 按每站 per 个切片，把景点 id 队列分给各天
    const ids = order.slice(d * spec.per, d * spec.per + spec.per);
    if (!ids.length) break;
    let cursor = toMin("08:30"); // 当天从 8:30 开始排
    const stops = [];
    ids.forEach((id) => {
      const s = SPOT_BY_ID[id];
      stops.push({
        spot_id: id, name: s.name,
        arrive: toTime(cursor), leave: toTime(cursor + 120), // 每站固定 120 分钟
        note: "离线简版安排", story_hint: ""
      });
      cursor += 130; // 120 分钟游玩 + 10 分钟路上
    });
    const meals = [];
    if (spec.per >= 3) {
      // 当天 ≥3 站时安排午餐；nearFood 找一家顺路的
      const f = nearFood(ids, {});
      if (f) meals.push({ food_id: f.id, time: "12:30", note: f.tips || "" });
    }
    days.push({ stops: stops, meals: meals, legs: [] }); // legs 留空，页面会按坐标补
  }
  return {
    days,
    wzt_message: opts && opts.continueMode
      ? "朕接着你走过的路，把没逛的排了排，回头再细拟。"
      : "模型未配置或配置有误，朕先按 " + (spec.n > 1 ? spec.n + " 日" : "一日") + "给你排了简版，回头再细拟。",
    offline: true // 页面根据这个标志展示「离线简版」提示
  };
}

/**
 * errKind(e) —— 把错误归类，供上层决定向用户提示什么
 * 参数：e = Error 对象或字符串；
 * 返回三类："format" = 模型有回复但内容解析不了；
 *          "config" = 压根没配置可用通道；
 *          "llm"    = 其余情况（网络不通、服务报错等）。
 * 为什么要分类：用户看到「连接失败」和「输出格式不对」的应对方式完全不同，
 * 误报会误导排查方向。
 */
// 区分错误类型：llm 连不上 / format 模型有返回但输出不可用 / config 没配置
function errKind(e) {
  if (!e) return "";
  const m = String(e.message || e);
  if (m.indexOf("bad json") >= 0 || m.indexOf("无法解析") >= 0 || m.indexOf("empty completion") >= 0) return "format";
  if (m.indexOf("not configured") >= 0 || m.indexOf("cloud unavailable") >= 0 || m.indexOf("empty cloud result") >= 0) return "config";
  return "llm";
}

// ========== 7. 主流程：planRoute（规划 → 校验 → 重试 → 兜底） ==========

/**
 * planRoute(opts, cb) —— 路线规划总入口（对外导出的核心函数）
 * 什么时候被调用：pages/index/index.js 里用户点「开始规划」后。
 * 参数：opts = 用户选项（字段含义见 payloadOf 的注释）；
 * 回调 cb(err, route, offline, reason, detail)：
 *   route   = 最终路线对象（永远有值，最差也是离线版）；
 *   offline = true 表示这是兜底路线而非模型产物；
 *   reason  = 失败原因分类："llm" / "format" / "config" / "timeout" / ""；
 *   detail  = 具体错误文本，供调试展示。
 *
 * 完整链路（本文件的灵魂，按执行顺序读）：
 *   ① payloadOf(opts) 拼好提示词（system=规则+数据卡，user=本次参数）；
 *   ② 起一个 60 秒总闹钟 guard——任何通道挂起，到点直接出兜底路线，
 *      绝不让用户干等；
 *   ③ attempt() 走通道拿 JSON → validate() 本地校验；
 *   ④ 校验不过：在 user 消息尾部追加「上次输出未通过校验」的纠错提示，
 *      再 attempt() 一次（只重试这一次）；
 *   ⑤ 两次都失败：errKind 归类原因，fallbackPlan 出离线路线；
 *   ⑥ 无论哪条路出来的路线，done() 里统一收尾：记录出发点 →
 *      order.anchorRoute 本地几何重排（防折返双保险）→ attachNames 补名
 *      → cb 交还给页面。
 */
function planRoute(opts, cb) {
  const payload = payloadOf(opts);
  let settled = false; // 「只结算一次」标志：超时闹钟和正常回调可能赛跑，谁先到听谁的
  // reason：llm 调用失败 / format 输出不合规 / timeout 超时；detail 为具体错误信息
  const done = (route, offline, reason, detail) => {
    if (settled) return;
    settled = true;
    // 记住出发点：舆图从当前位置开始画第一条线
    if (route && opts && opts.location) {
      route.start = { latitude: opts.location.latitude, longitude: opts.location.longitude };
    }
    if (route && !route.start) {
      console.warn("[plan] 无定位起点：首站不会按当前位置锚定");
    }
    // locationFallback：用户拒绝定位/定位失败时用了默认出发点，标记给页面显示提示
    if (route && opts && opts.locationFallback) {
      route.locationFallback = true;
      route.locationLabel = opts.locationLabel || "洛阳站";
    }
    // 逐日重排：极角 + 凸包首站 + 2-opt/Or-opt；首日锚定当前位置，次日接前一天末站
    // 为什么模型排完还要本地重排？模型对「不折返」的理解不可靠，
    // order.anchorRoute 用纯几何算法再优化一遍顺序，双保险。
    order.anchorRoute(route, {
      location: opts && opts.location,
      coordOf: coordOf
    });
    attachNames(route);
    cb(null, route, offline, reason || "", detail || "");
  };
  // 整体时限：任何通道挂起都兜底出路线，不让用户干等
  const guard = setTimeout(() => done(fallbackPlan(opts), true, "timeout", "模型调用超时"), 60000);
  const finish = (route, offline, reason, detail) => {
    clearTimeout(guard); // 正常出结果了，撤掉总闹钟
    done(route, offline, reason, detail);
  };

  // 第一轮：拿路线 + 校验
  attempt(payload, (err, route) => {
    if (!err && validate(route, opts)) return finish(route, false, "", "");

    // 校验失败或调用失败：带修正提示再试一次
    // 做法：system 保持不变，在 user 消息尾部追加一句「上次没通过校验」的
    // 具体原因清单，让模型有针对性地改正——比原样重发成功率高得多。
    const retry = Object.assign({}, payload, {
      user: payload.user + "\n注意：上一次输出未通过校验（未知spot_id/food_id、时间倒挂、站点重复、折返走回头路、包含已游览景点或格式不符），请只输出符合约定结构的 JSON，不要任何解释。"
    });
    // 第二轮：重试 + 再校验
    attempt(retry, (err2, route2) => {
      if (!err2 && validate(route2, opts)) return finish(route2, false, "", "");
      // 两次都失败：按错误类型归类，避免把"输出不合规"误报成"连接失败"
      // 归类优先级：只要有任何一次是连不上(llm)就报 llm；
      // 否则有配置问题(config)报 config；剩下都算模型输出不合规(format)。
      const k1 = errKind(err);
      const k2 = errKind(err2);
      let reason = "format";
      if (k1 === "llm" || k2 === "llm") reason = "llm";
      else if (k1 === "config" || k2 === "config") reason = "config";
      const detail = (err && err.message) || (err2 && err2.message) || "";
      console.warn("[plan] 兜底", reason, detail);
      finish(fallbackPlan(opts), true, reason, detail); // 最终防线：离线兜底路线
    });
  });
}

// ========== 8. 沿路补景：给路线「加料」 ==========
// 规划完成后，在路线两侧搜索值得讲的地标，让模型写成新景点档案+掌故，
// 再插回路线。整段流程（见 enrichRoute）：
//   取路网折线 → 两侧采样 POI 候选 → LLM 筛选哪些值得写 →
//   每个候选：检索素材 → LLM 分两轮成稿 → 落库 → 插入路线对应位置。

// ---- 沿路新景：顺路线取两侧 POI → LLM 筛选 → 检索素材 → LLM 成稿 → 插进路线 ----
const STORY_MIN = 4; // 每个新景点至少要有 4 段掌故才算合格，否则作废
const STORY_MAX = 4; // 最多保留 4 段，控制页面展示篇幅
const ENRICH_BUDGET = 120000; // 补景总预算 120 秒，到点把已完成的成果落盘

/**
 * filterPayload(cands, opts) —— 拼「让模型筛选候选地标」的提示词
 * 干什么：沿路搜到的 POI 鱼龙混杂（小区、便利店也有），用一次轻量
 *   模型调用只保留「地标级」的，输出 {"picks":[{name,reason}]}。
 * 参数：cands = 候选地标数组；opts 用到 themes 字段。
 */
function filterPayload(cands, opts) {
  return {
    system:
      "你是洛阳文旅内容策划。判断沿途这些地名里哪些值得写进展览讲解：只保留地标级——石窟、寺庙、古塔、城门、关隘、遗址、博物馆、名人故居、古道、历史街区；道路、店铺、广场、小区、写字楼、普通公园一律不要。有历史典故、名人轶事、建筑或考古价值者优先。只输出 JSON，不要解释：" +
      '{"picks":[{"name":"候选名称原文","reason":"一句话理由"}]}' +
      "规则：不要预设数量上限，符合地标标准就保留，按历史/建筑价值排序；都不合适就输出 {\"picks\":[]}。",
    user: JSON.stringify({ theme: (opts && opts.themes) || [], candidates: cands })
  };
}

// 掌故对象的 JSON 骨架：所有轮次成稿都要求模型按这个字段结构输出
const STORY_SCHEMA =
  '{"title":"","source_type":"","reliability":"","date":"","theme":"","summary":"","detail":"","quote":"","quote_source":"","source_url":"","tags":[],"script":""}';

/**
 * writeRules() —— 共用的「写作要求」提示词片段
 * 干什么：规定各字段的字数区间、取值枚举（reliability 只能取 高/中高/中/低/待考）、
 *   以及最重要的史实纪律：资料没有的不编、引文没有原文就留空、
 *   script 用武则天第一人称口播。profilePayload 和 morePayload 都会拼上它。
 */
function writeRules() {
  return "写作要求：" +
    "1) summary 50—100字，history 80—160字；highlights 3—4条；tips 3条；visit 各字段若无资料，用“以现场公告为准”“步行可达”等保守表述；" +
    "2) 掌故 title 12—20字，summary 1—2句，detail 90—150字；date、theme 尽量具体，无考则写“年代待考”；" +
    "3) quote 仅在检索资料出现原文时填写，quote_source 注明出处；没有原文就留空字符串，禁止自造引文；" +
    "4) reliability 只能取 高/中高/中/低/待考；source_type 只能取 正史/野史笔记/民间故事/碑刻考古/地方志/文学辞赋/网络资料；" +
    "5) script 是武则天第一人称口播台词，60—120字，口语化、带一点自得或八卦口吻，可自称“朕”；不得虚构资料未载的具体情节，野史条以“坊间说”开头；" +
    "6) nearby 只能从给定的“可填附近景点”里选；sources 用检索结果的标题与链接，最多3条。";
}

// 检索结果为空时附加给模型的警示语（宁可标"待考"也不许编）
function searchNote(results) {
  return results && results.length ? "" : "检索未返回结果：只写确凿通识，不确定的一律标“待考”，不要编造引文。";
}

/**
 * profilePayload(cand, results, nearby) —— 拼「首轮成稿」提示词
 * 干什么：让模型根据检索资料 + 候选地标信息，写出完整景点档案 + 4 段掌故。
 * 参数：cand = 候选地标（含名称/坐标等）；results = 检索到的素材数组；
 *       nearby = 可填的附近景点名单（限定模型只能从真实景点里选）。
 * 返回：{ system, user, maxTokens, temperature, timeout }。
 * temperature 0.35：写文史内容要低温度——更忠实资料、少发挥。
 * maxTokens 6144：限制回复长度上限，防止模型写太长被截半。
 */
// 第一次成稿：景点档案 + 3 段掌故（控制单次输出长度，避免被 max_tokens 截断）
function profilePayload(cand, results, nearby) {
  const schema =
    '{"spot":{"name":"","english_name":"","aliases":[],"category":"","type":"","era":"","district":"","address":"","heritage_level":[],"recommended_for":[],"summary":"","history":"","highlights":[{"name":"","description":""}],"visit":{"ticket":"","hours":"","suggested_duration":"","best_season":"","transport":""},"tips":[],"nearby":[],"sources":[{"name":"","url":""}]},' +
    '"stories":[' + STORY_SCHEMA + "]}";
  return {
    system:
      "你是《武后巡神都》小程序的文史编辑，负责把沿途小地名写成可讲解的景点资料。只依据用户给出的检索资料写作，资料没有的细节不要编，尤其不得伪造引文、年代、门票与开放时间。输出严格 JSON，不要 markdown 代码块，不要任何解释：" + schema +
      writeRules() +
      "本轮先写景点档案和 4 段掌故（最多 4 段），篇幅取要求下限，避免超长。",
    user: JSON.stringify({
      poi: { name: cand.name, type: cand.type, address: cand.address, near_stop: cand.near },
      search_results: results,
      nearby_options: nearby,
      note: searchNote(results)
    }),
    maxTokens: 6144,
    temperature: 0.35,
    timeout: 35000
  };
}

/**
 * morePayload(cand, results, spot, titles) —— 拼「补写掌故」提示词
 * 干什么：首轮只写出 1~3 段时，把已有标题列表传进去，让模型补写到 4 段
 *   且不许重复标题。
 */
// 第二次补写：再来 3 段，避免与已有标题重复
function morePayload(cand, results, spot, titles) {
  const schema = '{"stories":[' + STORY_SCHEMA + "]}";
  return {
    system:
      "接着为《武后巡神都》补写同一处沿途小景的掌故。只能依据检索资料，不得重复已有标题，不得自造引文。输出严格 JSON，不要解释：" + schema +
      writeRules() +
      "本轮再写 1—3 段，使总数达到 4 段；只输出 stories 数组。",
    user: JSON.stringify({
      poi: { name: cand.name, type: cand.type, address: cand.address },
      spot: { name: spot.name, summary: spot.summary, history: spot.history },
      search_results: results,
      existing_titles: titles
    }),
    maxTokens: 4096,
    timeout: 35000
  };
}

// ---------- 模型输出的清洗与规范化 ----------
// 模型返回的字段可能缺、可能超长、可能夹带换行，直接上页面会渲染崩坏。
// 下面这几个函数把「野生 JSON」洗成结构稳定的对象。

// 不是数组就当空数组，省去调用方逐个判空
function asArray(v) {
  return Array.isArray(v) ? v : [];
}

// 转字符串、压平空白、截断到 max 字——三合一清洗
function textOf(v, max) {
  return String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, max);
}

/**
 * normalizeSpot(raw, cand) —— 把模型写的景点档案洗成标准结构
 * 干什么：逐字段清洗 + 填默认值（门票没写就用"以现场公告为准"），
 *   坐标和封面直接取候选 POI 的真实数据（不让模型碰）。
 * 返回：合格的景点对象；返回 null = 关键字段缺失（无名字，或简介/历史/
 *   看点为空），这个景点就作废不用。
 */
function normalizeSpot(raw, cand) {
  if (!raw || !raw.name) return null;
  const visit = raw.visit || {};
  const spot = {
    id: "",
    name: textOf(raw.name, 40),
    english_name: textOf(raw.english_name, 80),
    aliases: asArray(raw.aliases).map((x) => textOf(x, 20)).filter(Boolean).slice(0, 4),
    category: textOf(raw.category, 20) || "沿途名胜",
    type: textOf(raw.type, 20) || "景点",
    era: textOf(raw.era, 60) || "年代待考",
    district: textOf(raw.district, 20) || "洛阳市",
    address: textOf(raw.address, 80) || textOf(cand.address, 80) || "洛阳市",
    heritage_level: asArray(raw.heritage_level).map((x) => textOf(x, 40)).filter(Boolean).slice(0, 3),
    must_see: false,
    recommended_for: asArray(raw.recommended_for).map((x) => textOf(x, 12)).filter(Boolean).slice(0, 4),
    summary: textOf(raw.summary, 220),
    history: textOf(raw.history, 400),
    highlights: asArray(raw.highlights)
      .map((h) => ({ name: textOf(h && h.name, 30), description: textOf(h && h.description, 200) }))
      .filter((h) => h.name && h.description)
      .slice(0, 4),
    visit: {
      ticket: textOf(visit.ticket, 60) || "以现场公告为准",
      hours: textOf(visit.hours, 120) || "以现场公告为准",
      suggested_duration: textOf(visit.suggested_duration, 30) || "0.5—1小时",
      best_season: textOf(visit.best_season, 40) || "四季皆宜",
      transport: textOf(visit.transport, 120) || "按导航前往"
    },
    tips: asArray(raw.tips).map((x) => textOf(x, 80)).filter(Boolean).slice(0, 4),
    nearby: asArray(raw.nearby).map((x) => textOf(x, 30)).filter(Boolean).slice(0, 4),
    sources: asArray(raw.sources)
      .map((x) => ({ name: textOf(x && x.name, 60), url: textOf(x && x.url, 200) }))
      .filter((x) => x.url)
      .slice(0, 3),
    cover: (cand && cand.photos && cand.photos[0]) || "",
    coords: [cand.lng, cand.lat]
  };
  if (!spot.summary || !spot.history || !spot.highlights.length) return null;
  return spot;
}

// 可信度白名单（枚举校验）：不在此列的值一律降级为"中"
const RELIABILITY = ["高", "中高", "中", "低", "待考"];

/**
 * normalizeStories(raw) —— 清洗模型写的掌故数组
 * 干什么：逐条洗字段、可信度不在白名单就降为"中"、低可信自动补出处
 *   "民间传说"；标题/简介/正文/口播稿缺任何一个就丢弃该条；
 *   最多保留 STORY_MAX 条。
 */
function normalizeStories(raw) {
  return asArray(raw)
    .map((s) => {
      const reliability = RELIABILITY.indexOf(s && s.reliability) >= 0 ? s.reliability : "中";
      return {
        title: textOf(s && s.title, 40),
        source_type: textOf(s && s.source_type, 20) || "网络资料",
        reliability: reliability,
        date: textOf(s && s.date, 40) || "年代待考",
        theme: textOf(s && s.theme, 20) || "沿途见闻",
        summary: textOf(s && s.summary, 160),
        detail: textOf(s && s.detail, 500),
        quote: textOf(s && s.quote, 200),
        quote_source: textOf(s && s.quote_source, 80) || (reliability === "低" ? "民间传说" : ""),
        source_url: textOf(s && s.source_url, 300),
        tags: asArray(s && s.tags).map((x) => textOf(x, 16)).filter(Boolean).slice(0, 4),
        script: textOf(s && s.script, 400)
      };
    })
    .filter((s) => s.title && s.summary && s.detail && s.script)
    .slice(0, STORY_MAX);
}

// 按标题去重：两轮生成的掌故可能撞题，留第一条
function dedupeStories(list) {
  const seen = {};
  return (list || []).filter((s) => {
    if (!s || !s.title || seen[s.title]) return false;
    seen[s.title] = true;
    return true;
  });
}

/**
 * composeSpot(cand, nearby, cb) —— 把一个候选地标写成完整景点（补景核心）
 * 什么时候被调用：enrichRoute 里模型筛选出候选后，逐个并发调用。
 * 流程（层层容错）：
 *   ① explore.searchSpot 检索素材（必应 RSS）；
 *   ② writeProfile：按 profilePayload 让模型写「档案+掌故」，
 *      掌故不足 4 段但档案合格时，writeMore 再补一轮；
 *      输出解析失败则带纠错提示重试（left 控制最多重试次数）；
 *   ③ 掌故凑不够 4 段就整个作废（cb(null, [])），宁缺毋滥；
 *   ④ finishSpot：高德没给封面图时补一次必应图片搜索。
 * 回调 cb(spot, stories)：spot 为 null 表示写作失败。
 */
function composeSpot(cand, nearby, cb) {
  explore.searchSpot(cand.name, (results) => {
    console.info("[enrich] search", cand.name, (results || []).length);
    // 高德 POI 没带图时，补一次必应图片搜索；失败就继续用分类封面
    const finishSpot = (spot, stories) => {
      if (spot && !spot.cover) {
        explore.imageSearch(spot.name, (url) => {
          if (url) spot.cover = url;
          console.info("[enrich] image", spot.name, url ? "bing" : "fallback");
          cb(spot, stories);
        });
      } else {
        cb(spot, stories);
      }
    };
    // writeMore：掌故不足 4 段时补写一轮，最多再试 left 次
    const writeMore = (spot, first, left, note) => {
      const payload = morePayload(cand, results, spot, first.map((s) => s.title));
      if (note) payload.user += "\n注意：" + note; // 纠错提示追加到 user 消息尾部
      attempt(payload, (err, obj) => {
        const more = !err && obj ? normalizeStories(obj.stories) : [];
        const merged = dedupeStories(first.concat(more)).slice(0, STORY_MAX);
        if (merged.length >= STORY_MIN) return finishSpot(spot, merged);
        // 还不够 4 段就再试一次（left 递减，避免无限重试）
        if (left > 0) return writeMore(spot, first, left - 1, "严格只输出JSON；detail 60—100字、script 50—90字，闭合所有括号。");
        console.warn("[enrich] stories insufficient", cand.name, first.length + more.length);
        cb(null, []); // 彻底凑不够，整个候选作废
      });
    };
    // writeProfile：首轮成稿入口，最多重试 left 次
    const writeProfile = (left, note) => {
      const payload = profilePayload(cand, results, nearby);
      if (note) payload.user += "\n注意：" + note;
      attempt(payload, (err, obj) => {
        if (!err && obj) {
          const spot = normalizeSpot(obj.spot, cand);
          const first = normalizeStories(obj.stories);
          if (spot && first.length >= STORY_MIN) return finishSpot(spot, first.slice(0, STORY_MAX));
          if (spot && first.length >= 1) return writeMore(spot, first, 1, ""); // 档案合格但掌故不足，补一轮
        }
        if (left > 0) {
          return writeProfile(left - 1, "严格只输出JSON；只写字段，不要解释；detail 60—100字、script 50—90字，闭合所有括号。");
        }
        console.warn("[enrich] profile fail", cand.name, err && err.message);
        cb(null, []);
      });
    };
    writeProfile(2, ""); // 首轮最多重试 2 次
  });
}

/**
 * insertStop(route, spot, stories) —— 把新景点插进路线的合适位置
 * 思路：遍历所有天的所有站，找直线距离最近的一站，把新景点插到它后面
 *   （顺路加游，不另开方向）；插入后从新站的离开时间起，把当天后续
 *   站点整体顺延，避免出现「下一站到达早于上一站离开」的倒挂。
 * 限制：一天最多 8 站，防止越补越多、时间推到深夜。
 * 返回：插入的 stop 对象；null = 没有合适位置（如缺坐标/当天已满）。
 */
// 插到离它最近的一站之后，并顺延后续站点时间，保证时间不倒挂
function insertStop(route, spot, stories) {
  const c = spot.coords;
  if (!c || !c.length) return null;
  let best = null; // 找离新景点最近的「已有站点」，记为 (di, si)
  (route.days || []).forEach((d, di) => {
    // 补景不按 2 个截断；但一天最多 8 站，避免时间被推到 23:30 之后
    if ((d.stops || []).length >= 8) return;
    (d.stops || []).forEach((st, si) => {
      const sc = coordOf(st.spot_id);
      if (!sc) return;
      const km = distKm({ latitude: c[1], longitude: c[0] }, { latitude: sc[1], longitude: sc[0] });
      if (!best || km < best.km) best = { km: km, di: di, si: si };
    });
  });
  if (!best) return null;

  const day = route.days[best.di];
  const prev = day.stops[best.si];
  // 新站的到达时间 = 前一站的离开时间 + 15 分钟路上缓冲；
  // 如果前一站只有到达时间，就按游玩 120 分钟估算离开；都没有就 09:00 起
  const start = prev && prev.leave ? toMin(prev.leave) + 15
    : prev && prev.arrive ? toMin(prev.arrive) + 120
      : toMin("09:00");
  const leave = start + 45; // 新景点固定 45 分钟游玩
  const stop = {
    spot_id: spot.id,
    name: spot.name,
    arrive: toTime(start),
    leave: toTime(leave),
    note: "沿路新景 · 半路加游",
    story_hint: (stories[0] || {}).title || "", // 地图页显示角标时用的故事标题
    dynamic: true // 标记「动态新增」，与内置景点区分
  };
  // splice(pos, 0, stop) 在 best.si 后一位插入，不删除任何元素
  day.stops.splice(best.si + 1, 0, stop);

  // 把当天后续站点整体顺延，保证时间不倒挂
  let cursor = leave + 10; // 从新站离开 + 10 分钟路上起
  for (let i = best.si + 2; i < day.stops.length; i++) {
    const st = day.stops[i];
    let a = st.arrive ? toMin(st.arrive) : cursor;
    let l = st.leave ? toMin(st.leave) : a + 120;
    if (a < cursor) { // 出现倒挂 → 把这一站整体往后挪
      const delta = cursor - a;
      a += delta;
      l += delta;
      st.arrive = toTime(a);
      st.leave = toTime(l);
    }
    cursor = l + 10;
  }
  // 原 legs（交通段）是按旧顺序算的，插入新站后不再准确，清空让地图页重算
  day.legs = [];
  return stop;
}

/**
 * routeLegs(route) —— 把每天的景点按顺序串成「路段」列表
 * 干什么：相邻两站连成一段 leg；直线 ≤1.8km 判为步行，否则驾车。
 * 用途：交给 pathUtil 换成真实路网折线，再交给 explore 沿折线两侧搜 POI。
 * 返回：[{ o: 起点坐标, d: 终点坐标, mode, day }, ...]
 */
// 把每天的景点按顺序串成路网 legs，供路径规划与沿路扫描
function routeLegs(route) {
  const legs = [];
  (route.days || []).forEach((day, di) => {
    // 把当天所有站点的坐标抽出来（缺坐标的站点跳过）
    const nodes = (day.stops || [])
      .map((st) => {
        const c = coordOf(st.spot_id);
        return c ? { longitude: c[0], latitude: c[1] } : null;
      })
      .filter(Boolean);
    // 相邻两站连成一段 leg
    for (let i = 0; i < nodes.length - 1; i++) {
      const a = nodes[i];
      const b = nodes[i + 1];
      legs.push({
        o: a,
        d: b,
        mode: distKm(a, b) <= 1.8 ? "walking" : "driving", // 1.8km 以内步行，否则打车
        day: di
      });
    }
  });
  return legs;
}

/**
 * enrichRoute(route, opts, cb) —— 沿路补景总入口
 * 什么时候被调用：首页拿到路线跳转舆图后，在后台异步执行（不阻塞出图）。
 * 参数：route = 已规划路线；opts 用到 days/themes；
 * 回调 cb(err, route, addedNames, reason)：addedNames = 新增景点名数组。
 *
 * 执行顺序：
 *   ① 前置检查：空路线/离线路线/没配模型 → 直接结束（分别报
 *      empty/offline/config）；
 *   ② 起 ENRICH_BUDGET（120 秒）总闹钟，到点就把已完成的成果落盘；
 *   ③ routeLegs + pathUtil.routeDetails 拿真实路网折线（按天分组，
 *      避免多日行程跨日处连出直线）；
 *   ④ explore.candidates 沿折线采样搜周边 POI，isKnown 过滤掉已收录的
 *      同名/近名景点，最多留 24 个候选；
 *   ⑤ attempt(filterPayload...) 让模型筛出值得写的地标，名称做包含式
 *      模糊匹配（模型可能微调名称）；
 *   ⑥ 对每个选中地标并发（限 3，防打爆模型 QPS）调 composeSpot 成稿；
 *   ⑦ 全部完成后 flush()：把新景点 dyn.save 落库，并 insertStop 插进路线。
 * 注意 flush/finish 都有防重入标志：闹钟和正常完成赛跑时只结算一次。
 */
// 规划完成后调用：就地改写 route，并把新景落库
function enrichRoute(route, opts, cb) {
  const added = []; // 已插入路线的新景点名（用于页面展示）
  const ok = [];    // 成稿合格的 { spot, stories } 队列，等全部完成统一 flush
  let flushed = false;
  let finished = false;
  let timer = null;

  const flush = () => {
    if (flushed) return;
    flushed = true;
    // 把每个成稿景点落库（dyn.save 写进本机缓存）并插进路线
    ok.forEach((x) => {
      const saved = dyn.save(x.spot, x.stories);
      if (saved && insertStop(route, saved, x.stories)) added.push(saved.name);
    });
    console.info("[enrich] added", added.join("、") || "(none)");
  };
  const finish = (reason) => {
    if (finished) return;
    finished = true;
    if (timer) clearTimeout(timer);
    cb(null, route, added.slice(), reason || "");
  };

  // 前置检查：三种情况直接结束
  if (!route || !Array.isArray(route.days) || !route.days.length) return finish("empty");
  if (route.offline) return finish("offline"); // 离线路线没有路网，补景没意义
  if (!config.hasLLM()) return finish("config");

  // 总闹钟：到点就把已完成的成果落盘，不让用户等太久
  timer = setTimeout(() => {
    flush();
    finish("timeout");
  }, ENRICH_BUDGET);

  // 名称规范化：去掉所有空白，便于比较
  const norm = (n) => String(n || "").replace(/\s+/g, "");
  const knownNames = allSpots().map((s) => norm(s.name)).concat(foods.map((f) => norm(f.name)));
  // 同名或互相包含都算已收录，避免「周公庙」与「洛阳周公庙博物馆」重复生成
  const isKnown = (name) => {
    const n = norm(name);
    if (!n) return true;
    return knownNames.some((k) => k && (k.indexOf(n) >= 0 || n.indexOf(k) >= 0));
  };

  const legs = routeLegs(route);
  pathUtil.routeDetails(legs, (details) => {
    if (finished) return;
    // 按天分组，避免多日行程在跨日处连出直线
    const groups = [];
    legs.forEach((leg, i) => {
      if (!details[i]) return;
      const di = leg.day || 0;
      if (!groups[di]) groups[di] = [];
      groups[di].push(details[i]);
    });
    // 沿路网折线两侧采样搜 POI
    explore.candidates(route, coordOf, { pathGroups: groups }, (list) => {
      if (finished) return;
      const cands = list.filter((c) => !isKnown(c.name)).slice(0, 24);
    console.info("[enrich] candidates", list.length, "usable", cands.length);
    if (!cands.length) return finish("no-candidate");

    // 复用规划的 LLM 通道：先让模型决定讲哪几处
    attempt(filterPayload(cands, opts), (err, pick) => {
      if (finished) return;
      if (err || !pick || !Array.isArray(pick.picks)) return finish("llm");
      const chosen = [];
      pick.picks.forEach((p) => {
        const want = norm(p && p.name);
        if (!want) return;
        // 模型偶尔会改写名称（加空格、去掉前缀），做一次包含匹配
        const hit = cands.find((c) => norm(c.name) === want) ||
          cands.find((c) => norm(c.name).indexOf(want) >= 0 || want.indexOf(norm(c.name)) >= 0);
        if (hit && chosen.indexOf(hit) < 0) chosen.push(hit);
      });
      const pickedList = chosen;
      console.info("[enrich] picks", pickedList.map((p) => p.name).join("、") || "(none)");
      if (!pickedList.length) return finish("no-pick");

      const nearby = allSpots().map((s) => s.name).slice(0, 60); // 给模型限定「附近景点」候选范围
      // 不限制选出数量，但成稿并发控制在 3，避免一次打爆模型 QPS
      const CONCURRENCY = 3;
      let left = pickedList.length;
      let next = 0;
      // 串行队列 + 并发上限：每完成一个就启动下一个，始终保持最多 3 个在跑
      const startOne = () => {
        if (finished || next >= pickedList.length) return;
        const cand = pickedList[next++];
        composeSpot(cand, nearby, (spot, stories) => {
          if (!finished && spot && stories.length >= STORY_MIN) ok.push({ spot: spot, stories: stories });
          left--;
          if (!finished && left === 0) {
            flush();
            finish("");
            return;
          }
          if (!finished) startOne();
        });
      };
      // 启动前 3 个并发
      for (let i = 0; i < Math.min(CONCURRENCY, pickedList.length); i++) startOne();
    });
  });
  });
}

// ========== 9. 路线持久化与游览进度 ==========
// 路线对象本身只活在内存里，杀掉小程序进程就没了。所以规划成功后要写进
// 本地缓存（storage），下次冷启动（app.js onLaunch）再读回来。

// ---- 路线持久化 ----

// 整条路线的总站点数（历史清单里太短的路线不值得记录）
function stopCount(route) {
  return (route.days || []).reduce((a, d) => a + ((d.stops || []).length), 0);
}

/**
 * signature(route) —— 给路线算一个「指纹」字符串
 * 形如 "LY-006,LY-011|LY-004,LY-012"（各天站点 id 串起来再按天拼接）。
 * 用途：历史去重（同指纹只留最新一条）、校验游览进度是否属于当前路线。
 */
function signature(route) {
  return (route.days || []).map((d) => (d.stops || []).map((s) => s.spot_id).join(",")).join("|");
}

// ---- 游览进度（续游模式） ----

/**
 * loadProgress(route) —— 读取本机存的游览进度
 * 什么时候被调用：地图页打卡前后、首页判断是否续游时。
 * 返回：{ sig, visited, current, at } 或 null。
 * 校验 sig 必须与当前路线指纹一致——路线换了，旧进度就作废。
 */
function loadProgress(route) {
  if (!route) return null;
  try {
    const p = wx.getStorageSync(PROGRESS_KEY);
    if (p && p.sig === signature(route) && Array.isArray(p.visited)) return p;
  } catch (e) {} // 缓存读取失败当没存过
  return null;
}

/**
 * saveProgress(route, visited, current) —— 保存游览进度
 * 什么时候被调用：地图页用户把某站标记为「已游览」后。
 * 参数：visited = 已游览景点 id 数组；current = 当前所在站点 id。
 */
function saveProgress(route, visited, current) {
  if (!route) return;
  try {
    wx.setStorageSync(PROGRESS_KEY, {
      sig: signature(route), // 存指纹，读回时校验进度属于哪条路线
      visited: visited || [],
      current: current || "",
      at: Date.now()
    });
  } catch (e) {}
}

// 清掉进度缓存（wx.removeStorageSync：按 key 删除本地缓存项）
function clearProgress() {
  try { wx.removeStorageSync(PROGRESS_KEY); } catch (e) {}
}

/**
 * continueContext(route, location) —— 判断本次规划算不算「续游」
 * 干什么：用户中途重新规划时，告诉上层哪些站已逛过、从哪继续，
 *   返回的结果可直接作为 planRoute 的 opts 字段（baseRoute/visited/currentSpot）。
 * 什么时候被调用：首页开始规划前。
 * 返回：null = 不是续游（没有路线/已全部逛完）；
 *       { baseRoute, visited, currentSpot } = 续游上下文。
 */
// 判断是否续游：优先读显式进度；没有进度时，若当前位置在路线某站点 3km 内，
// 则把该站及之前的站点视为已到达/已游览（对应“从 A 走到 B 后再规划”的场景）。
function continueContext(route, location) {
  if (!route || !Array.isArray(route.days) || !route.days.length) return null;
  const stops = [];
  route.days.forEach((d) => (d.stops || []).forEach((s) => stops.push(s)));
  if (!stops.length) return null;

  // 途径一：有显式进度记录（用户在地图页手动打过卡），直接采用
  const p = loadProgress(route);
  if (p) {
    const all = stops.map((s) => s.spot_id);
    // 整条路线都走完了，视为新行程
    if (p.visited.length && all.every((id) => p.visited.indexOf(id) >= 0)) return null;
    return { baseRoute: route, visited: p.visited.slice(), currentSpot: p.current || "" };
  }
  if (!location) return null; // 没进度也没定位，无法推断

  // 途径二：没存过进度，用「离当前位置最近的站」推断——3km 内认为已走到该站
  let best = null;
  stops.forEach((s, i) => {
    const c = coordOf(s.spot_id);
    if (!c) return;
    const d = distKm(location, { latitude: c[1], longitude: c[0] });
    if (!best || d < best.d) best = { d: d, i: i, id: s.spot_id };
  });
  if (!best || best.d > 3) return null; // 离最近的站都超过 3km，说明没在路上走

  // 该站及之前的所有站都算已游览（按顺序走的前提），顺手存进进度
  const visited = stops.slice(0, best.i + 1).map((s) => s.spot_id);
  saveProgress(route, visited, best.id);
  return { baseRoute: route, visited: visited, currentSpot: best.id };
}

/**
 * saveRoute(route, opts) —— 持久化路线（当前路线 + 历史清单）
 * 什么时候被调用：首页规划成功先调一次（activeOnly:true 只存当前路线，
 *   让地图页尽快有数据），补景结束后再调一次完整写入历史。
 * 参数：opts.activeOnly = true 时跳过历史写入。
 * 返回：存了返回 route；站点太少（<2）或写入失败返回 null。
 */
// 保存当前路线 + 写入历史（同路线去重，最多 10 条）
// activeOnly：先出图时只写 active_route，等补景完成后再补历史，避免历史里留两条
function saveRoute(route, opts) {
  if (!route || !Array.isArray(route.days) || !route.days.length) return null;
  try {
    wx.setStorageSync(ACTIVE_KEY, route);
    // 路线变了，旧的游览进度作废
    if (!loadProgress(route)) clearProgress();
    if (opts && opts.activeOnly) return route;
    if (stopCount(route) < 2) return null; // 少于 2 站不算一条「路线」，不进历史
    const sig = signature(route);
    let list = wx.getStorageSync(HISTORY_KEY) || [];
    if (!Array.isArray(list)) list = [];
    // 同指纹的旧记录先删掉，再把新记录插到队首（unshift），最后截留 10 条
    list = list.filter((x) => x && x.sig !== sig);
    list.unshift({ sig: sig, at: Date.now(), route: route });
    wx.setStorageSync(HISTORY_KEY, list.slice(0, 10));
  } catch (e) {}
  return route;
}

// 清空当前路线与进度（用户点「结束行程/重新开始」时调用）
function clearActive() {
  try { wx.removeStorageSync(ACTIVE_KEY); } catch (e) {}
  clearProgress();
}

// 从缓存读回当前路线（app.js 已在冷启动时读过一次，这里供页面随时补读）
function restoreActive() {
  try {
    const r = wx.getStorageSync(ACTIVE_KEY);
    if (r && Array.isArray(r.days) && r.days.length) return r;
  } catch (e) {}
  return null;
}

/**
 * 导出清单 —— 本文件对页面开放的接口
 * 规划：planRoute（总入口）、fallbackPlan（离线版可单独预览）、validate
 * 补景：enrichRoute
 * 数据查询：spots / allSpots / spotById / coordOf / storyCountOf / storyCount
 * 持久化：saveRoute / clearActive / restoreActive
 * 续游：continueContext / loadProgress / saveProgress / clearProgress
 */
module.exports = {
  planRoute, fallbackPlan, validate, spots,
  enrichRoute, allSpots, spotById, coordOf, storyCountOf,
  saveRoute, clearActive, restoreActive, storyCount,
  continueContext, loadProgress, saveProgress, clearProgress
};
