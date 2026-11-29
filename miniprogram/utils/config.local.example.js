// 复制本文件为 config.local.js，再填入本地密钥。
// config.local.js 已加入 .gitignore，不要提交到公开仓库。
module.exports = {
  // 高德「Web服务」key：https://console.amap.com/dev/key/app
  amapKey: "",

  // 可选：本地直连 LLM 调试；生产建议走云函数
  llmBaseUrl: "",
  llmApiKey: "",
  llmModel: ""
};
