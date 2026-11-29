// 全量校验：所有故事 script 是否 120-200 字、是否残留音频标签。
// 用法：node tools/verify-all.js
const path = require("path");
const DATA = path.join(__dirname, "..", "miniprogram", "data");
const files = ["stories-wzt.js", "stories-general.js"];
for (let i = 1; i <= 11; i++) files.push("stories-extra-" + i + ".js");

let total = 0;
let bad = 0;
const rows = [];
files.forEach((f) => {
  const mod = require(path.join(DATA, f));
  let n = 0;
  let min = 999;
  let max = 0;
  (mod.spots || []).forEach((g) => {
    (g.stories || []).forEach((s) => {
      n++;
      total++;
      const len = [...String(s.script || "")].length;
      min = Math.min(min, len);
      max = Math.max(max, len);
      if (len < 120 || len > 200 || /\[[a-z ]+\]/.test(s.script || "")) {
        bad++;
        rows.push(f + " " + s.id + " " + len + "字");
      }
    });
  });
  console.log(f + "：" + n + " 条，字数 " + min + "—" + max);
});
console.log("合计 " + total + " 条，不合格 " + bad + " 条");
if (rows.length) console.log(rows.join("\n"));
process.exit(bad ? 1 : 0);
