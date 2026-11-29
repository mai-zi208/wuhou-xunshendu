const config = require("./utils/config");

App({
  globalData: {
    route: null,      // 智能体规划结果
    location: null,   // 用户位置 {latitude, longitude}
    safeTop: 20,      // 状态栏高度 px
    safeBottom: 0,    // 底部安全区 px
    netOk: true       // 网络状态
  },
  onLaunch() {
    // 真机安全区：状态栏 / 底部 Home 指示条
    let info = null;
    try {
      info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    } catch (e) {
      try { info = wx.getSystemInfoSync(); } catch (e2) { info = null; }
    }
    if (info) {
      this.globalData.safeTop = info.statusBarHeight || 20;
      const sa = info.safeArea;
      this.globalData.safeBottom = sa ? Math.max(0, (info.screenHeight || 0) - sa.bottom) : 0;
    }
    // 弱网监听：断网时页面顶部出提示条
    wx.getNetworkType({
      success: (r) => { this.globalData.netOk = r.networkType !== "none"; }
    });
    wx.onNetworkStatusChange((r) => {
      this.globalData.netOk = !!r.isConnected;
    });
    // 云函数通道：未开通云开发时自动退回直连/离线兜底
    if (config.useCloud && wx.cloud) {
      try {
        wx.cloud.init({ env: config.cloudEnv || undefined, traceUser: true });
      } catch (e) {
        // 忽略：后续规划会自动走兜底
      }
    }
    // 冷启动恢复上次路线，避免切页/重进后时间轴丢失
    try {
      const saved = wx.getStorageSync("active_route");
      if (saved && Array.isArray(saved.days) && saved.days.length) {
        this.globalData.route = saved;
      }
    } catch (e) {}
  }
});
