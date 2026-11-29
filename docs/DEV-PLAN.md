# 开发计划 · 武后巡神都（洛阳文旅小程序）

> 版本：v1.1 ｜ 编制：2026-11-26 ｜ 更新：2026-11-29（页面/音频/路线现状对齐代码）｜ 视觉契约：[.uicraft.md](../.uicraft.md)
> 本计划只描述「做什么、做到什么程度、怎么验收」，不含工期估算。

---

## 一、产品定义

以**武则天第一人称**讲述洛阳 42 处景点的故事，并由**智能体按用户实时位置当场规划**游览路线。

- 平台：微信小程序（原生 WXML/WXSS/JS）
- 差异化：①「朕说 / 史载」双视角，每条故事带出处与可信度分级；②路线不预设，由 LLM 结合坐标与故事亮点实时生成
- 目标用户：首次到访游客、人文研学用户
- 非目标（当前版本不做）：真实票务、支付、UGC 评论、多语言

---

## 二、当前状态（截至 2026-11-29）

### 2.1 已完成

| 项 | 产出 | 状态 |
|---|---|---|
| 景点基础数据 | `miniprogram/data/spots.js`（42 处，2026-11-27 扩充） | ✅ |
| 武则天卷故事 | `miniprogram/data/stories-wzt.js`（7 景点 / 37 条，含 `script`） | ✅ |
| 通史卷故事 | `miniprogram/data/stories-general.js`（覆盖 23 处核心景点 / 102 条，含 `script`） | ✅ |
| 掌故补卷 | `miniprogram/data/stories-extra*.js`（39 景点 / 371 条，补齐至每个景点 ≥12 段） | ✅ |
| 朕述台词 | 510/510 条第一人称台词写回三卷数据（每条 128—190 字，`tools/verify-all.js` 复跑 0 不合格） | ✅ |
| 美食与食话 | `miniprogram/data/food.js`（20 处：水席/汤馆/面食/夜市/小吃，含坐标、人均、时段、招牌、渊源）＋ `food-stories*.js`（50 段本店食话 + 60 段同类食话） | ✅ |
| 洛阳风物志 | `miniprogram/data/heritage.js`（25 项：非遗技艺 / 河洛典故 / 镇馆之宝 / 风物民俗，每条含 `script`） | ✅ |
| 包体控制 | `packOptions.ignore` 路径修正（原写成 `miniprogram/assets/...` 导致失效）；未使用资源（min2/min3/markers/icons/根目录 LY-*.jpg 共 4.4MB）移出源码目录到 `assets-src/`；在用图片压缩（min4 220px/q48、food与heritage 190px/q48、icons48 28px） | ✅ miniprogram 约 1.92MB（1,971KB）< 2MB；原图备份在 `assets-src/`（不打包） |
| 路线折线 | `utils/path.js`：按时间顺序串联景点与美食，调用高德步行/驾车路径规划取路网折线（7 天缓存），失败退回虚线直连；舆图 async 替换 | ✅ |
| 空间感知与沿路补景 | `utils/geo.js`（坐标/距离/网格索引）、`spatial.js`（空间简报）、`order.js`（极角排序 + 2-opt）、`explore.js`（沿路网弧长扫描）接入 `agent.js` 规划链路；新景存本机 `dyn.js` | ✅ |
| 视觉方向 | `docs/ui-preview.html`（4 屏预览）+ [.uicraft.md](../.uicraft.md) 设计契约 | ✅ |
| 小程序骨架 | 7 页面：首页 / 舆图 / 详情 / 美食 / 风物 / 我的 / 隐私说明 + 自定义 tabBar（曌/舆/朕） | ✅ |
| 页面增强 | 详情页头图/朕印气泡/坊间传闻/游园 tab；舆图分类 marker/气泡卡/时间轴/心语卡；美食页与风物页（分类筛选、食话/风物详情） | ✅ |
| 朕述音频 | `utils/voice.js`（单例播放器 + 顺序播放队列）＋ `cloudfunctions/audioUrl`（云存储临时链接，1 小时本地缓存）；`dub/` 42 份配音脚本覆盖 510 条台词 | ✅ 代码与脚本就绪，待音频文件上传云存储后真机验收 |
| 智能体规划 | `utils/agent.js`：云函数 → 直连 → 兜底，校验失败重试一次，支持微调重规划；直连解析容忍 JSON 前后说明文字（截取首个 `{}`）；兜底按错误类型区分 `llm` / `format` / `config` / `timeout`，只有真连不上才弹「模型连接失败」，输出不合规只 toast；兜底心语「模型未配置或配置有误」 | ✅ 逻辑通 |
| 云函数 | `cloudfunctions/plan`（密钥走环境变量，输出 JSON 解析重试）；`cloudfunctions/audioUrl`（批量换取云存储音频临时链接） | ⚠️ `plan` 待部署；`audioUrl` 代码就绪 |
| 坐标 | `utils/coords.js`，42 个 GCJ-02（百度 POI → BD09 → GCJ-02，天安门锚点误差 52m） | ✅ 用户抽检 <100m |
| 逻辑验证 | `docs/harness.html`（script+shim 加载 `.js`，15 项断言）＋ `tools/verify-all.js` / `verify-food-heritage.js` / `verify-dub.js` 命令行复跑 | ✅ 2026-11-29 复跑：510 条台词、135 段食话、42 份配音脚本 0 不合格 |
| 配音脚本 | `dub/` 42 个 `景点名-配音脚本.md`，覆盖 510 条「朕说」台词，正文等于 `script` 原文＋行内语气/停顿标签 | ✅ |

