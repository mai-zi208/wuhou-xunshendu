// 选择图片：优先 chooseMedia，旧基础库退回 chooseImage；先走隐私授权，失败时给出权限引导。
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
        // 权限/隐私问题直接提示；其他异常退回旧接口再试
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
