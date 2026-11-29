// 洛阳食话·同类卷汇总：水席 / 汤馆 / 面食 / 夜市 / 小吃
// 每处美食展示时叠加所属类别的 12 段食话，再合并本店食话，保证单店不少于 12 段。
const parts = [
  require("./food-stories-1"),
  require("./food-stories-2"),
  require("./food-stories-3")
];

const groups = {};
parts.forEach((p) => {
  Object.keys(p.groups || {}).forEach((k) => {
    groups[k] = (groups[k] || []).concat(p.groups[k]);
  });
});

const total = Object.keys(groups).reduce((a, k) => a + groups[k].length, 0);

module.exports = {
  meta: {
    title: "洛阳食话·同类卷",
    group_count: Object.keys(groups).length,
    total_stories: total
  },
  groups
};