### 2.2 已知问题

| # | 问题 | 影响 | 处理时点 |
|---|---|---|---|
| 1 | ~~`harness.html` 仍 `fetch` `.json`~~ 已改为 script + module shim 加载 `.js` | — | ✅ 已修复 |
| 2 | ~~坐标仅 ±2km 近似~~ 已按百度 POI 转换精校 | 需按 6.2 抽检 5 处 | ✅ 已修复 |
| 3 | ~~`config.js` 空配置、LLM 未联调~~ 用户自填服务已联调，可返回真实路线 | — | ✅ 已修复 |
| 4 | 工程 `appid` 为 `wxb1b8591a47bb5428`（见 `project.config.json`）；`getLocation` 在测试号受限 | 真机定位可能不可用 | 提审前核对是否与小程序后台正式号一致 |
| 5 | ~~前端直连 LLM，密钥硬编码风险~~ 已改为云函数通道（密钥在环境变量） | 云函数未部署前仍走兜底 | ✅ 代码就绪 |
| 6 | ~~早期 139 条故事缺「朕述」台词~~ 已全部补齐，现 510/510 条均有 `script` | — | ✅ 已修复 |
| 7 | 云开发环境未购买套餐（`Please purchase a package first`），`plan` 云函数暂不可用 | `plan` 走用户自填 LLM 直连；`audioUrl` 同受影响 | 在 `config.js` 填 `amapKey` 并在小程序后台加 request 合法域名；云开发恢复后重新部署云函数 |
| 8 | 音频文件尚未上传云存储（`config.cloudFilePrefix` 已填环境前缀） | 朕述音频暂走包内 `/assets/audio/` 兜底，缺失时播放报错 | 上传 `<storyId>.mp3` 后真机验收播放与顺序连播 |

---

## 三、里程碑

### M0 数据与设计基础 — 已完成

### M1 数据层收尾 — 已完成

> 2026-11-26：M1-1 ~ M1-4 全部完成（坐标精校、美食 POI、139 条台词、验证台修复），结果见 2.1。

| 任务 | 内容 | 产出 | 验收 |
|---|---|---|---|
| M1-1 坐标精校 | 42 景点经纬度从 ±2km 近似改为米级（GCJ-02） | `utils/coords.js` | 抽查 5 个景点，地图定位偏差 < 100m |
| M1-2 美食 POI | 约 10 个代表性餐饮点（水席、汤馆、夜市）含坐标与招牌菜 | `data/food.js` | 每个 POI 有坐标、人均、营业时段 |
| M1-3 朕述台词 | 全部故事逐条生成第一人称台词，写回 `script` 字段 | 三份 stories 数据 | 全部故事 `script` 非空；口吻符合契约（口语、带八卦感） |
| M1-4 验证台修复 | 改为 `script` 标签 + module shim 加载 `.js` 数据 | `docs/harness.html` | 断言全部 OK（当前 15 项） |

