// 智能体路线规划：云函数优先（密钥在云端），其次本地直连（仅开发），校验失败重试一次，最后离线兜底。
// 同时负责路线持久化：当前路线（跨页面/冷启动恢复）与历史路线清单。
const config = require("./config");
const coords = require("./coords");
const spotsData = require("../data/spots");
const wztData = require("../data/stories-wzt");
const genData = require("../data/stories-general");
const extraData = require("../data/stories-extra");
const foodData = require("../data/food");
const dyn = require("./dyn");
const explore = require("./explore");
const order = require("./order");
const pathUtil = require("./path");

const spots = spotsData.spots;
const foods = foodData.foods || [];
const SPOT_BY_ID = {};
spots.forEach((s) => (SPOT_BY_ID[s.id] = s));
const FOOD_BY_ID = {};
foods.forEach((f) => (FOOD_BY_ID[f.id] = f));

// 基础景点 + 沿路新景：规划、校验、取名都以合并后的为准
function allSpots() {
  return spots.concat(dyn.spots());
}

function spotById(id) {
  return SPOT_BY_ID[id] || dyn.byId(id);
}

function coordOf(id) {
  const d = dyn.byId(id);
  if (d && Array.isArray(d.coords)) return d.coords;
  return coords[id];
}

function storyCountOf(id) {
  return (storyCount[id] || 0) + dyn.storiesOf(id).length;
}

// 每个景点的掌故总数（三卷合并）
const storyCount = {};
[wztData, genData, extraData].forEach((d) =>
  (d.spots || []).forEach((g) => {
    storyCount[g.id] = (storyCount[g.id] || 0) + (g.stories || []).length;
  })
);

const ACTIVE_KEY = "active_route";
const HISTORY_KEY = "route_history";
const PROGRESS_KEY = "route_progress";

// 组装景点数据卡（喂给 LLM）
function spotCards() {
  return allSpots().map((s) => {
    const c = coordOf(s.id);
    return {
      id: s.id, name: s.name, district: s.district,
      lng: c ? c[0] : null, lat: c ? c[1] : null,
      ticket: s.visit.ticket, hours: s.visit.hours,
      duration: s.visit.suggested_duration,
      must_see: !!s.must_see,
      recommend: s.recommended_for || [],
      stories: storyCountOf(s.id),
      highlights: (s.highlights || []).map((h) => h.name).slice(0, 3).join("、")
    };
  });
}

// 美食卡：供智能体安排顺路用餐
function foodCards() {
  return foods.map((f) => ({
    id: f.id, name: f.name, type: f.type, district: f.district,
    near: f.near, avg_price: f.avg_price, hours: f.hours, dishes: f.dishes,
    must_eat: !!f.must_eat
  }));
}

