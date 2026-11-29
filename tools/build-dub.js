// 由数据生成单个景点的配音脚本 md。
// 用法：node tools/build-dub.js LY-003 tools/tmp/dub-003.json
// 映射格式：{ "ST-103": "[short pause] 正文……[sighs]" }
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const DATA = path.join(ROOT, "miniprogram", "data");

const [, , spotId, tagsFile] = process.argv;
if (!spotId || !tagsFile) {
  console.error("usage: node tools/build-dub.js <spotId> <tags.json>");
  process.exit(1);
}

const spots = require(path.join(DATA, "spots.js")).spots;
const wzt = require(path.join(DATA, "stories-wzt.js")).spots;
const gen = require(path.join(DATA, "stories-general.js")).spots;
const extra = require(path.join(DATA, "stories-extra.js")).spots;
const spot = spots.find((s) => s.id === spotId);
if (!spot) {
  console.error("未找到景点 " + spotId);
  process.exit(1);
}

const collect = (list) => (list.find((s) => s.id === spotId) || { stories: [] }).stories;
const stories = []
  .concat(collect(wzt).map((s) => Object.assign({ vol: "武则天卷" }, s)))
  .concat(collect(gen).map((s) => Object.assign({ vol: "通史卷" }, s)))
  .concat(collect(extra).map((s) => Object.assign({ vol: "掌故补卷" }, s)));

if (!stories.length) {
  console.error(spotId + " 没有故事");
  process.exit(1);
}

const tags = JSON.parse(fs.readFileSync(tagsFile, "utf8"));
const WL = ["whisper", "chuckles", "laughing", "sighs", "thoughtful", "short pause", "long pause"];
const norm = (s) => String(s || "").replace(/\[[a-z ]+\]/g, "").replace(/\s/g, "");
// 统一标签排版：标签与正文之间留一个空格，相邻标签也分隔
const fmt = (s) =>
  String(s || "")
    .trim()
    .replace(/\]\s*\[/g, "] [")
    .replace(/(\])(?=[^\s\[])/g, "$1 ");
const errors = [];

const sections = stories.map((s, i) => {
  const annotated = fmt(tags[s.id]);
  if (!annotated) {
    errors.push(s.id + " 缺少配音文本");
    return "";
  }
  const found = (annotated.match(/\[[a-z ]+\]/g) || []).map((x) => x.slice(1, -1));
  const bad = found.filter((x) => !WL.includes(x));
  if (bad.length) errors.push(s.id + " 非法标签：" + bad.join(","));
  if (found.length < 1 || found.length > 3) errors.push(s.id + " 标签数 " + found.length + "，应为 1-3");
  if (norm(annotated) !== norm(s.script)) errors.push(s.id + " 正文与 script 不一致");

  const gossip = s.reliability === "低" || s.source_type === "民间故事";
  return [
    "## " + (i + 1) + ". " + s.title,
    "",
    "- ID：" + s.id,
    "- 来源：" + s.source_type + " · " + s.reliability + (gossip ? "（坊间传闻）" : ""),
    "- 出处：" + (s.quote_source || "无"),
    "",
    annotated,
    "",
    "---"
  ].join("\n");
});

if (errors.length) {
  console.error("未写入，存在问题：");
  console.error(errors.join("\n"));
  process.exit(1);
}

const md = [
  "# " + spot.name + " · 朕述配音脚本",
  "",
  "- 景点：" + spot.name + "（" + spot.id + "）",
  "- 卷别：" + Array.from(new Set(stories.map((s) => s.vol))).join(" + "),
  "- 条目：" + stories.length + " 条",
  "- 用途：TTS 配音 / 人工配音",
  "",
  "## 标签约定",
  "",
  "| 标签 | 含义 |",
  "|---|---|",
  "| `[whisper]` | 压低声音，像说私房话 |",
  "| `[chuckles]` | 轻笑（短、克制） |",
  "| `[laughing]` | 笑出声 |",
  "| `[sighs]` | 叹气 |",
  "| `[thoughtful]` | 略作沉吟，语速放缓 |",
  "| `[short pause]` | 短停顿 |",
  "| `[long pause]` | 长停顿，留白 |",
  "",
  "---",
  "",
  sections.join("\n\n"),
  "",
  "## 校验",
  "",
  "- 共 " + stories.length + " 条，正文与数据 `script` 逐字一致。",
  "- 每条标签 1-3 个，均在白名单内。",
  ""
].join("\n");

const out = path.join(ROOT, "dub", spot.name + "-配音脚本.md");
fs.writeFileSync(out, md);
console.log("已生成 " + path.relative(ROOT, out) + "（" + stories.length + " 条）");
