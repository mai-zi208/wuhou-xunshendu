// 环境配置。生产环境请把 LLM 调用放在云函数里（cloudfunctions/plan），前端不持有密钥。
// 用户也可在「我的 → 智能体配置」填写自己的 LLM 服务，密钥只存本机。
// 公开仓库不提交真实密钥：复制 config.local.example.js 为 config.local.js 再填。
const USER_KEY = "llm_config";

let local = {};
try {
  local = require("./config.local") || {};
} catch (e) {
  local = {};
}

module.exports = {
  // 云函数优先：开通云开发后，密钥配置在云函数环境变量（LLM_BASE_URL / LLM_API_KEY / LLM_MODEL）
  useCloud: true,
  cloudEnv: "cloud1-d3gy6cv0j54807325", // 云开发环境 id

  // 以下仅本地直连调试用，留空即跳过
  baseUrl: local.llmBaseUrl || "", // 如 https://ark.cn-beijing.volces.com/api/v3
  apiKey: local.llmApiKey || "",
  model: local.llmModel || "",   // 如 doubao-1-5-pro-32k / deepseek-chat
  timeout: 20000,

  // 高德「Web服务」key：用于舆图路线折线（步行/驾车路径规划）。
  // 注意：客户端 key 会随小程序包发布，请在高德控制台设置每日调用量上限。
  amapKey: local.amapKey || "",

  // 朕述音频目录前缀。留空 = 小程序包内 /assets/audio/；
  // 正式发布请把音频放到云存储/CDN，这里填前缀，如 https://cdn.example.com/wzt/
  audioBase: "",

  // 朕述音频·云开发存储：填 fileID 前缀（形如 cloud://环境id.bucket-id/），
  // 留空则退回包内 /assets/audio/ 或上方 audioBase。
  cloudFilePrefix: "cloud://cloud1-d3gy6cv0j54807325.636c-cloud1-d3gy6cv0j54807325-1543871741/"
};

// 用户自填配置：三项齐全才视为有效
module.exports.userConfig = function () {
  const c = wx.getStorageSync(USER_KEY) || {};
  if (c.baseUrl && c.apiKey && c.model) return c;
  return null;
};

// 是否具备可用的模型配置：用户自填 / 开发者直连 / 已指定云开发环境
module.exports.hasLLM = function () {
  if (module.exports.userConfig()) return true;
  if (module.exports.baseUrl && module.exports.apiKey && module.exports.model) return true;
  if (module.exports.useCloud && module.exports.cloudEnv) return true;
  return false;
};