function systemPrompt() {
  return "你是洛阳旅游小程序里的武则天行程规划引擎。基于用户位置与偏好，从给定景点与美食数据卡中挑选并排序，输出JSON（不要markdown代码块外的任何文字）：" +
    '{"days":[{"stops":[{"spot_id":"LY-xxx","arrive":"HH:MM","leave":"HH:MM","note":"一句话贴士","story_hint":"推荐故事标题"}],"meals":[{"food_id":"FD-xxx","time":"HH:MM","note":"一句话推荐"}],"legs":[{"from":"起点","to":"LY-xxx","mode":"步行|地铁|打车","min":数字}]}],"wzt_message":"武则天口吻的一句行程寄语"}' +
    "规则：1)以用户位置为起点做地理聚类，站点按一条顺路方向串联，减少折返；" +
    "2)严禁折返路与两头跑：不得出现 A→B→A、同一天先向东再折回西、同一片区被拆到当天两端；同一片区一次走完，路线整体呈单向推进；" +
    "3)首站优先靠近用户位置，末站便于收尾（靠近地铁、主路或餐饮街区）；" +
    "4)遵守开放时间，周一避开闭馆景点；5)每日3-4个主景点，半日则2-3个；6)只能使用数据卡内的spot_id与food_id；" +
    "7)主题偏好尽量匹配recommend；8)每天安排1-2餐，优先选near为该日景点的美食，用餐点应落在相邻两站之间、不额外绕路；" +
    "9)若给出base_route与refine，请在原路线基础上做增删调整，结构保持一致；10)多日行程输出多个days元素；" +
    "11)若continue_mode为true：用户正在执行base_route，visited_ids是已游览景点，current_spot是当前位置附近的站点；请优先按地理位置重排尚未游览的站点，严禁输出visited_ids中的景点；剩余不足时可补充附近新景点，但不得走回头路返回已游览景点。" +
    "12)若给出user_location：第一站必须从距该点最近的三处景点中选，直线距离超过8km的不得作为首站；之后一路向外推进，不得先远后近。" +
    "13)行程必须从用户当前位置出发：第一站是距 user_location 最近的景点，legs 第一条 from 写“当前位置”，to 为首站；严禁先到远处再折回经过当前位置。" +
    "景点数据卡：" + JSON.stringify(spotCards()) +
    "美食数据卡：" + JSON.stringify(foodCards());
}

function payloadOf(opts) {
  return {
    system: systemPrompt(),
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

function isTime(t) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(t || "");
}

function distKm(a, b) {
  const R = 6371;
  const rad = (v) => (v * Math.PI) / 180;
  const dLat = rad(b.latitude - a.latitude);
  const dLng = rad(b.longitude - a.longitude);
  const h =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

// 本地校验：id 存在、结构完整、时间不倒挂、站点不重复、美食合法；续游时不得包含已游览景点
function validate(route, opts) {
  if (!route || !Array.isArray(route.days) || !route.days.length) return false;
  if (route.days.length > 5) return false;
  const ids = {};
  allSpots().forEach((s) => (ids[s.id] = true));
  const foodIds = {};
  foods.forEach((f) => (foodIds[f.id] = true));
  const visited = {};
  ((opts && opts.visited) || []).forEach((id) => (visited[id] = true));

  for (const d of route.days) {
    const stops = d.stops;
    if (!Array.isArray(stops) || !stops.length || stops.length > 6) return false;
    const seenDay = {};
    let prevLeave = "";
    for (const st of stops) {
      if (!st || !ids[st.spot_id]) return false;
      if (seenDay[st.spot_id]) return false;
      if (visited[st.spot_id]) return false;
      seenDay[st.spot_id] = true;
      if (st.arrive && !isTime(st.arrive)) return false;
      if (st.leave && !isTime(st.leave)) return false;
      if (st.arrive && st.leave && st.leave < st.arrive) return false;
      if (st.arrive && prevLeave && st.arrive < prevLeave) return false;
      if (st.leave) prevLeave = st.leave;
      else if (st.arrive) prevLeave = st.arrive;
    }
    for (const m of d.meals || []) {
      if (!m || !m.food_id || !foodIds[m.food_id]) return false;
      if (m.time && !isTime(m.time)) return false;
    }
  }
  return true;
}

function attachNames(route) {
  (route.days || []).forEach((d) =>
    (d.stops || []).forEach((st) => {
      const s = spotById(st.spot_id);
      if (s) st.name = s.name;
    })
  );
  return route;
}

// 云函数通用调用：密钥与 prompt 都在云端；加超时保护，避免未部署时无限挂起
function callCloudFn(name, payload, cb) {
  if (!config.useCloud || !wx.cloud || !wx.cloud.callFunction) return cb(new Error("cloud unavailable"));
  let done = false;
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
      clearTimeout(timer);
      const r = res && res.result;
      if (!r) return finish(new Error("empty cloud result"));
      if (r.error) return finish(new Error(r.error));
      finish(null, r);
    },
    fail(e) {
      clearTimeout(timer);
      finish(new Error((e && e.errMsg) || "cloud call failed"));
    }
  });
}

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
  if (inStr) out += '"';
  while (stack.length) out += stack.pop() === "{" ? "}" : "]";
  return out;
}

