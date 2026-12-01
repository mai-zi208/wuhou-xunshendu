/**
 * image.js —— 包内图片路径规则集中管理（景点封面、地图图标、美食/世遗图等）。
 * 包内静态资源用 / 开头的绝对路径；压缩 JPEG 在 assets/min4，原图打包时忽略。
 */

function spot(s) {
  if (!s) return "/assets/min4/peony.jpg";
  if (s.cover) return s.cover;
  if (/^LY-\d{3}$/.test(s.id || "")) return "/assets/min4/" + s.id + ".jpg";
  return "/assets/min4/peony.jpg";
}

// 地图图标目前覆盖 LY-001 ~ LY-042（与 spots 数据同步），新增景点图标后要同步改 MARKER_MAX
const MARKER_MAX = 42;

function marker(id) {
  if (!/^LY-\d{3}$/.test(String(id || ""))) return "/assets/icons48/default.png";
  const n = parseInt(String(id || "").replace(/\D/g, ""), 10);
  if (!n || n > MARKER_MAX) return "/assets/icons48/default.png";
  return "/assets/icons48/" + id + ".png";
}

function food(f) {
  return "/assets/food/" + f.id + ".jpg";
}

function heritage(h) {
  return "/assets/heritage/" + h.id + ".jpg";
}

module.exports = {
  spot,
  marker,
  food,
  heritage,
  hero: () => "/assets/min4/hero.jpg",
  peony: () => "/assets/min4/peony.jpg",
  blank: () => "/assets/icons48/blank.png"
};
