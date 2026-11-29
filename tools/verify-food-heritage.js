// 校验美食 / 风物 script：120-200 字、无音频标签、含第一人称。
// 用法：node tools/verify-food-heritage.js
const path = require("path");
const DATA = path.join(__dirname, "..", "miniprogram", "data");

const foods = require(path.join(DATA, "food.js")).foods;
const groups = require(path.join(DATA, "food-stories.js")).groups;
const items = require(path.join(DATA, "heritage.js")).items;

let total = 0;
let bad = 0;
const rows = [];

function check(label, list) {
  let n = 0;
  let min = 999;
  let max = 0;
  list.forEach((s) => {
    n++;
    total++;
    const text = String(s.script || "");
    const len = [...text].length;
    min = Math.min(min, len);
    max = Math.max(max, len);
    const problems = [];
    if (len < 120 || len > 200) problems.push("字数 " + len);
    if (/\[[a-z ]+\]/.test(text)) problems.push("含音频标签");
    if (!/朕/.test(text)) problems.push("缺第一人称");
    if (problems.length) {
      bad++;
      rows.push(label + " " + s.id + " " + problems.join("、"));
    }
  });
  console.log(label + "：" + n + " 条，字数 " + min + "—" + max);
}

foods.forEach((f) => check("本店 " + f.name, f.stories || []));
Object.keys(groups).forEach((k) => check("同类 " + k, groups[k]));
check("风物", items);

console.log("合计 " + total + " 条，不合格 " + bad + " 条");
if (rows.length) console.log(rows.join("\n"));
process.exit(bad ? 1 : 0);
