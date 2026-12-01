/**
 * app.js —— 小程序入口：定义所有页面共享的 globalData，onLaunch 冷启动时执行一次初始化。
 * config.useCloud 为真时用 config.cloudEnv 初始化云开发（大模型密钥留在云函数，不进小程序包）。
 * 冷启动从本地缓存 "active_route" 恢复上次路线；days 为非空数组才算有效路线。
 */

const config = require("./utils/config");

App({
  globalData: {
    route: null,
    location: null,
    safeTop: 20,
    safeBottom: 0,
    netOk: true,
    privacyResolve: null,
    privacyComp: null
  },

  onLaunch() {
    // 开启 __usePrivacyCheck__ 后，隐私接口（定位、相册等）会把授权请求交给应用；
    // 不注册这个监听，请求既不成功也不失败，直接挂死（真机上实测如此）。
    // 注册后由自建 privacy 弹窗接管：同意 → resolve confirm:true，接口继续；拒绝 → confirm:false。
    if (wx.onNeedPrivacyAuthorization) {
      wx.onNeedPrivacyAuthorization((resolve) => {
        this.globalData.privacyResolve = resolve;
        const comp = this.globalData.privacyComp;
        if (comp && comp.show) {
          comp.show();
          return;
        }
        // 当前页没挂 privacy 组件：宁可判为拒绝快速失败，也别让调用方无限等待
        // resolve 必须用官方事件格式，否则接口会一直 pending
        this.globalData.privacyResolve = null;
        resolve({ event: "disagree" });
      });
    }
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

    wx.getNetworkType({
      success: (r) => { this.globalData.netOk = r.networkType !== "none"; }
    });
    wx.onNetworkStatusChange((r) => {
      this.globalData.netOk = !!r.isConnected;
    });

    if (config.useCloud && wx.cloud) {
      try {
        wx.cloud.init({ env: config.cloudEnv || undefined, traceUser: true });
      } catch (e) {
      }
    }

    try {
      const saved = wx.getStorageSync("active_route");
      if (saved && Array.isArray(saved.days) && saved.days.length) {
        this.globalData.route = saved;
      }
    } catch (e) {
    }
  }
});
