/**
 * config.js —— 全局配置开关（密钥、渠道、资源地址），其他模块只 require 本文件读 config.xxx。
 * LLM 三通道优先级：用户自填（本机缓存）> 本地直连 config.local.js（仅调试）> 云函数 plan（密钥在云端环境变量）。
 * 密钥只存本机，公开仓库不提交真实密钥：复制 config.local.example.js 为 config.local.js 再填。
 * cosyvoice-v3.5-flash 不支持系统音色，voice 需填复刻/设计出的音色 ID。
 */

const USER_KEY = "llm_config";

const TTS_KEY = "tts_config";

let local = {};
try {
  local = require("./config.local") || {};
} catch (e) {
  local = {};
}

module.exports = {
  useCloud: true,
  cloudEnv: "cloud1-d3gy6cv0j54807325",

  baseUrl: local.llmBaseUrl || "",
  apiKey: local.llmApiKey || "",
  model: local.llmModel || "",
  timeout: 20000,

  // 高德「Web服务」key 会随小程序包发布，请在高德控制台设每日调用量上限
  amapKey: local.amapKey || "",

  // 路径规划云函数名：正式通道，key 在云端环境变量 AMAP_KEY，包里不含密钥。
  // 云函数不可用时自动退回上面的 amapKey 本地直连（仅开发调试）。
  routeFnName: "route",

  audioBase: "",

  cloudFilePrefix: "cloud://cloud1-d3gy6cv0j54807325.636c-cloud1-d3gy6cv0j54807325-1543871741/",

  ttsModel: "cosyvoice-v3.5-flash",
  ttsUrl: "https://dashscope.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer",
  ttsCloneUrl: "https://dashscope.aliyuncs.com/api/v1/services/audio/tts/customization",
  // 复刻音色名前缀，百炼只允许数字/字母且 ≤10 字符
  ttsVoicePrefix: "wzt"
};

module.exports.userConfig = function () {
  const c = wx.getStorageSync(USER_KEY) || {};
  if (c.baseUrl && c.apiKey && c.model) return c;
  return null;
};

module.exports.hasLLM = function () {
  if (module.exports.userConfig()) return true;
  if (module.exports.baseUrl && module.exports.apiKey && module.exports.model) return true;
  if (module.exports.useCloud && module.exports.cloudEnv) return true;
  return false;
};

module.exports.ttsConfig = function () {
  const c = wx.getStorageSync(TTS_KEY) || {};
  if (c.apiKey) return { apiKey: c.apiKey, voiceId: c.voiceId || "" };
  return null;
};

module.exports.hasTTS = function () {
  return !!module.exports.ttsConfig();
};
