/**
 * media.js —— 选图统一封装：优先 wx.chooseMedia，旧基础库退回 wx.chooseImage。
 * 先走隐私授权；权限/隐私被拒时弹窗引导去系统设置。
 * 返回的临时路径仅本次运行有效，不能缓存跨会话使用。
 */
function pickImages(count, cb) {
  const done = (paths) => cb((paths || []).slice(0, count));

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
        if (/auth|deny|permission|privacy/i.test(msg)) fail(e);
        else legacy();
      }
    });
  };

  if (wx.requirePrivacyAuthorize) {
    wx.requirePrivacyAuthorize({ success: run, fail: run });
  } else {
    run();
  }
}

module.exports = { pickImages };