function extractJSON(text) {
  const clean = String(text || "").replace(/```json|```/g, "").trim();
  const start = clean.indexOf("{");
  if (start < 0) throw new Error("bad json");
  const end = clean.lastIndexOf("}");
  if (end > start) {
    try {
      return JSON.parse(clean.slice(start, end + 1));
    } catch (e) {}
  }
  const fixed = balanceJSON(clean.slice(start)).replace(/,\s*([}\]])/g, "$1");
  try {
    return JSON.parse(fixed);
  } catch (e) {
    console.warn("[json] parse failed", clean.slice(0, 160), clean.slice(-160));
    throw new Error("bad json");
  }
}

// 直连：用户自填配置优先（密钥只存本机），其次开发者配置；生产建议走云函数
function callHttp(payload, cb) {
  const user = config.userConfig();
  const baseUrl = (user && user.baseUrl) || config.baseUrl;
  const apiKey = (user && user.apiKey) || config.apiKey;
  const model = (user && user.model) || config.model;
  if (!baseUrl || !apiKey || !model) return cb(new Error("llm not configured"));
  wx.request({
    url: baseUrl.replace(/\/$/, "") + "/chat/completions",
    method: "POST",
    timeout: payload.timeout || config.timeout,
    header: { "content-type": "application/json", Authorization: "Bearer " + apiKey },
    data: (() => {
      const body = {
        model: model,
        temperature: payload.temperature || 0.7,
        messages: [
          { role: "system", content: payload.system },
          { role: "user", content: payload.user }
        ]
      };
      if (payload.maxTokens) body.max_tokens = payload.maxTokens;
      return body;
    })(),
    success(res) {
      try {
        const text = (res.data && res.data.choices && res.data.choices[0] &&
          res.data.choices[0].message && res.data.choices[0].message.content) || "";
        cb(null, extractJSON(text));
      } catch (e) {
        cb(new Error("bad json"));
      }
    },
    fail(e) { cb(new Error((e && e.errMsg) || "http fail")); }
  });
}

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

// ---- 离线兜底：按天数与主题生成，不再恒定四站 ----
const BASE_ORDER = [
  "LY-006", "LY-011", "LY-010", "LY-004", "LY-012", "LY-013", "LY-015", "LY-016",
  "LY-003", "LY-001", "LY-002", "LY-007", "LY-005", "LY-008", "LY-009", "LY-014",
  "LY-018", "LY-020", "LY-017", "LY-019", "LY-021", "LY-022", "LY-023"
];
const THEME_PREF = {
  "武周人文": ["LY-006", "LY-002", "LY-012", "LY-017"],
  "文明探源": ["LY-005", "LY-008", "LY-006", "LY-004"],
  "夜游": ["LY-012", "LY-013", "LY-014"],
  "亲子": ["LY-004", "LY-005", "LY-009", "LY-010"],
  "美食打卡": ["LY-012", "LY-013", "LY-015"]
};

function daySpec(days) {
  if (days === "半日") return { n: 1, per: 2 };
  const m = /(\d+)/.exec(String(days || ""));
  const n = Math.min(3, Math.max(1, m ? +m[1] : 1));
  return { n: n, per: n === 1 ? 4 : 3 };
}

function themedOrder(themes) {
  const pref = [];
  (themes || []).forEach((t) => (THEME_PREF[t] || []).forEach((id) => {
    if (pref.indexOf(id) < 0) pref.push(id);
  }));
  if (!pref.length) return BASE_ORDER.slice();
  return pref.concat(BASE_ORDER.filter((id) => pref.indexOf(id) < 0));
}

