// 沿路新景：智能体在路线两侧发现、检索后生成的新景点与掌故。
// 存本机 storage，首页「神都景点」、舆图、详情页与后续规划统一从这里合并读取。
const KEY = "dyn_spots_v1";
const MAX = 40;

function read() {
  try {
    const v = wx.getStorageSync(KEY);
    return v && Array.isArray(v.items) ? v : { items: [] };
  } catch (e) {
    return { items: [] };
  }
}

function write(v) {
  try { wx.setStorageSync(KEY, v); } catch (e) {}
}

function items() {
  return read().items.filter((x) => x && x.spot && x.spot.id);
}

function spots() {
  return items().map((x) => x.spot);
}

function byId(id) {
  const hit = items().find((x) => x.spot.id === id);
  return hit ? hit.spot : null;
}

function storiesOf(id) {
  const hit = items().find((x) => x.spot.id === id);
  return hit ? hit.stories || [] : [];
}

function hasName(name) {
  const n = String(name || "").trim();
  if (!n) return false;
  return items().some((x) => x.spot.name === n);
}

function countStories() {
  return items().reduce((n, x) => n + (x.stories || []).length, 0);
}

// 分类封面：新景没有专属配图，按类别落到已有分类图
function coverOf(s) {
  const t = String((s.category || "") + (s.type || "") + (s.name || ""));
  if (/山水|自然|峡谷|森林|黄河|湖|公园|园林/.test(t)) return "/assets/min4/cat-nature.jpg";
  if (/街区|古城|夜市|巷|街/.test(t)) return "/assets/min4/cat-street.jpg";
  return "/assets/min4/cat-museum.jpg";
}

function nextId(list) {
  let max = 0;
  list.forEach((x) => {
    const m = /^DY-(\d+)$/.exec((x.spot && x.spot.id) || "");
    if (m) max = Math.max(max, +m[1]);
  });
  return "DY-" + String(max + 1).padStart(3, "0");
}

// 保存一处新景；同名不重复存。返回落库后的 spot
function save(spot, stories) {
  if (!spot || !spot.name) return null;
  const list = stories || [];
  if (!list.length) return null;
  const v = read();
  const exist = v.items.find((x) => x.spot.name === spot.name);
  if (exist) return exist.spot;

  const s = Object.assign({}, spot);
  s.id = nextId(v.items);
  s.dynamic = true;
  if (!s.cover) s.cover = coverOf(s);
  s.must_see = !!s.must_see;

  const storiesFixed = list.map((st, i) =>
    Object.assign({}, st, {
      id: s.id + "-S" + (i + 1),
      source_url: st.source_url || "",
      quote: st.quote || "",
      quote_source: st.quote_source || "",
      tags: Array.isArray(st.tags) ? st.tags : []
    })
  );

  v.items.unshift({ spot: s, stories: storiesFixed, at: Date.now() });
  if (v.items.length > MAX) v.items = v.items.slice(0, MAX);
  write(v);
  return s;
}

module.exports = {
  items, spots, byId, storiesOf, hasName, countStories, save, coverOf
};
