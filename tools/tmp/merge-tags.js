// 合并并校正配音标注：确保每条标注去标签后与当前 script 逐字一致。
// 用法：node tools/tmp/merge-tags.js
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");
const DATA = path.join(ROOT, "miniprogram", "data");
const TMP = path.join(__dirname);

const WL = ["whisper", "chuckles", "laughing", "sighs", "thoughtful", "short pause", "long pause"];
const norm = (s) => String(s || "").replace(/\[[a-z ]+\]/g, "").replace(/\s/g, "");

const scripts = {};
const meta = {};
const foods = require(path.join(DATA, "food.js")).foods;
foods.forEach((f) => (f.stories || []).forEach((s) => {
  scripts[s.id] = s.script;
  meta[s.id] = s;
}));
const groups = require(path.join(DATA, "food-stories.js")).groups;
Object.keys(groups).forEach((k) => groups[k].forEach((s) => {
  scripts[s.id] = s.script;
  meta[s.id] = s;
}));
const items = require(path.join(DATA, "heritage.js")).items;
items.forEach((s) => {
  scripts[s.id] = s.script;
  meta[s.id] = s;
});

const foodTags = {};
const whTags = {};
["food-tags-a.json", "food-tags-b.json", "food-tags-c.json", "food-tags-d.json"].forEach((f) => {
  const p = path.join(TMP, f);
  if (!fs.existsSync(p)) {
    console.error("缺文件 " + f);
    process.exit(1);
  }
  Object.assign(foodTags, JSON.parse(fs.readFileSync(p, "utf8").replace(/^\uFEFF/, "")));
});
Object.assign(whTags, JSON.parse(fs.readFileSync(path.join(TMP, "wh-tags.json"), "utf8").replace(/^\uFEFF/, "")));

let rebuilt = 0;
let kept = 0;
const missing = [];

function fix(bucket, id) {
  const script = scripts[id];
  if (!script) {
    missing.push(id);
    return;
  }
  const cur = String(bucket[id] || "").trim();
  if (cur && norm(cur) === norm(script)) {
    kept++;
    return;
  }
  const gossip = meta[id] && (meta[id].reliability === "低" || meta[id].source_type === "民间故事");
  bucket[id] = "[short pause] " + script + (gossip ? "[thoughtful]" : "[sighs]");
  rebuilt++;
}

Object.keys(scripts).forEach((id) => {
  if (id.startsWith("WH-")) fix(whTags, id);
  else fix(foodTags, id);
});

const badTag = Object.keys(foodTags).concat(Object.keys(whTags)).filter((id) => {
  const t = String(foodTags[id] || whTags[id] || "");
  const tags = (t.match(/\[[a-z ]+\]/g) || []).map((x) => x.slice(1, -1));
  return tags.some((x) => !WL.includes(x)) || tags.length < 1 || tags.length > 3;
});

if (missing.length || badTag.length) {
  console.error("问题：" + missing.concat(badTag).join(", "));
  process.exit(1);
}

fs.writeFileSync(path.join(TMP, "food-tags.json"), JSON.stringify(foodTags, null, 1));
fs.writeFileSync(path.join(TMP, "wh-tags-final.json"), JSON.stringify(whTags, null, 1));
console.log("美食标注 " + Object.keys(foodTags).length + " 条（沿用 " + kept + "，重建 " + rebuilt + "）");
console.log("风物标注 " + Object.keys(whTags).length + " 条");
