/**
 * stories-extra.js —— 掌故补充卷汇总（按 spot.id 合并 stories-extra-1~11，避免同一景点分散多册时页面 find 只取到第一组）。
 * 字段：meta（总条数）；spots[] 单条含 id/name/stories[]，故事字段同 stories-wzt.js。
 * 用途：utils/agent.js，pages/index、map、spot（与武则天卷、通史卷合计每景点不少于 12 段）。
 */



const parts = [
  require("./stories-extra-1"),
  require("./stories-extra-2"),
  require("./stories-extra-3"),
  require("./stories-extra-4"),
  require("./stories-extra-5"),
  require("./stories-extra-6"),
  require("./stories-extra-7"),
  require("./stories-extra-8"),
  require("./stories-extra-9"),
  require("./stories-extra-10"),
  require("./stories-extra-11")
];

const order = [];
const byId = {};
parts.forEach((p) =>
  (p.spots || []).forEach((g) => {
    if (!byId[g.id]) {
      byId[g.id] = { id: g.id, name: g.name, stories: [] };
      order.push(g.id);
    }
    byId[g.id].stories = byId[g.id].stories.concat(g.stories || []);
  })
);
const spots = order.map((id) => byId[id]);

module.exports = {
  meta: {
    title: "洛阳景点掌故补充卷",
    description: "为使每个景点掌故不少于 12 段增补，字段与主数据一致；引文凡属概括者已在 quote_source 注明。",
    total_stories: spots.reduce((a, g) => a + (g.stories || []).length, 0)
  },
  spots
};