// 续游时优先原路线中未游览的站点，再补其他未游览景点
function orderFor(opts) {
  if (!opts || !opts.continueMode) return themedOrder(opts && opts.themes);
  const visited = {};
  (opts.visited || []).forEach((id) => (visited[id] = true));
  const ids = [];
  const push = (id) => {
    if (id && !visited[id] && ids.indexOf(id) < 0) ids.push(id);
  };
  ((opts.baseRoute && opts.baseRoute.days) || []).forEach((d) =>
    (d.stops || []).forEach((s) => push(s.spot_id))
  );
  themedOrder(opts.themes).forEach(push);
  return ids.length ? ids : themedOrder(opts.themes);
}

function toMin(t) { const p = String(t).split(":"); return +p[0] * 60 + (+p[1] || 0); }
function toTime(m) {
  const v = Math.min(m, 23 * 60 + 30);
  return String(Math.floor(v / 60)).padStart(2, "0") + ":" + String(v % 60).padStart(2, "0");
}
function nearFood(stopIds, used) {
  const hit = foods.find((f) => stopIds.indexOf(f.near) >= 0 && !used[f.id]);
  return hit || foods.find((f) => !used[f.id]) || foods[0];
}

function fallbackPlan(opts) {
  const spec = daySpec(opts && opts.days);
  const order = orderFor(opts);
  const days = [];
  for (let d = 0; d < spec.n; d++) {
    const ids = order.slice(d * spec.per, d * spec.per + spec.per);
    if (!ids.length) break;
    let cursor = toMin("08:30");
    const stops = [];
    ids.forEach((id) => {
      const s = SPOT_BY_ID[id];
      stops.push({
        spot_id: id, name: s.name,
        arrive: toTime(cursor), leave: toTime(cursor + 120),
        note: "离线简版安排", story_hint: ""
      });
      cursor += 130;
    });
    const meals = [];
    if (spec.per >= 3) {
      const f = nearFood(ids, {});
      if (f) meals.push({ food_id: f.id, time: "12:30", note: f.tips || "" });
    }
    days.push({ stops: stops, meals: meals, legs: [] });
  }
  return {
    days,
    wzt_message: opts && opts.continueMode
      ? "朕接着你走过的路，把没逛的排了排，回头再细拟。"
      : "模型未配置或配置有误，朕先按 " + (spec.n > 1 ? spec.n + " 日" : "一日") + "给你排了简版，回头再细拟。",
    offline: true
  };
}

// 区分错误类型：llm 连不上 / format 模型有返回但输出不可用 / config 没配置
function errKind(e) {
  if (!e) return "";
  const m = String(e.message || e);
  if (m.indexOf("bad json") >= 0 || m.indexOf("无法解析") >= 0 || m.indexOf("empty completion") >= 0) return "format";
  if (m.indexOf("not configured") >= 0 || m.indexOf("cloud unavailable") >= 0 || m.indexOf("empty cloud result") >= 0) return "config";
  return "llm";
}

function planRoute(opts, cb) {
  const payload = payloadOf(opts);
  let settled = false;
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
    if (route && opts && opts.locationFallback) {
      route.locationFallback = true;
      route.locationLabel = opts.locationLabel || "洛阳站";
    }
    // 逐日重排：极角 + 凸包首站 + 2-opt/Or-opt；首日锚定当前位置，次日接前一天末站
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
    clearTimeout(guard);
    done(route, offline, reason, detail);
  };

  attempt(payload, (err, route) => {
    if (!err && validate(route, opts)) return finish(route, false, "", "");

    // 校验失败或调用失败：带修正提示再试一次
    const retry = Object.assign({}, payload, {
      user: payload.user + "\n注意：上一次输出未通过校验（未知spot_id/food_id、时间倒挂、站点重复、折返走回头路、包含已游览景点或格式不符），请只输出符合约定结构的 JSON，不要任何解释。"
    });
    attempt(retry, (err2, route2) => {
      if (!err2 && validate(route2, opts)) return finish(route2, false, "", "");
      // 两次都失败：按错误类型归类，避免把"输出不合规"误报成"连接失败"
      const k1 = errKind(err);
      const k2 = errKind(err2);
      let reason = "format";
      if (k1 === "llm" || k2 === "llm") reason = "llm";
      else if (k1 === "config" || k2 === "config") reason = "config";
      const detail = (err && err.message) || (err2 && err2.message) || "";
      console.warn("[plan] 兜底", reason, detail);
      finish(fallbackPlan(opts), true, reason, detail);
    });
  });
}

