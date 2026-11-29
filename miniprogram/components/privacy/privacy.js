// 首次启动隐私授权：同意前不采集位置；拒绝则仅浏览模式
Component({
  data: { show: false },
  attached() {
    let agreed = false;
    try { agreed = !!wx.getStorageSync("privacy_agreed"); } catch (e) {}
    const a = getApp();
    this.setData({
      show: !agreed,
      "--safe-bottom": (a.globalData.safeBottom || 0) + "px"
    });
  },
  methods: {
    agree() {
      wx.setStorageSync("privacy_agreed", 1);
      this.setData({ show: false });
    },
    deny() {
      this.setData({ show: false });
      wx.showToast({ title: "未同意隐私说明 · 仅浏览模式", icon: "none" });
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