**台词写作标准**（已定稿）：第一人称、口语化、带八卦感；不虚构史实；野史条目标注「坊间传闻」。

示例：
> 「薛怀义那家伙重修了这座寺，转头就自封寺主，气得御史天天参他——朕装作没看见。」

### M2 小程序骨架 — 已完成

页面与路由已通：`pages/index`、`pages/map`、`pages/spot`、`pages/mine`。

### M3 舆图与讲解页增强

> 2026-11-26：M3-1 ~ M3-5 已完成。marker 用「窟/寺/馆/址/祠」字符徽标区分类别（原生 map 限制，未用图片图标）；概览态点 marker 弹气泡卡进详情；详情页新增「游园」tab（开放/交通/看点/贴士/附近/资料来源）。

| 任务 | 内容 | 验收 |
|---|---|---|
| M3-1 marker 图标化 | 按类别（石窟/寺/博物馆/遗址）区分 marker 样式 | 42 marker 可辨类别 |
| M3-2 marker 点击 | 点 marker → 弹出的气泡卡 → 跳详情 | 概览态可进任一点位详情 |
| M3-3 详情页信息补全 | 开放时间、门票、`highlights` 列表、tips、附近景点 | 与 spots 数据字段一致 |
| M3-4 台词展示 | 有 `script` 显示气泡台词，无则降级梗概 | 切换 tab 无空白卡 |
| M3-5 野史卡样式 | `reliability=低` 用牡丹红虚线「坊间传闻」框 | 与契约 §3.3 一致 |

### M4 智能体规划（核心） — 已完成（云函数通道待部署）

> 2026-11-26：M4-1/3/4/5/6/7 代码完成；M4-2 已用用户自填 LLM 服务联调通过（真机可返回真实路线），云函数通道仍待部署；M4-6 分享卡片已实现（canvas 绘制 + 存相册 + 转发带图），待真机目检卡片观感。

| 任务 | 内容 | 验收 |
|---|---|---|
| M4-1 云函数化 | 新建 `cloudfunctions/plan/index.js`，密钥放环境变量 | 前端不再持有 apiKey |
| M4-2 LLM 联调 | 填入 OpenAI 兼容服务，跑通真实规划（云函数环境变量，或用户在「我的」自填） | 连跑 5 次，≥4 次通过 `validate()` |
| M4-3 校验与重试 | 校验失败（未知 spot_id / 时间倒挂）自动重生成 1 次 | 构造坏 JSON 能触发重试 |
| M4-4 微调重规划 | 结果页输入「少一个景点」「加个夜市」→ 带原路线重算 | 语义修改生效 |
| M4-5 规划态反馈 | 「武后正在翻阅舆图…」逐字 / 骨架屏 | 等待期有明确反馈 |
| M4-6 分享与打分 | 生成分享卡片；行程 5 星打分存本地 | 分享图可打开，打分持久化 |
| M4-7 兜底保留 | 无网/无 key → 离线简版 + 显式提示 | 断网仍可出路线 |

### M5 打磨与上线准备 — 进行中（仅剩真机与后台人工项）

> 2026-11-26：M5-1 改为本地预生成图（`miniprogram/assets/` 25 张 JPEG，共约 1.5MB，整包 1.77MB < 2MB），不再依赖文生图接口；2026-11-29 更新：M5-2 已完成（`voice.js` + `audioUrl` 云函数 + `dub/` 42 份脚本，音频文件待上传云存储）；M5-3 代码完成（JS 注入安全区变量、地图高度按窗口计算、手势开关、断网提示条、规划中按钮反馈），待 iOS/Android 真机各 1 台目检；M5-4 代码完成（首启隐私弹窗、同意前不读位置、隐私说明页、出处与可信度入口、`__usePrivacyCheck__`），后台《用户隐私保护指引》需人工提交；M5-5 提审材料见 [SUBMISSION.md](./SUBMISSION.md)，后台类目/隐私声明需人工操作。

