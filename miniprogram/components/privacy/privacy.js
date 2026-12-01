/**
 * ============================================================
 * privacy.js —— 隐私授权弹窗组件（首次启动时弹出）
 * ============================================================
 *
 * 【这个文件是干什么的？】
 * 微信小程序从 2023 年起要求：在采集用户位置、相机等敏感信息之前，
 * 必须先弹窗告知用户「我们收集什么、为什么收集」，并获取同意。
 * 这个组件就是那个「隐私说明弹窗」：
 *   - 用户点「同意」→ 写入本地缓存标记，以后不再弹，正常使用定位等功能
 *   - 用户点「拒绝」→ 不写入标记（下次可能还会弹），但本次仅允许浏览模式
 *   - 用户点「查看隐私说明」→ 跳转到隐私政策详情页
 *
 * 【关键概念：Component 组件构造器】
 * 和 custom-tab-bar 一样用 Component({...}) 创建，但这是一个「可复用组件」，
 * 可以被任何页面通过 usingComponents 引用并在 WXML 里当标签使用。
 * 组件内部有自己的 data、生命周期（attached）、方法（methods）。
 *
 * 【wx.getStorageSync / setStorageSync 是什么？】
 * 这是小程序的「本地键值对存储」API——类似浏览器 localStorage。
 * 数据存在用户手机本地，关掉小程序再打开仍然在。
 * 本项目用它存一个标记 "privacy_agreed"，值为 1 表示用户已同意。
 *
 * 【谁在用？】
 * 首页 pages/index/index 的 WXML 里引入了这个组件（<privacy />），
 * 因为首页是用户进入小程序的第一个页面，隐私弹窗在那里首次展示。
 */

// Component({...}) 创建自定义组件，和 App/Page 不同，
// 组件是「可复用的小 UI 模块」，可以被多个页面引用。
Component({
  // ----------------------------------------------------------
  // data：组件的内部状态
  // ----------------------------------------------------------
  data: {
    // show：控制弹窗是否可见（true = 显示遮罩层，false = 隐藏）。
    // 初始为 false，等 attached 里检查完缓存再决定是否显示。
    show: false
  },

  // ----------------------------------------------------------
  // attached：组件挂载到页面时自动触发（生命周期回调）
  // ----------------------------------------------------------
  // 在这里检查用户之前是否已经同意过隐私说明：
  //   - 没同意过 → 把 show 设为 true，弹窗出现
  //   - 已同意过 → show 保持 false，不打扰用户
  attached() {
    // 先假设「未同意」，try 块里再从缓存读取实际值。
    // 用 try/catch 包裹是因为 getStorageSync 在某些极端情况下
    // （如缓存损坏、存储配额满）可能抛异常，不能因此阻断页面渲染。
    let agreed = false;
    try {
      // wx.getStorageSync("privacy_agreed") 从本地缓存读取同意标记。
      // 如果用户之前点过「同意」，这里会返回 1（truthy）；
      // 如果从未存过（首次启动），返回空字符串 ""（falsy）。
      // !! 双感叹号把值强制转为布尔型 true/false。
      agreed = !!wx.getStorageSync("privacy_agreed");
    } catch (e) {
      // 读取失败就当作「未同意」处理，宁可多弹一次也不能漏掉合规要求。
    }

    // getApp() 获取 app.js 全局实例，读取 globalData 里的底部安全区高度。
    // 和 custom-tab-bar 一样，弹窗底部也需要避开全面屏横条。
    const a = getApp();

    // setData 更新组件状态并触发 WXML 重新渲染：
    //   show: !agreed —— 没同意过就显示弹窗
    //   "--safe-bottom" —— 注入 CSS 变量，让弹窗底部留白适配安全区
    this.setData({
      show: !agreed,
      "--safe-bottom": (a.globalData.safeBottom || 0) + "px"
    });
  },

  // ----------------------------------------------------------
  // methods：组件方法，在 WXML 中通过 bind:tap 绑定到按钮
  // ----------------------------------------------------------
  methods: {
    // agree：用户点击「同意」按钮时触发
    // 作用：把同意标记写入本地缓存，关闭弹窗。
    // 之后定位等功能就可以正常使用了（其他页面会检查这个标记）。
    agree() {
      // wx.setStorageSync 同步写入本地缓存。
      // key 是 "privacy_agreed"，value 是 1（truthy 即可，不需要复杂值）。
      // 用同步版本是因为这里不需要等待回调，写完就关弹窗。
      wx.setStorageSync("privacy_agreed", 1);

      // 隐藏弹窗：把 show 设为 false，WXML 里的遮罩层消失。
      this.setData({ show: false });
    },

    // deny：用户点击「拒绝」按钮时触发
    // 作用：关闭弹窗但不写入同意标记，提示用户进入「仅浏览模式」。
    // 下次冷启动时弹窗可能还会再出现（因为没有 agreed 标记）。
    deny() {
      // 关闭弹窗（但不写缓存，所以严格来说下次启动还会弹）。
      this.setData({ show: false });

      // wx.showToast 显示一个轻提示（黑色小气泡），2 秒后自动消失。
      // title 是提示文字，icon: "none" 表示不显示图标，纯文字提示。
      // 这里告知用户：你拒绝了，只能浏览，不能用定位导航等核心功能。
      wx.showToast({ title: "未同意隐私说明 · 仅浏览模式", icon: "none" });
    },

    // openPrivacy：用户点击「查看隐私说明」链接时触发
    // 作用：跳转到隐私政策详情页面，让用户阅读完整的隐私条款。
    openPrivacy() {
      // wx.openPrivacyContract 是微信官方提供的「打开隐私协议」API
      // （基础库 2.32.3+ 支持），它会弹出微信内置的隐私协议页面。
      // 但这个 API 不是所有版本都有，所以先判断存不存在。
      if (wx.openPrivacyContract) {
        wx.openPrivacyContract({
          // fail 回调：如果微信内置协议页打开失败
          //（比如小程序后台没配置隐私协议），
          // 就降级跳转到项目自己的隐私说明页面 /pages/privacy/privacy。
          fail: () => wx.navigateTo({ url: "/pages/privacy/privacy" })
        });
      } else {
        // 老版本微信没有 openPrivacyContract API，
        // 直接跳转到项目自建的隐私说明页面。
        // wx.navigateTo 是小程序「保留当前页、打开新页」的跳转方式。
        wx.navigateTo({ url: "/pages/privacy/privacy" });
      }
    }
  }
});
