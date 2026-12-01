/**
 * ============================================================
 * config.js —— 全局配置开关（密钥、渠道、资源地址的「总配电盘」）
 * ============================================================
 *
 * 【这个文件是干什么的？】
 * 项目里所有「可能因环境不同而改变」的值都集中写在这一个文件：
 * 用不用云开发、云环境 ID 是什么、高德 key 在哪、大模型音频从哪加载……
 * 其他模块只需要 `const config = require("./config")` 然后读
 * config.xxx，想改配置只改这一处，不用满项目找代码。
 *
 * 关于调用大模型（LLM）的三条通道，优先级从高到低：
 *   ① 用户在「我的 → 智能体配置」页自填的服务（密钥只存本机缓存）
 *   ② 开发者在本文件（经 config.local.js）配的本地直连（仅调试用）
 *   ③ 云函数 plan（密钥存在云端环境变量里，最安全，正式发布走这条）
 *
 * 【关键概念】
 *  - 云开发：微信官方提供的「免运维后端」，可以跑云函数（一段部署在
 *    服务器上的 js）。大模型密钥放在云函数环境变量里，小程序包里
 *    就没有密钥，别人反编译也偷不走。
 *  - try/catch + require：require 一个不存在的文件会抛「模块找不到」
 *    异常，用 try 包住就能实现「文件存在就加载、不存在就用默认值」。
 *  - wx.getStorageSync：小程序的本地缓存读取 API（同步），数据存在
 *    用户手机里，卸载小程序才清空。用户自填配置就存在这里。
 *
 * 【谁在用？】（grep 确认）
 *  - app.js：冷启动时读 useCloud / cloudEnv 初始化云开发
 *  - utils/agent.js：决定走哪条 LLM 通道、调 hasLLM() 判断能否联网规划
 *  - utils/path.js：读 amapKey 请求高德路径规划
 *  - utils/voice.js / utils/explore.js：音频地址前缀、高德 key 等
 *  - pages/index/index.js：规划前检查模型是否已配置
 */

// 环境配置。生产环境请把 LLM 调用放在云函数里（cloudfunctions/plan），前端不持有密钥。
// 用户也可在「我的 → 智能体配置」填写自己的 LLM 服务，密钥只存本机。
// 公开仓库不提交真实密钥：复制 config.local.example.js 为 config.local.js 再填。

// ========== 1. 本地密钥文件的加载 ==========

// 用户在设置页自填配置的缓存 key（「我的 → 智能体配置」页写入的就是它，
// 下面 userConfig() 函数按这个 key 读回来）。
const USER_KEY = "llm_config";

const TTS_KEY = "tts_config"; // 用户自填的语音合成配置 { apiKey, voiceId? }

// 尝试加载开发者本地的密钥文件 config.local.js（由模板复制而来）。
let local = {};
try {
  // 文件存在 → 拿到里面填好的密钥对象；|| {} 是防它导出 null 的保险写法。
  local = require("./config.local") || {};
} catch (e) {
  // 文件不存在（刚克隆仓库还没复制模板）会抛错 —— 这是预期内的情况，
  // 直接忽略，local 保持空对象，下面所有 `local.xxx || ""` 都会落到空串。
  local = {};
}

// ========== 2. 导出：各项配置开关 ==========

module.exports = {
  // 云函数优先：开通云开发后，密钥配置在云函数环境变量（LLM_BASE_URL / LLM_API_KEY / LLM_MODEL）
  useCloud: true,
  cloudEnv: "cloud1-d3gy6cv0j54807325", // 云开发环境 id（app.js 初始化 wx.cloud 时用）

  // 以下仅本地直连调试用，留空即跳过
  baseUrl: local.llmBaseUrl || "", // 如 https://ark.cn-beijing.volces.com/api/v3
  apiKey: local.llmApiKey || "",   // 大模型服务的 API 密钥（写在 HTTP 请求头里）
  model: local.llmModel || "",   // 如 doubao-1-5-pro-32k / deepseek-chat
  timeout: 20000,                // 网络请求默认超时（毫秒），防止请求无限挂起

  // 高德「Web服务」key：用于舆图路线折线（步行/驾车路径规划）。
  // 注意：客户端 key 会随小程序包发布，请在高德控制台设置每日调用量上限。
  amapKey: local.amapKey || "",

  // 朕述音频目录前缀。留空 = 小程序包内 /assets/audio/；
  // 正式发布请把音频放到云存储/CDN，这里填前缀，如 https://cdn.example.com/wzt/
  audioBase: "",

  // 朕述音频·云开发存储：填 fileID 前缀（形如 cloud://环境id.bucket-id/），
  // 留空则退回包内 /assets/audio/ 或上方 audioBase。
  cloudFilePrefix: "cloud://cloud1-d3gy6cv0j54807325.636c-cloud1-d3gy6cv0j54807325-1543871741/",

  // 沿路新景音频生成（阿里云百炼 CosyVoice）：密钥由用户在「我的 → 语音合成」自填。
  // v3.5-flash 不支持系统音色，voice 需填复刻/设计出的音色 ID（utils/tts.js 自动复刻）。
  ttsModel: "cosyvoice-v3.5-flash",
  ttsUrl: "https://dashscope.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer",
  ttsCloneUrl: "https://dashscope.aliyuncs.com/api/v1/services/audio/tts/customization",
  ttsVoicePrefix: "wzt" // 复刻音色名前缀，只允许数字/字母，≤10 字符
};

// ========== 3. 导出：查询配置的辅助函数 ==========

/**
 * userConfig() —— 读取「用户自填」的大模型配置
 * 干什么：从小程序本地缓存里取出用户在设置页填的 baseUrl/apiKey/model。
 * 什么时候被调用：utils/agent.js 每次决定走哪条 LLM 通道前都会调它；
 *                 设置页保存后也会调它来确认是否生效。
 * 参数：无。
 * 返回：配置齐全（三项都非空）→ 返回 { baseUrl, apiKey, model } 对象；
 *       任何一项缺失 → 返回 null（视为「用户没配置」）。
 */
module.exports.userConfig = function () {
  const c = wx.getStorageSync(USER_KEY) || {}; // 没存过会返回空字符串，|| {} 兜底成对象
  if (c.baseUrl && c.apiKey && c.model) return c; // 三项齐全才算有效，缺一样都没法发请求
  return null;
};

/**
 * hasLLM() —— 判断「当前是否具备调用大模型的条件」
 * 干什么：三条通道（用户自填 / 开发者直连 / 云开发环境）只要有任意一条
 *         配置完整，就返回 true。
 * 什么时候被调用：utils/agent.js 的 enrichRoute() 沿路补景前检查；
 *                 首页也可以在按钮置灰逻辑里用它预判。
 * 参数：无。
 * 返回：true = 可以联网规划；false = 只能走离线兜底算法。
 */
module.exports.hasLLM = function () {
  if (module.exports.userConfig()) return true;
  if (module.exports.baseUrl && module.exports.apiKey && module.exports.model) return true;
  if (module.exports.useCloud && module.exports.cloudEnv) return true;
  return false;
};

// 读取用户自填的语音合成配置；没填 apiKey 返回 null（调用方据此引导用户去填）
module.exports.ttsConfig = function () {
  const c = wx.getStorageSync(TTS_KEY) || {};
  if (c.apiKey) return { apiKey: c.apiKey, voiceId: c.voiceId || "" };
  return null;
};

// 能否生成朕述音频：填了百炼密钥即可
module.exports.hasTTS = function () {
  return !!module.exports.ttsConfig();
};
