// 自定义 tabBar：三个入口（曌 / 舆 / 朕）。原生 tabBar 无法定制字形与配色，故 app.json 设 custom: true。
// selected 由各 tab 页在 onShow 中写入；底部安全区高度取 app.globalData.safeBottom。
Component({
  data: {
    selected: 0,
    list: [
      { pagePath: "/pages/index/index", glyph: "曌", text: "首页" },
      { pagePath: "/pages/map/map", glyph: "舆", text: "舆图" },
      { pagePath: "/pages/mine/mine", glyph: "朕", text: "我的" }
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
