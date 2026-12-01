/**
 * ============================================================
 * config.local.example.js —— 本地密钥配置「填空模板」（示例文件）
 * ============================================================
 *
 * 【这个文件是干什么的？】
 * 本文件不会被代码直接运行，它是一个「模板」：你把整个文件复制一份、
 * 改名为 config.local.js，再把里面各字段填上自己的真实密钥即可。
 * utils/config.js 启动时会尝试 require("./config.local")，
 * 读到你填的值；如果还没复制（文件不存在），config.js 会静默跳过，
 * 所有配置退回默认值，小程序照常能跑（只是用不了需要密钥的功能）。
 *
 * 【为什么要「模板 + 真实文件分离」这么麻烦？】
 * 密钥（高德 key、大模型 API key）相当于你的「付费账号密码」，
 * 一旦提交到公开仓库，任何人都能拿去刷接口、产生账单。
 * 所以仓库里只提交这份「值全为空」的示例文件，真正的 config.local.js
 * 已写进 .gitignore（git 提交时会自动忽略它），永远不会被上传。
 *
 * 【关键概念】
 *  - module.exports：CommonJS 模块的「导出」语法。把对象挂到
 *    module.exports 上，别的文件 require 这个文件时就能拿到它。
 *
 * 【谁在用？】
 *  - 不被任何代码 require；它复制出的 config.local.js 由
 *    utils/config.js 第 8 行读取（详见 config.js 的注释）。
 */

// 复制本文件为 config.local.js，再填入本地密钥。
// config.local.js 已加入 .gitignore，不要提交到公开仓库。
module.exports = {
  // 高德「Web服务」key：https://console.amap.com/dev/key/app
  // 用途：舆图页的步行/驾车路线折线（utils/path.js 调用高德路径规划接口）。
  // 申请后把引号里换成你的 key 字符串，例如 amapKey: "abcd1234..."。
  amapKey: "",

  // 可选：本地直连 LLM 调试；生产建议走云函数
  // 下面三项是让小程序「绕过云函数、直接请求大模型服务」用的，
  // 仅在自己电脑上开发调试时填写；正式发布请把密钥放到云函数环境变量里。
  llmBaseUrl: "",  // 服务地址，如 https://ark.cn-beijing.volces.com/api/v3
  llmApiKey: "",   // 该服务的 API 密钥（Bearer Token）
  llmModel: ""     // 模型名，如 doubao-1-5-pro-32k / deepseek-chat
};
