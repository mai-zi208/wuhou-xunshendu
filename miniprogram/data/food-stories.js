/**
 * food-stories.js —— 食话同类卷汇总（合并 food-stories-1~3 为按类别的 groups）。
 * 字段：meta（类别数与总条数）；groups 以类别名为键，单条字段同 food.js 的 stories。
 * 用途：pages/food/food.js（与本店食话合并展示）。
 */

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