// ---- 沿路新景：顺路线取两侧 POI → LLM 筛选 → 检索素材 → LLM 成稿 → 插进路线 ----
const STORY_MIN = 4;
const STORY_MAX = 4;
const ENRICH_BUDGET = 120000;

function filterPayload(cands, opts) {
  return {
    system:
      "你是洛阳文旅内容策划。判断沿途这些地名里哪些值得写进展览讲解：只保留地标级——石窟、寺庙、古塔、城门、关隘、遗址、博物馆、名人故居、古道、历史街区；道路、店铺、广场、小区、写字楼、普通公园一律不要。有历史典故、名人轶事、建筑或考古价值者优先。只输出 JSON，不要解释：" +
      '{"picks":[{"name":"候选名称原文","reason":"一句话理由"}]}' +
      "规则：不要预设数量上限，符合地标标准就保留，按历史/建筑价值排序；都不合适就输出 {\"picks\":[]}。",
    user: JSON.stringify({ theme: (opts && opts.themes) || [], candidates: cands })
  };
}

const STORY_SCHEMA =
  '{"title":"","source_type":"","reliability":"","date":"","theme":"","summary":"","detail":"","quote":"","quote_source":"","source_url":"","tags":[],"script":""}';

function writeRules() {
  return "写作要求：" +
    "1) summary 50—100字，history 80—160字；highlights 3—4条；tips 3条；visit 各字段若无资料，用“以现场公告为准”“步行可达”等保守表述；" +
    "2) 掌故 title 12—20字，summary 1—2句，detail 90—150字；date、theme 尽量具体，无考则写“年代待考”；" +
    "3) quote 仅在检索资料出现原文时填写，quote_source 注明出处；没有原文就留空字符串，禁止自造引文；" +
    "4) reliability 只能取 高/中高/中/低/待考；source_type 只能取 正史/野史笔记/民间故事/碑刻考古/地方志/文学辞赋/网络资料；" +
    "5) script 是武则天第一人称口播台词，60—120字，口语化、带一点自得或八卦口吻，可自称“朕”；不得虚构资料未载的具体情节，野史条以“坊间说”开头；" +
    "6) nearby 只能从给定的“可填附近景点”里选；sources 用检索结果的标题与链接，最多3条。";
}

function searchNote(results) {
  return results && results.length ? "" : "检索未返回结果：只写确凿通识，不确定的一律标“待考”，不要编造引文。";
}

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

function asArray(v) {
  return Array.isArray(v) ? v : [];
}

function textOf(v, max) {
  return String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, max);
}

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

const RELIABILITY = ["高", "中高", "中", "低", "待考"];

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

