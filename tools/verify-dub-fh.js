// 反向校验两份配音稿 md：条目数、ID、正文与数据 script 逐字一致、标签合规。
// 用法：node tools/verify-dub-fh.js
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const DATA = path.join(ROOT, "miniprogram", "data");
const WL = ["whisper", "chuckles", "laughing", "sighs", "thoughtful", "short pause", "long pause"];
const norm = (s) => String(s || "").replace(/\[[a-z ]+\]/g, "").replace(/\s/g, "");

const scripts = {};
const foods = require(path.join(DATA, "food.js")).foods;
foods.forEach((f) => (f.stories || []).forEach((s) => (scripts[s.id] = s.script)));
const groups = require(path.join(DATA, "food-stories.js")).groups;
Object.keys(groups).forEach((k) => groups[k].forEach((s) => (scripts[s.id] = s.script)));
const items = require(path.join(DATA, "heritage.js")).items;
items.forEach((s) => (scripts[s.id] = s.script));

function checkFile(file, expectCount) {
  const md = fs.readFileSync(file, "utf8");
  const blocks = md.split("\n#### ").slice(1);
  const problems = [];
  const seen = new Set();
  blocks.forEach((b) => {
    const id = (b.match(/- ID：([A-Z]{2}-\d{3})/) || [])[1];
    if (!id) {
      problems.push("块缺 ID：" + b.split("\n")[0]);
      return;
    }
    if (seen.has(id)) problems.push(id + " 重复");
    seen.add(id);
    const body = b.split("\n\n").slice(2).join("\n\n").split(/\n#|\n---/)[0];
    const tags = (b.match(/\[[a-z ]+\]/g) || []).map((x) => x.slice(1, -1));
    const bad = tags.filter((x) => !WL.includes(x));
    if (bad.length) problems.push(id + " 非法标签 " + bad.join(","));
    if (tags.length < 1 || tags.length > 3) problems.push(id + " 标签数 " + tags.length);
    if (norm(body) !== norm(scripts[id])) problems.push(id + " 正文不一致");
  });
  if (blocks.length !== expectCount) problems.push("条目数 " + blocks.length + " ≠ " + expectCount);
  const name = path.basename(file);
  if (problems.length) {
    console.log("FAIL " + name + "：" + problems.join("；"));
    return false;
  }
  console.log("OK " + name + " " + blocks.length + " 条");
  return true;
}

const a = checkFile(path.join(ROOT, "dub", "洛阳美食-配音脚本.md"), Object.keys(scripts).filter((k) => !k.startsWith("WH-")).length);
const b = checkFile(path.join(ROOT, "dub", "洛阳风物-配音脚本.md"), items.length);
process.exit(a && b ? 0 : 1);
