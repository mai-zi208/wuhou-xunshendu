/**
 * ============================================================
 * media.js —— 选择图片的统一封装（新旧 API 兼容 + 权限引导）
 * ============================================================
 *
 * 【这个文件是干什么的？】
 * 用户在景点/美食详情页想添加图片时，由这个文件负责调起微信的「选图」界面，
 * 拿到图片的临时路径列表后交给调用方。它把三件麻烦事集中处理掉：
 *   1. 新旧 API 兼容：优先用新的 wx.chooseMedia，旧基础库退回 wx.chooseImage
 *   2. 隐私授权：新版微信要求先让用户同意隐私协议，才能碰相册/相机
 *   3. 权限引导：用户拒绝过相册/相机权限时，弹窗引导他去系统设置里打开
 *
 * 【关键概念】
 * - 回调函数：选图是「异步」的（要等用户在界面里操作完），没法直接 return 结果，
 *   所以调用方把一个函数 cb 传进来，选完图后由本文件调用 cb(路径数组) 把结果送回去。
 * - tempFilePath：用户选中的图片在手机上生成的「临时文件路径」，
 *   只在小程序本次运行期间有效，要长期用得先上传或另存。
 *
 * 【谁在用？】
 * pages/spot（景点详情页）、pages/food（美食详情页）
 */
// 选择图片：优先 chooseMedia，旧基础库退回 chooseImage；先走隐私授权，失败时给出权限引导。
// 参数：count —— 最多选几张图；cb —— 回调函数，成功时收到临时路径数组，
//       用户取消或失败时收到空数组（调用方只需判断数组长度，不用关心失败原因）。
function pickImages(count, cb) {
  // done：统一的「成功出口」——不管走哪个 API，最后都从这里把结果交给回调。
  // (paths || []) 防止传入 undefined 时 slice 报错；slice(0, count) 截断到最多 count 张
  const done = (paths) => cb((paths || []).slice(0, count));

  // fail：统一的「失败处理」。e.errMsg 是微信返回的错误描述文本，
  // 用正则（i 表示忽略大小写）检查是否包含 auth/deny/permission/privacy 这类词，
  // 以此判断是「权限/隐私被拒」还是其他问题（比如用户直接取消）：
  // 权限问题 → wx.showModal 弹确认框，用户点「去设置」就调 wx.openSetting 打开系统设置页；
  // 其他问题 → wx.showToast 弹一个轻提示即可，不打扰用户
  const fail = (e) => {
    const msg = (e && e.errMsg) || "";
    if (/auth|deny|permission|privacy/i.test(msg)) {
      wx.showModal({
        title: "需要相册/相机权限",
        content: "请在设置中允许访问相册或相机，再回来添加图片。",
        confirmText: "去设置",
        success: (r) => { if (r.confirm) wx.openSetting(); }
      });
    } else {
      wx.showToast({ title: "未能打开相册，请稍后重试", icon: "none" });
    }
  };

  // legacy：旧 API 兜底路径。老版本微信（基础库较低）没有 chooseMedia，只能退回 chooseImage。
  // sizeType: ["compressed"] 请求压缩图，省内存和后续上传流量；
  // sourceType 允许从相册选，也允许现场拍照；
  // chooseImage 的结果直接在 r.tempFilePaths 数组里（注意和 chooseMedia 的结构不同）
  const legacy = () => {
    if (!wx.chooseImage) {
      wx.showToast({ title: "当前微信版本不支持选图", icon: "none" });
      return;
    }
    wx.chooseImage({
      count: count,
      sizeType: ["compressed"],
      sourceType: ["album", "camera"],
      success: (r) => done(r.tempFilePaths || []),
      fail: fail
    });
  };

  // run：主路径，用新 API wx.chooseMedia。
  // mediaType: ["image"] 限定只选图片（chooseMedia 本身还支持 video）；
  // 它的返回结构是 r.tempFiles（对象数组），要 map 提取每一项的 tempFilePath 才是路径列表；
  // 失败时的分流：权限/隐私问题直接走 fail 提示；其他异常退回旧接口再试一次，尽量兼容
  const run = () => {
    if (!wx.chooseMedia) return legacy();
    wx.chooseMedia({
      count: count,
      mediaType: ["image"],
      sourceType: ["album", "camera"],
      sizeType: ["compressed"],
      success: (r) => done((r.tempFiles || []).map((f) => f.tempFilePath)),
      fail: (e) => {
        const msg = (e && e.errMsg) || "";
        // 权限/隐私问题直接提示；其他异常退回旧接口再试
        if (/auth|deny|permission|privacy/i.test(msg)) fail(e);
        else legacy();
      }
    });
  };

  // wx.requirePrivacyAuthorize：微信 2023 年 9 月起要求的「隐私授权」API——
  // 如果用户还没同意过《隐私保护指引》，会先弹出授权框；同意或拒绝后都继续执行 run()
  // （真正能否选成图由后续微信 API 自己的结果决定，被拒时会走上面的权限引导分支）。
  // 老基础库没有这个 API，就直接 run()。
  if (wx.requirePrivacyAuthorize) {
    wx.requirePrivacyAuthorize({ success: run, fail: run });
  } else {
    run();
  }
}

// 导出唯一公共 API（页面用 require("../../utils/media") 后调用 media.pickImages(...)）
module.exports = { pickImages };
