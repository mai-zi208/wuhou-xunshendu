/**
 * config.local.example.js —— 本地密钥配置模板：复制本文件为 config.local.js 并填值（config.js 启动时自动读取）。
 * config.local.js 已加入 .gitignore，切勿提交公开仓库；文件不存在时 config.js 静默跳过、退回默认值。
 */

module.exports = {
  // 高德「Web服务」key：https://console.amap.com/dev/key/app 申请，用于舆图路线折线
  amapKey: "",

  // 可选：本地直连 LLM 仅开发调试用；生产请把密钥放云函数环境变量
  llmBaseUrl: "",
  llmApiKey: "",
  llmModel: ""
};
