/**
 * ============================================================
 * index.js（custom-tab-bar）—— 自定义底部导航栏组件
 * ============================================================
 *
 * 【这个文件是干什么的？】
 * 微信小程序默认提供了一个「原生 tabBar」（底部几个 Tab 按钮），
 * 但原生 tabBar 只能显示图片 + 文字，样式非常有限。
 * 本项目用了三个很有特色的字——「曌」「舆」「朕」——作为 Tab 图标，
 * 还用了自定义配色，所以 app.json 里写了 "custom": true，
 * 告诉微信：「我自己画底部导航栏，你别管了」。
 * 这个文件就是那个「自己画的底部导航栏」。
 *
 * 【custom-tab-bar 目录的约定】
 * 微信规定：自定义 tabBar 组件必须放在 miniprogram/custom-tab-bar/ 下，
 * 文件名必须是 index.js / index.wxml / index.wxss / index.json，
 * 这是框架自动识别的「约定优于配置」——不需要手动引用，微信会自动加载。
 *
 * 【selected 选中机制】
 * 底部有 3 个 Tab，当前在哪个页面，哪个 Tab 就该高亮。
 * 这个「当前是第几个」就存在 data.selected 里（0 = 首页，1 = 舆图，2 = 我的）。
 * 注意：组件本身不知道用户切到了哪个页面，所以每个 Tab 页面（index/map/mine）
 * 都要在自己的 onShow 生命周期里手动调用 getTabBar().setData({selected: N})
 * 来通知这个组件更新高亮状态。
 *
 * 【谁在用？】
 * 由微信框架在 app.json 中 custom:true 配置后自动挂载，
 * 所有 tabBar 页面（pages/index、pages/map、pages/mine）都会显示它。
 */

// Component({...}) 是小程序「自定义组件」的构造器，
// 和 App({...})、Page({...}) 类似，但用于可复用的 UI 组件。
// 组件有自己的 data（私有状态）、attached（生命周期）、methods（方法）。
Component({
  // ----------------------------------------------------------
  // data：组件的内部状态（类似 Page 的 data）
  // ----------------------------------------------------------
  data: {
    // selected：当前选中的 Tab 索引（0/1/2），初始为 0（首页）。
    // 各 Tab 页面在 onShow 中通过 getTabBar().setData({selected: N}) 更新它。
    selected: 0,

    // list：底部导航栏的 3 个按钮配置数组。
    // 每一项包含：
    //   pagePath —— 点击后跳转到哪个页面（必须是 app.json tabBar 里注册过的路径）
    //   glyph    —— 显示的「字形图标」，这里用汉字代替图片，是本项目的设计风格
    //   text     —— 字形下方的辅助文字标签
    list: [
      { pagePath: "/pages/index/index", glyph: "曌", text: "首页" },
      { pagePath: "/pages/map/map",     glyph: "舆", text: "舆图" },
      { pagePath: "/pages/mine/mine",   glyph: "朕", text: "我的" }
    ]
  },

  // ----------------------------------------------------------
  // attached：组件生命周期 —— 组件被挂载到页面时自动触发
  // ----------------------------------------------------------
  // 类似于 DOM 里的「元素被插入页面」那一刻。
  // 这里做的事：把 app.js 量好的「底部安全区高度」注入组件，
  // 让导航栏不被全面屏底部小横条（Home Indicator）遮挡。
  attached() {
    // getApp() 获取 app.js 的全局实例，从中读取 globalData.safeBottom。
    // 在 app.js 的 onLaunch 里已经用 wx.getWindowInfo() 算好了这个值。
    const a = getApp();

    // this.setData() 更新组件的 data，同时会触发 WXML 模板重新渲染。
    // 这里设置了一个 CSS 自定义属性（变量）"--safe-bottom"，
    // 值为安全区像素高度字符串（如 "34px"），
    // 组件的 WXSS 样式里用 var(--safe-bottom) 给底部加 padding，
    // 这样导航栏内容就不会被系统横条盖住。
    this.setData({ "--safe-bottom": (a.globalData.safeBottom || 0) + "px" });
  },

  // ----------------------------------------------------------
  // methods：组件对外暴露的方法（在 WXML 中用 bind:tap 绑定）
  // ----------------------------------------------------------
  methods: {
    // switchTab：用户点击底部某个 Tab 按钮时触发
    // 什么时候被触发：WXML 里每个 Tab 按钮绑定了 bind:tap="switchTab"
    // 参数 e：微信的事件对象（event），包含点击信息
    //   - e.currentTarget.dataset.i：从 WXML 的 data-i 属性读取点击的是第几个 Tab
    //   - dataset 是微信「数据传参」机制：WXML 写 data-i="1"，JS 里读 dataset.i
    switchTab(e) {
      // 从事件对象的 dataset 中取出索引 i（字符串），用 + 号转成数字。
      // 例如用户点了「舆图」按钮，WXML 写的是 data-i="1"，这里 i 就是 1。
      const i = +e.currentTarget.dataset.i;

      // 如果点的就是当前已选中的 Tab，什么都不做，直接返回。
      // 避免重复跳转导致的页面闪烁。
      if (i === this.data.selected) return;

      // wx.switchTab() 是微信提供的「跳转到 tabBar 页面」专用 API。
      // 注意：不能用 wx.navigateTo 跳 tabBar 页面，必须用 switchTab。
      // 它会在三个 Tab 页面之间切换，同时保持各页面的状态。
      wx.switchTab({ url: this.data.list[i].pagePath });

      // 更新组件的 selected 值，让被点击的 Tab 按钮高亮。
      // 这里虽然 switchTab 已经触发了页面跳转，但组件的视觉状态
      // 需要在这里同步更新（目标页面的 onShow 也会再次确认这个值）。
      this.setData({ selected: i });
    }
  }
});