| 任务 | 内容 | 验收 |
|---|---|---|
| M5-1 插图 | 42 景点配图（新增 19 处暂用分类封面，后续逐张替换） | 全部景点有图 |
| M5-2 音频接口 | 「朕述」朗读：`voice.js` 播放队列 + `audioUrl` 换云存储临时链接，42 份配音脚本已备 | 音频上传后按顺序连播正常 |
| M5-3 真机适配 | 安全区、tabBar、地图手势、弱网 | iOS/Android 各 1 台通过 |
| M5-4 合规 | 隐私协议、定位用途说明、内容出处页 | 首次启动弹隐私授权 |
| M5-5 提审材料 | 小程序类目、服务内容说明、截图 | 可提交审核 |

---

## 四、技术架构

```
小程序端
├─ pages/index      首页：开场白 / 天数·主题 / 规划入口 / 景点与美食列表
├─ pages/map        舆图：概览态（42 marker） / 路线态（polyline + 行程 sheet）
├─ pages/spot       详情：朕说 / 史载 / 游园 三 tab，朕述音频播放
├─ pages/food       美食：20 处餐饮点 + 食话
├─ pages/heritage   风物：25 项非遗 / 典故 / 镇馆之宝 / 民俗
├─ pages/mine       我的：收藏 / 智能体配置 / 隐私说明
├─ pages/privacy    隐私说明页
├─ components/privacy  首启隐私弹窗
├─ utils/agent.js   规划编排：组装数据卡 → 调云函数 → 校验 → 沿路补景 → 兜底
├─ utils/geo.js     坐标、haversine、网格索引
├─ utils/spatial.js 空间简报（视野终点 / 弧长投影 / 左右判定）
├─ utils/order.js   极角排序 + 2-opt / Or-opt
├─ utils/explore.js 沿真实路网弧长扫描候选点
├─ utils/path.js    高德路径规划折线（7 天缓存）+ 道路段
├─ utils/voice.js   朕述音频播放器（云存储临时链接 / CDN / 包内兜底）
├─ utils/coords.js  42 景点 GCJ-02 坐标
├─ utils/config.js  环境配置（生产环境移除密钥）
└─ data/*.js        spots / stories-* / food / heritage（module.exports）
        │
        ▼  wx.cloud.callFunction
云函数 plan（规划） / audioUrl（音频临时链接）
        └─ system prompt（含景点数据卡）→ LLM API → 返回 JSON
```

**规划返回结构**

```json
{
  "days": [{
    "stops": [{ "spot_id": "LY-001", "arrive": "08:30", "leave": "13:00",
                "note": "西山进东山出", "story_hint": "二万贯脂粉钱" }],
    "legs":  [{ "from": "起点", "to": "LY-001", "mode": "打车", "min": 20 }]
  }],
  "wzt_message": "武则天口吻的行程寄语",
  "offline": false
}
```

**规划约束（写入 prompt）**：以用户位置为起点聚类；遵守开放时间；避开闭馆日；每日 3–4 个主景点；只能使用数据卡内 `spot_id`。

---

## 五、数据规格

| 文件 | 结构 | 规模 |
|---|---|---|
| `data/spots.js` | `{ meta, spots[] }`；单景点含 `id/name/category/district/era/must_see/summary/history/highlights/visit{ticket,hours,suggested_duration,transport}/tips/nearby/sources` | 42 |
| `data/stories-wzt.js` | `{ meta, spots[{id,name,relation,story_count,stories[]}] }` | 7 景点 / 37 条 |
| `data/stories-general.js` | 同上 | 覆盖 23 处核心景点 / 102 条 |
| `data/stories-extra*.js` | 同上（补充卷） | 39 景点 / 371 条 |
| `data/food.js` | `{ meta, foods[] }`；单店含 `type/cuisine/coords/near/avg_price/hours/dishes/highlights/tips/sources/stories[]` | 20 处 / 50 段本店食话 |
| `data/food-stories.js` | 同类食话卷（水席/汤馆/面食/夜市/小吃） | 5 类 / 60 段 |
| `data/heritage.js` | `{ meta, items[] }`；单项含 `id/category/title/subtitle/era/level/summary/detail/quote/quote_source/tags/related/script` | 25 项 |
| 故事字段 | `id/title/source_type/reliability/date/theme/summary/detail/quote/quote_source/tags` ＋ `script` | 510 条 |

