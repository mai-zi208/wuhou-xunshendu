/**
 * ============================================================
 * image.js —— 本地图片路径的集中管理器
 * ============================================================
 *
 * 【这个文件是干什么的？】
 * 小程序包里的图片是按固定目录规则摆放的。如果每个页面都自己手拼
 * "/assets/min4/LY-001.jpg" 这种字符串，既啰嗦又容易拼错、以后改目录
 * 要改几十处。这个文件把「id → 图片路径」的映射规则写成几个小函数，
 * 页面只需要把景点对象或 id 传进来，就能拿到正确路径。
 *
 * 【关键概念】
 * - 小程序包内静态资源用 / 开头的绝对路径引用，如 "/assets/min4/hero.jpg"。
 * - 正则 /^LY-\d{3}$/ 用来判断 id 是不是「LY-三位数字」这种内置景点编号。
 *
 * 【谁在用？】
 * pages/index、pages/map、pages/spot、pages/food、pages/heritage
 */
// 本地图片资源：使用 assets/min4 下压缩后的 JPEG（原图保留在 assets 根目录，打包时忽略）。
// assets/icons48 下为圆形景点图标，assets/food 下为美食配图。
// 2026-11-27 新增景点暂未逐处配图，使用分类封面（s.cover）或通用兜底，后续可逐张替换。

// 【导出】取某个景点的封面图路径。优先级：
// 1) 景点自带 cover 字段（沿路新景由 dyn.js 自动按类别配好）→ 直接用它；
// 2) 内置景点（id 形如 LY-001）→ 按命名规则拼出专属配图路径；
// 3) 都不满足 → 返回通用兜底图（洛阳牡丹）。
// 参数：s —— 景点对象（可能为 null/undefined，所以第一行先判空）。
function spot(s) {
  if (!s) return "/assets/min4/peony.jpg";
  if (s.cover) return s.cover;
  // 仅基础景点有逐处配图（LY-xxx）；沿路新景走 s.cover 或通用兜底
  if (/^LY-\d{3}$/.test(s.id || "")) return "/assets/min4/" + s.id + ".jpg";
  return "/assets/min4/peony.jpg";
}

// 地图图标目前覆盖 LY-001 ~ LY-042（与 spots 数据同步），其他 id 用默认标记兜底
const MARKER_MAX = 42; // 已备好地图图标的最大编号，新增景点图标后要同步改这里

// 【导出】取地图标记（marker）的小图标路径。
// 参数：id —— 景点编号字符串。
// 做法：先确认格式合法（LY-三位数字），再用 replace(/\D/g, "") 把非数字字符全删掉
// 只剩数字部分，parseInt 转成数字和 MARKER_MAX 比较；超范围或格式不对都给默认图标。
function marker(id) {
  if (!/^LY-\d{3}$/.test(String(id || ""))) return "/assets/icons48/default.png";
  const n = parseInt(String(id || "").replace(/\D/g, ""), 10); // 10 表示按十进制解析
  if (!n || n > MARKER_MAX) return "/assets/icons48/default.png";
  return "/assets/icons48/" + id + ".png";
}

// 【导出】取美食配图路径：美食都有专属图，直接按 id 拼路径
function food(f) {
  return "/assets/food/" + f.id + ".jpg";
}

// 【导出】取世遗（遗产）条目配图路径，规则同上
function heritage(h) {
  return "/assets/heritage/" + h.id + ".jpg";
}

// 导出公共 API。后三个是「固定路径」的快捷函数（箭头函数写法 () => 值），
// 首页大图、兜底牡丹图、透明占位图各页面到处在用，包成函数方便以后换图只改这一处
module.exports = {
  spot,
  marker,
  food,
  heritage,
  hero: () => "/assets/min4/hero.jpg",
  peony: () => "/assets/min4/peony.jpg",
  blank: () => "/assets/icons48/blank.png"
};
