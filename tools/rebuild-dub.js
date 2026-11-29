// 批量重建所有景点配音稿（跳过没有标注 JSON 的景点）。
// 用法：node tools/rebuild-dub.js
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const spots = require(path.join(ROOT, "miniprogram", "data", "spots.js")).spots;

let ok = 0;
const skipped = [];
spots.forEach((s) => {
  const num = s.id.split("-")[1];
  const tags = path.join(ROOT, "tools", "tmp", "dub-" + num + ".json");
  if (!fs.existsSync(tags)) {
    skipped.push(s.name);
    return;
  }
  execFileSync(process.execPath, [path.join(ROOT, "tools", "build-dub.js"), s.id, tags], {
    cwd: ROOT,
    stdio: "pipe"
  });
  ok++;
});
console.log("重建 " + ok + " 份");
if (skipped.length) console.log("跳过（无标注文件）：" + skipped.join("、"));