function dedupeStories(list) {
  const seen = {};
  return (list || []).filter((s) => {
    if (!s || !s.title || seen[s.title]) return false;
    seen[s.title] = true;
    return true;
  });
}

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
    const writeMore = (spot, first, left, note) => {
      const payload = morePayload(cand, results, spot, first.map((s) => s.title));
      if (note) payload.user += "\n注意：" + note;
      attempt(payload, (err, obj) => {
        const more = !err && obj ? normalizeStories(obj.stories) : [];
        const merged = dedupeStories(first.concat(more)).slice(0, STORY_MAX);
        if (merged.length >= STORY_MIN) return finishSpot(spot, merged);
        if (left > 0) return writeMore(spot, first, left - 1, "严格只输出JSON；detail 60—100字、script 50—90字，闭合所有括号。");
        console.warn("[enrich] stories insufficient", cand.name, first.length + more.length);
        cb(null, []);
      });
    };
    const writeProfile = (left, note) => {
      const payload = profilePayload(cand, results, nearby);
      if (note) payload.user += "\n注意：" + note;
      attempt(payload, (err, obj) => {
        if (!err && obj) {
          const spot = normalizeSpot(obj.spot, cand);
          const first = normalizeStories(obj.stories);
          if (spot && first.length >= STORY_MIN) return finishSpot(spot, first.slice(0, STORY_MAX));
          if (spot && first.length >= 1) return writeMore(spot, first, 1, "");
        }
        if (left > 0) {
          return writeProfile(left - 1, "严格只输出JSON；只写字段，不要解释；detail 60—100字、script 50—90字，闭合所有括号。");
        }
        console.warn("[enrich] profile fail", cand.name, err && err.message);
        cb(null, []);
      });
    };
    writeProfile(2, "");
  });
}

// 插到离它最近的一站之后，并顺延后续站点时间，保证时间不倒挂
function insertStop(route, spot, stories) {
  const c = spot.coords;
  if (!c || !c.length) return null;
  let best = null;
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
  const start = prev && prev.leave ? toMin(prev.leave) + 15
    : prev && prev.arrive ? toMin(prev.arrive) + 120
      : toMin("09:00");
  const leave = start + 45;
  const stop = {
    spot_id: spot.id,
    name: spot.name,
    arrive: toTime(start),
    leave: toTime(leave),
    note: "沿路新景 · 半路加游",
    story_hint: (stories[0] || {}).title || "",
    dynamic: true
  };
  day.stops.splice(best.si + 1, 0, stop);

  let cursor = leave + 10;
  for (let i = best.si + 2; i < day.stops.length; i++) {
    const st = day.stops[i];
    let a = st.arrive ? toMin(st.arrive) : cursor;
    let l = st.leave ? toMin(st.leave) : a + 120;
    if (a < cursor) {
      const delta = cursor - a;
      a += delta;
      l += delta;
      st.arrive = toTime(a);
      st.leave = toTime(l);
    }
    cursor = l + 10;
  }
  day.legs = [];
  return stop;
}

// 把每天的景点按顺序串成路网 legs，供路径规划与沿路扫描
function routeLegs(route) {
  const legs = [];
  (route.days || []).forEach((day, di) => {
    const nodes = (day.stops || [])
      .map((st) => {
        const c = coordOf(st.spot_id);
        return c ? { longitude: c[0], latitude: c[1] } : null;
      })
      .filter(Boolean);
    for (let i = 0; i < nodes.length - 1; i++) {
      const a = nodes[i];
      const b = nodes[i + 1];
      legs.push({
        o: a,
        d: b,
        mode: distKm(a, b) <= 1.8 ? "walking" : "driving",
        day: di
      });
    }
  });
  return legs;
}

// 规划完成后调用：就地改写 route，并把新景落库
function enrichRoute(route, opts, cb) {
  const added = [];
  const ok = [];
  let flushed = false;
  let finished = false;
  let timer = null;

  const flush = () => {
    if (flushed) return;
    flushed = true;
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

  if (!route || !Array.isArray(route.days) || !route.days.length) return finish("empty");
  if (route.offline) return finish("offline");
  if (!config.hasLLM()) return finish("config");

  timer = setTimeout(() => {
    flush();
    finish("timeout");
  }, ENRICH_BUDGET);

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

      const nearby = allSpots().map((s) => s.name).slice(0, 60);
      // 不限制选出数量，但成稿并发控制在 3，避免一次打爆模型 QPS
      const CONCURRENCY = 3;
      let left = pickedList.length;
      let next = 0;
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
      for (let i = 0; i < Math.min(CONCURRENCY, pickedList.length); i++) startOne();
    });
  });
  });
}

