/**
 * privacy.js —— 隐私授权弹窗组件（首次启动时弹出，由首页 WXML 引入）。
 * 「同意」必须是 open-type="agreePrivacyAuthorization" 的 button：微信要校验这个按钮确实被点过，
 * 只靠普通 view 的点击无法授予隐私授权，getLocation 等接口会一直 pending（真机上表现为定位框不弹、规划卡死）。
 * openPrivacyContract 需基础库 2.32.3+，不可用或打开失败时降级跳自建页 /pages/privacy/privacy。
 */

Component({
  data: {
    show: false
  },

  attached() {
    let agreed = false;
    try {
      agreed = !!wx.getStorageSync("privacy_agreed");
    } catch (e) {
    }

    const a = getApp();
    // 把自己登记为当前隐私弹窗，供 app.js 的 onNeedPrivacyAuthorization 回调唤起
    a.globalData.privacyComp = this;

    this.setData({
      show: !agreed,
      "--safe-bottom": (a.globalData.safeBottom || 0) + "px"
    });
  },

  detached() {
    const a = getApp();
    if (a.globalData.privacyComp === this) a.globalData.privacyComp = null;
  },

  methods: {
    // 由 app.js 的隐私授权事件调用：接口在等这个弹窗的结果
    show() {
      this.setData({ show: true });
    },

    // 必须由 <button open-type="agreePrivacyAuthorization"> 的
    // bindagreeprivacyauthorization 事件触发，buttonId 要与该按钮 id 一致
    onAgreeTap() {
      wx.setStorageSync("privacy_agreed", 1);

      this.setData({ show: false });
      this.resolvePrivacy({ buttonId: "privacy-agree-btn", event: "agree" });
    },

    deny() {
      this.setData({ show: false });
      this.resolvePrivacy({ event: "disagree" });

      wx.showToast({ title: "未同意隐私说明 · 仅浏览模式", icon: "none" });
    },

    // 把用户选择交回微信，挂起的隐私接口才会继续走 success/fail
    resolvePrivacy(res) {
      const a = getApp();
      const resolve = a.globalData.privacyResolve;
      if (!resolve) return;
      a.globalData.privacyResolve = null;
      resolve(res);
    },

    openPrivacy() {
      if (wx.openPrivacyContract) {
        wx.openPrivacyContract({
          fail: () => wx.navigateTo({ url: "/pages/privacy/privacy" })
        });
      } else {
        wx.navigateTo({ url: "/pages/privacy/privacy" });
      }
    }
  }
});
