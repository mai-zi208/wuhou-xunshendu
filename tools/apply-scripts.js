// 按故事 ID 批量替换 script 字段。
// 用法：node tools/apply-scripts.js miniprogram/data/stories-extra-1.js tools/tmp/extra-1.json
// 映射格式：{ "ST-103": "新台词……" }
const fs = require("fs");
const path = require("path");

const [, , dataFile, mapFile] = process.argv;
if (!dataFile || !mapFile) {
  console.error("usage: node tools/apply-scripts.js <data.js> <map.json>");
  process.exit(1);
}

const map = JSON.parse(fs.readFileSync(mapFile, "utf8").replace(/^\uFEFF/, ""));
let text = fs.readFileSync(dataFile, "utf8");
const errors = [];
const done = [];

Object.keys(map).forEach((id) => {
  const script = String(map[id] || "").trim();
  const len = [...script].length;
  if (len < 120 || len > 200) errors.push(id + " 长度 " + len + " 不在 120-200");
  if (/\[[a-z ]+\]/.test(script)) errors.push(id + " 含音频标签");
  if (/"/.test(script)) errors.push(id + " 含英文双引号，请改用‘’");

  const esc = script.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const re = new RegExp('("id":\\s*"' + id + '"[\\s\\S]*?"script":\\s*")((?:[^"\\\\]|\\\\.)*)(")');
  const m = text.match(re);
  if (!m) {
    errors.push(id + " 未找到对应 script");
    return;
  }
  // 防止非贪婪匹配跨到下一个故事
  if (m[0].indexOf('"id":') > 0 && m[0].slice(m[0].indexOf('"script"')).indexOf('"id":') >= 0) {
    errors.push(id + " 匹配跨越了故事边界");
    return;
  }
  text = text.replace(re, (_, a, _b, c) => a + esc + c);
  done.push(id);
});

if (errors.length) {
  console.error("未写入，存在问题：");
  console.error(errors.join("\n"));
  process.exit(1);
}

fs.writeFileSync(dataFile, text);
console.log("已更新 " + done.length + " 条：" + path.basename(dataFile));
console.log(done.join(", "));
