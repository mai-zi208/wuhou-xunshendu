# 武后巡神都

> 以武则天第一人称讲述洛阳的微信小程序：42 处景点、510 段掌故、20 处美食、25 项风物，并由智能体按用户实时位置当场规划游览路线。

[![Platform](https://img.shields.io/badge/platform-WeChat%20Mini%20Program-07C160?logo=wechat&logoColor=white)](#)
[![Package](https://img.shields.io/badge/package-1.92%20MB-4d6b5c)](#)
[![Stories](https://img.shields.io/badge/stories-510-a3324f)](#)
[![Stack](https://img.shields.io/badge/stack-native%20WXML%20%2F%20WXSS%20%2F%20JS-b8862b)](#)
[![License](https://img.shields.io/badge/license-Unlicensed-lightgrey)](#许可证)

原生微信小程序，无构建工具、无 npm 依赖。景点讲解采用「朕说 / 史载」双视角，每条故事标注出处与可信度；路线不预设，由大模型结合坐标、开放时间与故事亮点实时生成，模型不可用时自动降级为离线简版路线。

---

## 目录

- [功能特性](#功能特性)
- [界面预览](#界面预览)
- [技术栈](#技术栈)
- [快速开始](#快速开始)
- [目录结构](#目录结构)
- [数据说明](#数据说明)
- [校验与脚本](#校验与脚本)
- [文档](#文档)
- [已知限制](#已知限制)
- [贡献指南](#贡献指南)
- [许可证](#许可证)
- [免责声明](#免责声明)

---

## 功能特性

- **双视角讲解**：同一景点可切换「朕说」（第一人称口述）与「史载」（史料梗概），附引文、出处与可信度分级；野史以「坊间传闻」样式显式区分。
- **智能行程规划**：按当前位置、天数与主题生成路线，遵守开放时间、每日 3–4 站；校验失败自动重试，支持「少一个景点」式微调。
- **沿路补景**：沿真实路网扫描路线两侧，发现候选景点后检索并生成掌故，存入本机。
- **朕述语音**：基于自家配音脚本的 TTS 音频，单例播放器 + 顺序连播，支持云存储 / CDN / 包内三种取源。
- **舆图**：42 个分类 marker、气泡卡、路线折线（高德路径规划，7 天缓存）、时间轴与行程分享卡片。
- **美食与风物**：20 处餐饮点（水席 / 汤馆 / 面食 / 夜市 / 小吃）与 25 项洛阳风物，均含出处与讲解词。
- **离线可用**：无网络、未配置模型或未部署云函数时，走离线简版规划并显式提示。
- **合规就绪**：首启隐私弹窗、同意前不读位置、隐私说明页、内容出处入口。

## 界面预览

仓库内提供可直接打开的静态预览与验证台（无需启动服务）：

| 入口 | 说明 |
|---|---|
| [docs/ui-preview.html](docs/ui-preview.html) | 初版四屏 UI 预览（首页 / 详情 / 舆图 / 行程） |
| [docs/harness.html](docs/harness.html) | 浏览器逻辑验证台，15 项数据与规划断言 |
| [.uicraft.md](.uicraft.md) | 视觉契约：配色、字形、组件与文案语气 |

> 实际界面以微信开发者工具 / 真机运行为准。

## 技术栈

| 层 | 选型 |
|---|---|
| 客户端 | 微信小程序原生框架（WXML / WXSS / JS），自定义 tabBar，基础库 3.5.0+ |
| 地图与路线 | 微信 `<map>`、高德 Web 服务（步行 / 驾车路径规划） |
| 智能体 | OpenAI 兼容 LLM（豆包 / DeepSeek / 通义等），云函数优先，本机直连兜底 |
| 云端 | 微信云开发：`plan`（规划）、`audioUrl`（音频临时链接）、云存储 |
| 数据 | 本地 CommonJS 数据卷，无数据库依赖 |

## 快速开始

### 环境要求

- 微信开发者工具（稳定版）
- 小程序 AppID：仓库内为 `wxb1b8591a47bb5428`，请替换为你自己的正式 AppID；测试号会限制定位与地图能力
- 可选：已开通的微信云开发环境、高德 Web 服务 key、OpenAI 兼容模型服务

### 导入项目

```bash
git clone <repo-url> tutor-agent
```

1. 打开微信开发者工具 →「导入项目」，目录选择仓库根目录（`project.config.json` 所在处）。
2. 填入自己的 AppID，编译运行。无需 `npm install`，无需构建。
3. 不配置任何密钥也可运行：规划会自动走离线简版。

### 配置

**高德 key（路线折线与沿路扫描需要）**

```bash
# Windows PowerShell
Copy-Item miniprogram/utils/config.local.example.js miniprogram/utils/config.local.js
```

```js
// miniprogram/utils/config.local.js（已被 .gitignore 忽略）
module.exports = {
  amapKey: "你的高德 Web 服务 key",
  llmBaseUrl: "",  // 可选：本地直连 LLM 调试
  llmApiKey: "",
  llmModel: ""
};
```

并在小程序后台将 `https://restapi.amap.com` 加入 request 合法域名。

**大模型服务（三选一）**

| 方式 | 做法 | 适用 |
|---|---|---|
| 云函数 | 为 `plan` 配置环境变量 `LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL` | 生产推荐，密钥不出云端 |
| 用户自填 | 小程序「我的 → 智能体配置」填写，仅存本机 Storage | 体验与自测 |
| 不配置 | 使用离线简版规划并提示 | 演示 / 断网 |

**朕述音频（可选）**

音频按 `<storyId>.mp3` 命名，上传至云存储 `audio/` 目录，并把 `miniprogram/utils/config.js` 的 `cloudFilePrefix` 填为环境 fileID 前缀；也可改用 CDN（`audioBase`）或包内 `/assets/audio/` 调试。配音文本见 [dub/](dub/)。

### 云函数部署（可选）

仓库不自动部署。需要云端规划时：

1. 微信开发者工具中右键 `cloudfunctions/plan`、`cloudfunctions/audioUrl` →「上传并部署：云端安装依赖」。
2. 确认 `miniprogram/utils/config.js` 的 `cloudEnv` 与云开发环境一致。
3. 未部署时前端会自动退回本机直连或离线兜底。

## 目录结构

```
tutor-agent/
├─ miniprogram/               小程序源码（miniprogramRoot）
│  ├─ pages/                  7 个页面：index / map / spot / food / heritage / mine / privacy
│  ├─ components/privacy/     首启隐私弹窗
│  ├─ custom-tab-bar/         自定义 tabBar（首页 / 舆图 / 我的）
│  ├─ data/                   景点、故事三卷、美食、食话、风物数据
│  ├─ utils/                  规划、空间算法、音频、图片、收藏等模块
│  └─ assets/                 压缩后配图、地图图标、美食与风物图
├─ cloudfunctions/
│  ├─ plan/                   行程规划云函数
│  └─ audioUrl/               批量换取云存储音频临时链接
├─ tools/                     校验、配音脚本生成、空间 POC 脚本
├─ dub/                       42 份「景点-配音脚本.md」，供 TTS 或人工配音
├─ docs/                      开发计划、提审材料、算法设计、验证台与 UI 预览
├─ assets-src/                压缩前原图备份（不参与打包）
├─ project.config.json        微信开发者工具项目配置
└─ .uicraft.md                视觉设计契约
```

## 数据说明

| 文件 | 内容 | 规模 |
|---|---|---|
| `miniprogram/data/spots.js` | 景点：`id/name/category/district/era/must_see/summary/history/highlights/visit/tips/nearby/sources` | 42 处 |
| `miniprogram/data/stories-wzt.js` | 武则天卷故事（含 `script` 第一人称台词） | 7 景点 / 37 条 |
| `miniprogram/data/stories-general.js` | 通史卷故事 | 23 景点 / 102 条 |
| `miniprogram/data/stories-extra*.js` | 掌故补卷，补齐至每景点 ≥12 段 | 39 景点 / 371 条 |
| `miniprogram/data/food.js` | 美食 POI：坐标、人均、时段、招牌、渊源、本店食话 | 20 处 / 50 段 |
| `miniprogram/data/food-stories.js` | 同类食话卷（水席 / 汤馆 / 面食 / 夜市 / 小吃） | 5 类 / 60 段 |
| `miniprogram/data/heritage.js` | 洛阳风物志（每条含 `script`） | 25 项 |

- 故事字段：`source_type / reliability / date / theme / summary / detail / quote / quote_source / tags / script`
- 可信度分级：`高 / 中高 / 中 / 低`；低可信度（民间传说、小说演绎）以「坊间传闻」呈现
- 台词写作标准：第一人称、口语化、带八卦感；不虚构史实；正文与 `script` 逐字一致，行内仅允许白名单语气标签（`[whisper]`、`[chuckles]`、`[short pause]` 等）

## 校验与脚本

```bash
# 510 条台词：字数区间与残留标签
node tools/verify-all.js

# 美食 / 风物 script
node tools/verify-food-heritage.js

# 42 份配音稿与 script 逐字一致、标签合规
node tools/verify-dub.js

# 美食 / 风物配音稿
node tools/verify-dub-fh.js
```

| 脚本 | 用途 |
|---|---|
| `tools/dump-spot.js <spotId>` | 打印单个景点的完整数据 |
| `tools/apply-scripts.js <data.js> <map.json>` | 把批量生成的台词写回数据文件 |
| `tools/build-dub.js <spotId> <tags.json>` | 生成单景点配音脚本 |
| `tools/build-dub-food.js <tags.json>` / `build-dub-heritage.js <tags.json>` | 生成美食 / 风物配音脚本 |
| `tools/rebuild-dub.js` | 批量重建 `dub/` |
| `tools/spatial-poc.js` | 空间简报 POC：给定起点与预算，输出简报与示意图 |

> `build-*` / `apply-scripts` 的输入 JSON 为一次性中间产物，不在仓库内；重新生成时需先产出对应 tags 文件。

## 文档

| 文档 | 内容 |
|---|---|
| [docs/DEV-PLAN.md](docs/DEV-PLAN.md) | 开发计划、当前状态、里程碑、验收清单、风险 |
| [docs/SUBMISSION.md](docs/SUBMISSION.md) | 提审材料：类目、服务说明、隐私声明、截图清单、自检表 |
| [docs/route-algorithm-design.md](docs/route-algorithm-design.md) | 路线算法设计（空间感知 / 排序 / 沿线扫描 / 选点 / 内容生成）与实施进度 |
| [docs/harness.html](docs/harness.html) | 浏览器逻辑验证台 |
| [docs/ui-preview.html](docs/ui-preview.html) | 初版四屏 UI 预览 |
| [.uicraft.md](.uicraft.md) | 视觉契约：配色、字体、组件与文案语气 |
| [dub/](dub/) | 42 份景点配音脚本 |

## 已知限制

- `plan` 云函数依赖云开发套餐；当前环境未购买套餐时不可用，前端退回直连或离线兜底。
- 510 段音频尚未上传云存储，朕述播放需先完成音频配置。
- `LY-024` 之后部分景点坐标为百米级近似；新增景点与 19 处景点暂无专属插图，使用分类封面。
- 真机适配（安全区、地图手势、弱网）以及后台隐私指引、类目选择仍需人工完成，见 [docs/DEV-PLAN.md](docs/DEV-PLAN.md) §6.2 与 [docs/SUBMISSION.md](docs/SUBMISSION.md)。
- 路线算法未全部落地：选点打分（`select.js`）、静态图（`glance.js`）、回放验收（`tools/replay.js`）未实现，详见 [docs/route-algorithm-design.md](docs/route-algorithm-design.md) §8。

## 贡献指南

欢迎提交 Issue 与 Pull Request。

1. Fork 本仓库并从 `main` 切出功能分支。
2. 修改数据卷后，至少运行 `node tools/verify-all.js` 与 `node tools/verify-food-heritage.js`。
3. 修改配音脚本后运行 `node tools/verify-dub.js` / `verify-dub-fh.js`。
4. 提交信息建议采用 `feat: / fix: / docs: / refactor:` 前缀，PR 中说明改动范围与验证结果。
5. 不要提交 `miniprogram/utils/config.local.js`、真实密钥、云开发环境凭据与 `tools/tmp/` 产物。

## 许可证

本仓库暂未声明开源许可证。在补充 `LICENSE` 文件前，默认保留所有权利；如需开源，请先选择合适的许可证（如 MIT / Apache-2.0）并提交。

## 免责声明

景点、美食、风物内容依据公开史料与官方资料整理，每条标注出处与可信度；第一人称「朕说」为演绎表达，不作为史实传播。配图为项目预生成的风格化插画，非实景照片；音频由本项目剧本经语音合成生成。涉及宗教场所仅作历史文化介绍，不含宗教活动组织、募捐或法物销售。门票、开放时间等信息以景区或场馆官方公告为准。
