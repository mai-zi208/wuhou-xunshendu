// 掌故补充卷：汇总各册，供页面按 spot.id 合并展示。
// 目的：保证每个景点掌故不少于 12 段（与武则天卷、通史卷合计）。
// 注意：同一景点可能分布在不同分卷（如 LY-024 在五卷与六卷各有一组），
// 这里按 id 合并故事，避免页面 find 只取到第一组。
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
