// 校验 42 份配音稿：正文与 script 逐字一致、标签 1-3 个且在白名单内。
// 用法：node tools/verify-dub.js
const fs = require("fs");
const path = require("path");
const ROOT = path.join(__dirname, "..");
const DATA = path.join(ROOT, "miniprogram", "data");
const WL = ["whisper", "chuckles", "laughing", "sighs", "thoughtful", "short pause", "long pause"];

const spots = require(path.join(DATA, "spots.js")).spots;
const wzt = require(path.join(DATA, "stories-wzt.js")).spots;
const gen = require(path.join(DATA, "stories-general.js")).spots;
const extra = require(path.join(DATA, "stories-extra.js")).spots;
const collect = (list, id) => (list.find((s) => s.id === id) || { stories: [] }).stories;
const norm = (s) => String(s || "").replace(/\[[a-z ]+\]/g, "").replace(/\s/g, "");

let ok = 0;
let bad = 0;
spots.forEach((spot) => {
  const file = path.join(ROOT, "dub", spot.name + "-配音脚本.md");
  if (!fs.existsSync(file)) {
    bad++;
    console.log("缺文件 " + spot.name);
    return;
  }
  const md = fs.readFileSync(file, "utf8");
  const stories = []
    .concat(collect(wzt, spot.id))
    .concat(collect(gen, spot.id))
    .concat(collect(extra, spot.id));
  const blocks = md.split(/\n## /).slice(1).filter((b) => /^\d+\./.test(b));
  if (blocks.length !== stories.length) {
    bad++;
    console.log("FAIL " + spot.name + " 条目数 " + blocks.length + " ≠ " + stories.length);
    return;
  }
  const problems = [];
  blocks.forEach((b) => {
    const id = (b.match(/- ID：(\S+)/) || [])[1];
    const story = stories.find((s) => s.id === id);
    if (!story) {
      problems.push(id + " 不在数据中");
      return;
    }
    const body = b.split(/\n\n/).slice(2).join("\n\n").split(/\n---/)[0];
    const tags = (b.match(/\[[a-z ]+\]/g) || []).map((x) => x.slice(1, -1));
    const badTags = tags.filter((x) => !WL.includes(x));
    if (badTags.length) problems.push(id + " 非法标签 " + badTags.join(","));
    if (tags.length < 1 || tags.length > 3) problems.push(id + " 标签数 " + tags.length);
    if (norm(body) !== norm(story.script)) problems.push(id + " 正文不一致");
  });
  if (problems.length) {
    bad++;
    console.log("FAIL " + spot.name + "：" + problems.join("；"));
  } else {
    ok++;
  }
});
console.log("通过 " + ok + " / " + spots.length + " 份，问题 " + bad + " 份");
process.exit(bad ? 1 : 0);
