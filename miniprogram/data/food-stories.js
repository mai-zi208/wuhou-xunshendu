/**
 * ============================================================
 * food-stories.js —— 食话同类卷汇总（合并 food-stories-1~3）
 * ============================================================
 * 【内容】将三册同类食话按类别（水席/汤馆/面食/夜市/小吃）合并成
 *         groups，供美食页在「本店食话」之外叠加同类故事。
 * 【字段】meta 含类别数与总条数；groups 以类别名为键、食话数组为值，
 *         单条字段同 food.js 的 stories（id FG-xxx、script 台词等）。
 * 【谁在用】pages/food/food.js（取 groups 与本店食话合并展示）。
 */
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
