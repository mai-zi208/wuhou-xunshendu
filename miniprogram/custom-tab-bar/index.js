/**
 * custom-tab-bar/index.js —— 自定义底部导航栏（app.json "custom": true，框架按目录约定自动加载）。
 * 组件不知道当前页面，各 Tab 页须在 onShow 里手动 getTabBar().setData({selected: N}) 通知高亮。
 * pagePath 必须是 app.json tabBar 注册过的路径；Tab 页切换只能用 wx.switchTab，不能用 navigateTo。
 */

Component({
  data: {
    selected: 0,

    list: [
      { pagePath: "/pages/index/index", glyph: "曌", text: "首页" },
      { pagePath: "/pages/map/map",     glyph: "舆", text: "舆图" },
      { pagePath: "/pages/mine/mine",   glyph: "朕", text: "我的" }
    ]
  },

  attached() {
    const a = getApp();

    this.setData({ "--safe-bottom": (a.globalData.safeBottom || 0) + "px" });
  },

  methods: {
    switchTab(e) {
      const i = +e.currentTarget.dataset.i;

      if (i === this.data.selected) return;

      wx.switchTab({ url: this.data.list[i].pagePath });

      this.setData({ selected: i });
    }
  }
});