可信度分级：`高`（正史直证）/`中高`/`中`/`低`（民间传说、小说演绎）。界面按级别着色（青玉/鎏金/牡丹红）。

---

## 六、验收清单

### 6.1 浏览器验证台（`docs/harness.html`）

- [x] 42 景点加载、字段契约完整（`visit.ticket` 等）
- [x] 武则天卷 37 条、通史卷 102 条、掌故补卷 371 条（每景点 ≥12 段）
- [x] coords.js 覆盖全部景点
- [x] 每景点至少关联一卷故事
- [x] 兜底规划通过 `validate()`
- [x] 页面流转：首页 → 详情三 tab → 规划 → 地图（模拟器已验证，含收藏/打分/美食/风物）
- [x] 0 项 FAIL（15 项断言）
- [x] 命令行复跑：`node tools/verify-all.js`（510 条 0 不合格）、`verify-food-heritage.js`（135 段 0 不合格）、`verify-dub.js`（42/42 份通过）

### 6.2 微信开发者工具（需人工执行）

- [ ] 导入 `f:\Code\tutor-agent`，编译无报错，无 WXSS 告警
- [ ] 首页渲染：hero / chips 切换 / 42 景点列表 / 美食与风物入口
- [ ] 详情页：朕说与史载切换正常，引文与出处显示正确
- [ ] 舆图：`<map>` 正常渲染，概览 42 marker，规划后显示站点连线与行程 sheet
- [ ] 美食页：20 处餐饮点分类筛选、食话展开
- [ ] 风物页：25 项分类筛选、详情与出处
- [ ] 朕述音频：点击播放、暂停/续播、播完自动接下一段
- [ ] 授权定位：允许 → 规划带起点；拒绝 → 走兜底并提示
- [ ] 断网状态 → 离线简版规划提示
- [ ] 配置 LLM 后：真实规划返回、站点名补全、`wzt_message` 正常
- [ ] tabBar 三个页面切换无白屏

---

## 七、风险与依赖

| 风险 | 说明 | 应对 |
|---|---|---|
| LLM 幻觉 | 返回不存在景点或时间倒挂 | 本地 `validate()` + 重试 1 次 + 兜底 |
| 密钥泄露 | 云函数环境变量保管 LLM key；用户自填配置只存本机 | 前端 `config.js` 不落真实密钥（复制 `config.local.example.js`） |
| 测试号限制 | `touristappid` 定位/地图能力受限 | 使用正式 appid；开发期用模拟定位 |
| 坐标误差 | LY-024 之后部分点位为百米级近似 | `coordConf` 标记低置信度时不承诺绕路时间 |
| 史料准确性 | 通史卷部分引文为「概括」口径 | 已有 `quote_source` 标注；抽检 11 条待复核清单 |
| 内容合规 | 涉及历史人物与宗教内容 | 每条标注出处与可信度；野史显式区分 |
| 音频可用性 | 云存储临时链接依赖 `audioUrl` 云函数 | 链接本地缓存 1 小时；失败退回包内 `/assets/audio/` |

**外部依赖**：①微信小程序账号（正式 appid）；②LLM 服务（OpenAI 兼容：豆包/DeepSeek/通义任一）；③云开发环境（`plan` / `audioUrl` 云函数与音频存储）；④高德 Web 服务 key（路线折线与沿路扫描）；⑤TTS 产出的 510 段音频文件（配音脚本见 `dub/`）。

---

## 八、执行顺序建议

```
M1-4 验证台修复 ──┐
M1-1 坐标精校   ──┼─→ M1-3 台词批量生成 ─→ M3 讲解页增强 ─→ M4 智能规划 ─→ M5 打磨上线
M1-2 美食 POI   ──┘
```

先修验证台（低门槛、恢复回归能力），再补数据，最后做 M4 真实联调。
