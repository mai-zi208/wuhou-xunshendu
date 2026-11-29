// 生成风物配音稿：dub/洛阳风物-配音脚本.md（按分类分节）
// 用法：node tools/build-dub-heritage.js tools/tmp/wh-tags.json
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const DATA = path.join(ROOT, "miniprogram", "data");

const [, , tagsFile] = process.argv;
if (!tagsFile) {
  console.error("usage: node tools/build-dub-heritage.js <tags.json>");
  process.exit(1);
}

const heritage = require(path.join(DATA, "heritage.js"));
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

const cats = heritage.meta.categories || [];
const sections = [];
cats.forEach((cat) => {
  const list = heritage.items.filter((it) => it.category === cat);
  sections.push("## " + cat + "（" + list.length + " 条）");
  sections.push("");
  list.forEach((it) => {
    const annotated = fmt(tags[it.id]);
    if (!annotated) {
      errors.push(it.id + " 缺少配音文本");
      return;
    }
    const found = (annotated.match(/\[[a-z ]+\]/g) || []).map((x) => x.slice(1, -1));
    const bad = found.filter((x) => !WL.includes(x));
    if (bad.length) errors.push(it.id + " 非法标签：" + bad.join(","));
    if (found.length < 1 || found.length > 3) errors.push(it.id + " 标签数 " + found.length + "，应为 1-3");
    if (norm(annotated) !== norm(it.script)) errors.push(it.id + " 正文与 script 不一致");
    seq++;
    sections.push(
      [
        "#### " + seq + ". " + it.title,
        "",
        "- ID：" + it.id,
        "- 副题：" + it.subtitle,
        "- 年代：" + it.era,
        "- 级别：" + it.level,
        "- 出处：" + (it.quote_source || "无"),
        "",
        annotated,
        ""
      ].join("\n")
    );
  });
});

if (errors.length) {
  console.error("未写入，存在问题：");
  console.error(errors.join("\n"));
  process.exit(1);
}

const md = [
  "# 洛阳风物 · 朕述配音脚本",
  "",
  "- 范围：" + cats.join(" / "),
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

const out = path.join(ROOT, "dub", "洛阳风物-配音脚本.md");
fs.writeFileSync(out, md);
console.log("已生成 dub/洛阳风物-配音脚本.md（" + seq + " 条）");
