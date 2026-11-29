// 输出某景点合并后的故事清单（JSON），供配音标注用。
// 用法：node tools/dump-spot.js LY-003
const path = require("path");
const DATA = path.join(__dirname, "..", "miniprogram", "data");
const id = process.argv[2];
if (!id) {
  console.error("usage: node tools/dump-spot.js <spotId>");
  process.exit(1);
}
const wzt = require(path.join(DATA, "stories-wzt.js")).spots;
const gen = require(path.join(DATA, "stories-general.js")).spots;
const extra = require(path.join(DATA, "stories-extra.js")).spots;
const collect = (list) => (list.find((s) => s.id === id) || { stories: [] }).stories;
const out = []
  .concat(collect(wzt).map((s) => Object.assign({ vol: "武则天卷" }, s)))
  .concat(collect(gen).map((s) => Object.assign({ vol: "通史卷" }, s)))
  .concat(collect(extra).map((s) => Object.assign({ vol: "掌故补卷" }, s)))
  .map((s) => ({
    id: s.id,
    vol: s.vol,
    title: s.title,
    source_type: s.source_type,
    reliability: s.reliability,
    quote_source: s.quote_source,
    script: s.script
  }));
console.log(JSON.stringify(out, null, 1));
