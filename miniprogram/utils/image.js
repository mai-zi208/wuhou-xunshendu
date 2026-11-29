// 本地图片资源：使用 assets/min4 下压缩后的 JPEG（原图保留在 assets 根目录，打包时忽略）。
// assets/icons48 下为圆形景点图标，assets/food 下为美食配图。
// 2026-11-27 新增景点暂未逐处配图，使用分类封面（s.cover）或通用兜底，后续可逐张替换。
function spot(s) {
  if (!s) return "/assets/min4/peony.jpg";
  if (s.cover) return s.cover;
  // 仅基础景点有逐处配图（LY-xxx）；沿路新景走 s.cover 或通用兜底
  if (/^LY-\d{3}$/.test(s.id || "")) return "/assets/min4/" + s.id + ".jpg";
  return "/assets/min4/peony.jpg";
}

// 地图图标目前覆盖 LY-001 ~ LY-042（与 spots 数据同步），其他 id 用默认标记兜底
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
