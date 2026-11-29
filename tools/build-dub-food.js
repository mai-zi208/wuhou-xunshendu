// 生成美食配音稿：dub/洛阳美食-配音脚本.md
// 结构：各店本店食话（按店分节）+ 同类卷（按类别分节）
// 用法：node tools/build-dub-food.js tools/tmp/food-tags.json
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const DATA = path.join(ROOT, "miniprogram", "data");

const [, , tagsFile] = process.argv;
if (!tagsFile) {
  console.error("usage: node tools/build-dub-food.js <tags.json>");
  process.exit(1);
}

const foods = require(path.join(DATA, "food.js")).foods;
const groups = require(path.join(DATA, "food-stories.js")).groups;
const tags = JSON.parse(fs.readFileSync(tagsFile, "utf8").replace(/^\uFEFF/, ""));

const WL = ["whisper", "chuckles", "laughing", "sighs", "thoughtful", "short pause", "long pause"];
const norm = (s) => String(s || "").replace(/\[[a-z ]+\]/g, "").replace(/\s/g, "");
const fmt = (s) =>
  String(s || "")
    .trim()
    .replace(/\]\s*\[/g, "] [")
    .replace(/(\])(?=[^\s\[])/g, "$1 ");
const errors = [];
let seq = 0;

function block(story, extra) {
  const annotated = fmt(tags[story.id]);
  if (!annotated) {
    errors.push(story.id + " 缺少配音文本");
    return "";
  }
  const found = (annotated.match(/\[[a-z ]+\]/g) || []).map((x) => x.slice(1, -1));
  const bad = found.filter((x) => !WL.includes(x));
  if (bad.length) errors.push(story.id + " 非法标签：" + bad.join(","));
  if (found.length < 1 || found.length > 3) errors.push(story.id + " 标签数 " + found.length + "，应为 1-3");
  if (norm(annotated) !== norm(story.script)) errors.push(story.id + " 正文与 script 不一致");
  seq++;
  const gossip = story.reliability === "低" || story.source_type === "民间故事";
  return [
    "#### " + seq + ". " + story.title,
    "",
    "- ID：" + story.id + (extra ? "　" + extra : ""),
    "- 来源：" + story.source_type + " · " + story.reliability + (gossip ? "（坊间传闻）" : ""),
    "- 出处：" + (story.quote_source || "无"),
    "",
    annotated,
    ""
  ].join("\n");
}

const sections = [];

// 一、本店食话
sections.push("## 第一部分 · 本店食话（" + foods.length + " 家）");
foods.forEach((f) => {
  sections.push("### " + f.name + "（" + f.id + "）");
  sections.push("");
  (f.stories || []).forEach((s) => {
    sections.push(block(s, "本店 · " + f.name));
  });
});

// 二、同类卷
const gnames = Object.keys(groups);
const gtotal = gnames.reduce((a, k) => a + groups[k].length, 0);
sections.push("## 第二部分 · 同类卷（" + gnames.length + " 类 / " + gtotal + " 段）");
gnames.forEach((k) => {
  sections.push("### " + k + "（" + groups[k].length + " 段）");
  sections.push("");
  groups[k].forEach((s) => {
    sections.push(block(s, "同类 · " + k));
  });
});

if (errors.length) {
  console.error("未写入，存在问题：");
  console.error(errors.join("\n"));
  process.exit(1);
}

const md = [
  "# 洛阳美食 · 朕述配音脚本",
  "",
  "- 范围：20 家店铺本店食话 + 5 类同类卷",
  "- 条目：" + seq + " 条",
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
  sections.join("\n"),
  "## 校验",
  "",
  "- 共 " + seq + " 条，正文与数据 `script` 逐字一致。",
  "- 每条标签 1-3 个，均在白名单内。",
  ""
].join("\n");

const out = path.join(ROOT, "dub", "洛阳美食-配音脚本.md");
fs.writeFileSync(out, md);
console.log("已生成 dub/洛阳美食-配音脚本.md（" + seq + " 条）");
