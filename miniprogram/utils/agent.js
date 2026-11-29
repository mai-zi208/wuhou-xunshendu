// 智能体路线规划：云函数优先（密钥在云端），其次本地直连（仅开发），校验失败重试一次，最后离线兜底。
// 同时负责路线持久化：当前路线（跨页面/冷启动恢复）与历史路线清单。
const config = require("./config");
const coords = require("./coords");
const spotsData = require("../data/spots");
const wztData = require("../data/stories-wzt");
const genData = require("../data/stories-general");
const extraData = require("../data/stories-extra");
const foodData = require("../data/food");

const spots = spotsData.spots;
const foods = foodData.foods || [];
const SPOT_BY_ID = {};
spots.forEach((s) => (SPOT_BY_ID[s.id] = s));
const FOOD_BY_ID = {};
foods.forEach((f) => (FOOD_BY_ID[f.id] = f));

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
  return spots.map((s) => {
    const c = coords[s.id];
    return {
      id: s.id, name: s.name, district: s.district,
      lng: c ? c[0] : null, lat: c ? c[1] : null,
      ticket: s.visit.ticket, hours: s.visit.hours,
      duration: s.visit.suggested_duration,
      must_see: !!s.must_see,
      recommend: s.recommended_for || [],
      stories: storyCount[s.id] || 0,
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
    })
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
  spots.forEach((s) => (ids[s.id] = true));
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
      const s = SPOT_BY_ID[st.spot_id];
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
  const timer = setTimeout(() => finish(new Error("cloud timeout")), config.timeout);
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
  callCloudFn("plan", payload, (err, r) => {
    if (err) return cb(err);
    cb(null, r.route);
  });
}

// 从模型输出里截出第一个完整 JSON（容忍前后夹带的说明文字）
function extractJSON(text) {
  const clean = String(text || "").replace(/```json|```/g, "").trim();
  const start = clean.indexOf("{");
  const end = clean.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("bad json");
  return JSON.parse(clean.slice(start, end + 1));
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
    timeout: config.timeout,
    header: { "content-type": "application/json", Authorization: "Bearer " + apiKey },
    data: {
      model: model,
      temperature: 0.7,
      messages: [
        { role: "system", content: payload.system },
        { role: "user", content: payload.user }
      ]
    },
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
    attachNames(route);
    cb(null, route, offline, reason || "", detail || "");
  };
  // 整体时限：任何通道挂起都兜底出路线，不让用户干等
  const guard = setTimeout(() => done(fallbackPlan(opts), true, "timeout", "模型调用超时"), 45000);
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
    const c = coords[s.spot_id];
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
function saveRoute(route) {
  if (!route || !Array.isArray(route.days) || !route.days.length) return null;
  try {
    wx.setStorageSync(ACTIVE_KEY, route);
    // 路线变了，旧的游览进度作废
    if (!loadProgress(route)) clearProgress();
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
  saveRoute, clearActive, restoreActive, storyCount,
  continueContext, loadProgress, saveProgress, clearProgress
};