// ---- 路线持久化 ----
function stopCount(route) {
  return (route.days || []).reduce((a, d) => a + ((d.stops || []).length), 0);
}

function signature(route) {
  return (route.days || []).map((d) => (d.stops || []).map((s) => s.spot_id).join(",")).join("|");
}

// ---- 游览进度（续游模式） ----
function loadProgress(route) {
  if (!route) return null;
  try {
    const p = wx.getStorageSync(PROGRESS_KEY);
    if (p && p.sig === signature(route) && Array.isArray(p.visited)) return p;
  } catch (e) {}
  return null;
}

function saveProgress(route, visited, current) {
  if (!route) return;
  try {
    wx.setStorageSync(PROGRESS_KEY, {
      sig: signature(route),
      visited: visited || [],
      current: current || "",
      at: Date.now()
    });
  } catch (e) {}
}

function clearProgress() {
  try { wx.removeStorageSync(PROGRESS_KEY); } catch (e) {}
}

// 判断是否续游：优先读显式进度；没有进度时，若当前位置在路线某站点 3km 内，
// 则把该站及之前的站点视为已到达/已游览（对应“从 A 走到 B 后再规划”的场景）。
function continueContext(route, location) {
  if (!route || !Array.isArray(route.days) || !route.days.length) return null;
  const stops = [];
  route.days.forEach((d) => (d.stops || []).forEach((s) => stops.push(s)));
  if (!stops.length) return null;

  const p = loadProgress(route);
  if (p) {
    const all = stops.map((s) => s.spot_id);
    // 整条路线都走完了，视为新行程
    if (p.visited.length && all.every((id) => p.visited.indexOf(id) >= 0)) return null;
    return { baseRoute: route, visited: p.visited.slice(), currentSpot: p.current || "" };
  }
  if (!location) return null;

  let best = null;
  stops.forEach((s, i) => {
    const c = coordOf(s.spot_id);
    if (!c) return;
    const d = distKm(location, { latitude: c[1], longitude: c[0] });
    if (!best || d < best.d) best = { d: d, i: i, id: s.spot_id };
  });
  if (!best || best.d > 3) return null;

  const visited = stops.slice(0, best.i + 1).map((s) => s.spot_id);
  saveProgress(route, visited, best.id);
  return { baseRoute: route, visited: visited, currentSpot: best.id };
}

// 保存当前路线 + 写入历史（同路线去重，最多 10 条）
// activeOnly：先出图时只写 active_route，等补景完成后再补历史，避免历史里留两条
function saveRoute(route, opts) {
  if (!route || !Array.isArray(route.days) || !route.days.length) return null;
  try {
    wx.setStorageSync(ACTIVE_KEY, route);
    // 路线变了，旧的游览进度作废
    if (!loadProgress(route)) clearProgress();
    if (opts && opts.activeOnly) return route;
    if (stopCount(route) < 2) return null;
    const sig = signature(route);
    let list = wx.getStorageSync(HISTORY_KEY) || [];
    if (!Array.isArray(list)) list = [];
    list = list.filter((x) => x && x.sig !== sig);
    list.unshift({ sig: sig, at: Date.now(), route: route });
    wx.setStorageSync(HISTORY_KEY, list.slice(0, 10));
  } catch (e) {}
  return route;
}

function clearActive() {
  try { wx.removeStorageSync(ACTIVE_KEY); } catch (e) {}
  clearProgress();
}

function restoreActive() {
  try {
    const r = wx.getStorageSync(ACTIVE_KEY);
    if (r && Array.isArray(r.days) && r.days.length) return r;
  } catch (e) {}
  return null;
}

module.exports = {
  planRoute, fallbackPlan, validate, spots,
  enrichRoute, allSpots, spotById, coordOf, storyCountOf,
  saveRoute, clearActive, restoreActive, storyCount,
  continueContext, loadProgress, saveProgress, clearProgress
};
