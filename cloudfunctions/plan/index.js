/**
 * ============================================================
 * index.js（云函数 plan）—— 在云端调用大模型生成旅游路线规划
 * ============================================================
 *
 * 【这个文件是干什么的？】
 * 用户在小程序里输入「我想玩一天，喜欢历史古迹」之类的偏好后，
 * 小程序需要一个 AI 大模型来生成合理的游览路线。
 * 但大模型的 API 密钥（API Key）绝对不能放在小程序前端代码里——
 * 否则任何人反编译小程序就能偷走密钥、盗用你的账号消费。
 * 所以把「调用大模型」这件事放到微信云开发的「云函数」里执行：
 *   小程序 → wx.cloud.callFunction({name:"plan"}) → 云函数 → HTTP 请求大模型 → 返回结果
 * 密钥只存在于云函数的环境变量中，客户端完全看不到。
 *
 * 【关键概念：云函数 exports.main 入口】
 * 每个云函数都必须导出一个名为 main 的函数：exports.main = async (event, context) => {...}
 * 当小程序调用 wx.cloud.callFunction({ name: "plan", data: {...} }) 时，
 * 微信服务器会执行这个 main 函数：
 *   - event：小程序传来的 data 参数（一个普通 JS 对象）
 *   - context：调用上下文（含 OPENID 等身份信息，本文件没用到）
 *   - 返回值（return 的对象）会作为 callFunction 的 res.result 返回给小程序
 *
 * 【关键概念：为什么密钥要放云端环境变量？】
 * process.env.LLM_API_KEY 读取的是在「云开发控制台」里配置的环境变量，
 * 它只存在于云端服务器的运行时内存中，不会出现在小程序包、
 * 网络请求、或任何客户端代码里，从根本上杜绝密钥泄露。
 *
 * 【环境变量说明】
 * 需要在云开发控制台为 plan 函数配置以下环境变量：
 *   LLM_BASE_URL  —— 大模型 API 的基础地址（如 https://ark.cn-beijing.volces.com/api/v3）
 *   LLM_API_KEY   —— 大模型服务的鉴权密钥（Bearer Token）
 *   LLM_MODEL     —— 使用的模型名称/ID
 *
 * 【谁在用？】
 * 由小程序端的 utils/agent.js 通过 wx.cloud.callFunction({ name: "plan", data: {...} })
 * 调用，用于「智能路线规划」和「沿路新景点推荐」等 AI 功能。
 */

// wx-server-sdk 是微信云开发的 Node.js SDK，
// 提供 cloud.init()、cloud.getWXContext() 等云端专用 API。
// 这个包在云函数运行时由微信服务器自动安装，不需要本地 npm install。
const cloud = require("wx-server-sdk");

// Node.js 内置的 https / http 模块，用于发起网络请求。
// 这里不用 axios 等第三方库，是为了减少云函数的依赖和冷启动时间。
const https = require("https");
const http = require("http");

// Node.js 内置的 URL 解析器，用来把字符串 URL 拆成 hostname、path 等部分。
const { URL } = require("url");

// cloud.init() 初始化云开发 SDK。
// DYNAMIC_CURRENT_ENV 是一个常量，表示「自动使用当前云函数所在的环境」，
// 这样不用硬编码云环境 ID，部署到哪个环境就用哪个。
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

// ==========================================================
// 从环境变量读取大模型配置（部署时在云开发控制台设置）
// ==========================================================
// process.env 是 Node.js 读取环境变量的标准方式。
// 如果某个变量没配置，这里用空字符串兜底，后面 main 函数会检查并报错。
const BASE = process.env.LLM_BASE_URL || "";   // API 基础地址，如 https://ark.cn-beijing.volces.com/api/v3
const KEY = process.env.LLM_API_KEY || "";      // 鉴权密钥（Bearer Token 后面的那串）
const MODEL = process.env.LLM_MODEL || "";      // 模型 ID，如 doubao-pro-32k
const TIMEOUT = 45000;                          // HTTP 请求超时时间：45 秒（大模型响应可能较慢）

// ==========================================================
// callLLM：向大模型发送一次 HTTP POST 请求，返回回复文本
// ==========================================================
// 干什么：把对话消息（messages）发给 OpenAI 兼容的 /chat/completions 接口，
//         等待模型返回文本。
// 什么时候被触发：被 exports.main 调用，每次规划请求最多调用 2 次（重试）。
// 参数：
//   messages    —— 对话消息数组，格式 [{role:"system",content:"..."}, {role:"user",content:"..."}]
//   maxTokens   —— 模型回复的最大 token 数（0 表示不限制，由服务端默认值决定）
//   temperature —— 生成随机性（0 = 确定性高，1 = 创意性强），默认 0.7
// 返回值：Promise，resolve 时给出模型回复的纯文本字符串；reject 时给出错误。
function callLLM(messages, maxTokens, temperature) {
  // 用 Promise 包装回调风格的 http.request，让调用方可以用 await。
  // resolve(text) = 成功拿到文本；reject(error) = 请求失败或响应异常。
  return new Promise((resolve, reject) => {
    // 拼接完整的 API 端点 URL：BASE 去掉末尾斜杠 + "/chat/completions"。
    // replace(/\/$/, "") 是正则替换，去掉 BASE 末尾可能多出来的 "/"，
    // 防止拼出 "...v3//chat/completions" 这种双斜杠路径。
    const url = new URL(BASE.replace(/\/$/, "") + "/chat/completions");

    // 构造请求体（JSON 格式），这是 OpenAI 兼容接口的标准参数结构：
    //   model       —— 模型 ID
    //   temperature —— 采样温度
    //   messages    —— 对话历史
    //   max_tokens  —— 可选，限制回复长度
    const bodyObj = { model: MODEL, temperature: temperature || 0.7, messages };
    if (maxTokens) bodyObj.max_tokens = maxTokens; // 只在传了值时才加这个字段，避免传 0

    // JSON.stringify 把 JS 对象序列化成 JSON 字符串，作为 HTTP POST 的 body。
    const body = JSON.stringify(bodyObj);

    // 根据 URL 协议选择 http 或 https 模块（绝大多数大模型 API 用 https）。
    const mod = url.protocol === "http:" ? http : https;

    // mod.request() 创建一个 HTTP 请求对象（此时还没真正发出）。
    // 第一个参数是请求选项，第二个参数是收到响应时的回调。
    const req = mod.request(
      {
        hostname: url.hostname,   // 域名，如 ark.cn-beijing.volces.com
        port: url.port || (url.protocol === "http:" ? 80 : 443), // 端口，默认 http=80/https=443
        path: url.pathname + url.search, // 路径 + 查询参数，如 /api/v3/chat/completions
        method: "POST",           // 大模型补全接口固定用 POST
        headers: {
          "content-type": "application/json",           // 告诉服务端 body 是 JSON
          "content-length": Buffer.byteLength(body),    // body 的字节长度（UTF-8），服务端用来判断请求是否完整
          authorization: "Bearer " + KEY                // 鉴权头：Bearer + 密钥，这是 OpenAI 兼容接口的标准格式
        },
        timeout: TIMEOUT          // 超过 45 秒没收到响应就触发 "timeout" 事件
      },
      // 第二个参数：响应回调。当服务端返回 HTTP 响应头时被调用。
      // 注意：此时 body 还没传完，需要监听 res 的 "data" 和 "end" 事件来收集完整响应体。
      (res) => {
        let data = ""; // 用于累积响应体的字符串

        // "data" 事件：响应体每到达一块（chunk），就拼接到 data 里。
        // d 是一个 Buffer，+= 会隐式调用 toString() 转成字符串。
        res.on("data", (d) => (data += d));

        // "end" 事件：响应体全部接收完毕，开始解析 JSON。
        res.on("end", () => {
          try {
            // JSON.parse 把响应文本解析为 JS 对象。
            // 标准 OpenAI 格式：{ choices: [{ message: { content: "..." } }] }
            const j = JSON.parse(data);

            // 层层安全取值：choices[0].message.content 是模型生成的文本。
            // 用 && 短路链防止任何一层为 undefined 时报错。
            const text = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;

            // 如果模型没返回任何文本（比如被安全策略拦截），视为失败。
            if (!text) return reject(new Error("empty completion"));

            // 成功：把模型回复的纯文本 resolve 出去。
            resolve(text);
          } catch (e) {
            // JSON.parse 失败（服务端返回了非 JSON 内容，如 HTML 错误页），
            // 把解析异常 reject 给调用方。
            reject(e);
          }
        });
      }
    );

    // "timeout" 事件：请求超过 45 秒还没完成，主动销毁连接并报错。
    // req.destroy(err) 会中断请求并触发 "error" 事件。
    req.on("timeout", () => req.destroy(new Error("timeout")));

    // "error" 事件：网络错误、DNS 解析失败等底层异常，直接 reject。
    req.on("error", reject);

    // req.write(body)：把 JSON 请求体写入 HTTP 请求流。
    // 必须在 req.end() 之前调用，否则连接已关闭。
    req.write(body);

    // req.end()：告诉 Node.js「请求体写完了，可以正式发出」。
    // 调用 end() 后请求才真正发送到服务端。
    req.end();
  });
}

// ==========================================================
// extractJSON：从模型回复文本中「抠」出 JSON 对象
// ==========================================================
// 干什么：大模型有时会在 JSON 外面包上 markdown 代码块（```json ... ```）
//         或加一些解释性文字，这个函数负责清理并提取出纯 JSON。
// 参数：text —— 模型回复的原始文本
// 返回值：解析成功的 JS 对象；失败返回 null。
function extractJSON(text) {
  // 第一步：用正则把 markdown 代码块标记（```json 和 ```）替换掉，
  // 然后 trim() 去掉首尾空白。
  const clean = String(text || "").replace(/```json|```/g, "").trim();

  // 第二步：找到第一个 "{" 和最后一个 "}" 的位置，
  // 这样可以容忍 JSON 前后残留的非 JSON 文字。
  const start = clean.indexOf("{");
  const end = clean.lastIndexOf("}");

  // 没找到花括号，或者 "}" 在 "{" 前面（格式完全损坏），直接返回 null。
  if (start < 0 || end <= start) return null;

  try {
    // 第三步：截取从第一个 "{" 到最后一个 "}" 的子串，尝试解析为 JSON。
    // slice 的第二个参数是「不包含」，所以 +1 才能把 "}" 本身包含进去。
    return JSON.parse(clean.slice(start, end + 1));
  } catch (e) {
    // JSON 格式不合法（如缺少引号、多余逗号），返回 null 让调用方走重试逻辑。
    return null;
  }
}

// ==========================================================
// exports.main：云函数入口，被 wx.cloud.callFunction 触发
// ==========================================================
// event：小程序端传来的数据对象，包含：
//   event.system      —— 系统提示词（告诉模型「你是洛阳旅游规划师...」）
//   event.user        —— 用户输入（偏好、天数、人数等）
//   event.max_tokens  —— 可选，限制模型回复长度
//   event.temperature —— 可选，控制生成随机性
// 返回值：
//   成功（路线规划）：{ route: { days: [...] } }
//   成功（其他 JSON）：{ data: {...} }
//   失败/未配置：    { error: "...", offline: true }
//   offline: true 告诉小程序端「走离线兜底算法」。
exports.main = async (event) => {
  // 前置检查：如果环境变量没配齐（BASE/KEY/MODEL 任一为空），
  // 直接返回错误，不浪费网络请求。offline:true 让前端降级到本地算法。
  if (!BASE || !KEY || !MODEL) return { error: "LLM 未配置", offline: true };

  // 从 event 中安全取出各参数。
  // (event && event.system) || "" 是防御性写法：
  // 万一 event 本身是 undefined/null（不应该发生，但云函数调用方可能传错），
  // 不会抛 TypeError，而是用空字符串兜底。
  const system = (event && event.system) || "";
  const user = (event && event.user) || "";
  const maxTokens = (event && event.max_tokens) || 0;
  const temperature = (event && event.temperature) || 0.7;

  // 组装对话消息数组（OpenAI Chat Completions 格式）：
  //   role:"system" —— 系统角色，设定模型的身份和行为约束
  //   role:"user"   —— 用户角色，传入实际的规划需求
  const messages = [
    { role: "system", content: system },
    { role: "user", content: user }
  ];

  // 最多尝试 2 次（循环 i=0 和 i=1）。
  // 为什么要重试？大模型有时输出格式不规范（如 JSON 里多了注释），
  // 第一次解析失败后，追加一条提示消息让模型「纠正格式」再试一次。
  for (let i = 0; i < 2; i++) {
    try {
      // 调用 callLLM 发送请求并等待模型回复文本。
      const text = await callLLM(messages, maxTokens, temperature);

      // 从模型回复中提取 JSON（处理 markdown 包裹、前后杂文等情况）。
      const obj = extractJSON(text);

      // 判断返回的 JSON 结构：
      // 情况 1：包含 days 数组且非空 → 这是完整的路线规划结果，
      //        用 { route: obj } 返回给小程序端渲染行程。
      // 规划：带 days 的路线；沿路新景：其他约定 JSON（如 spot/stories、picks）
      if (obj && Array.isArray(obj.days) && obj.days.length) return { route: obj };

      // 情况 2：解析出了 JSON 但没有 days → 这是其他类型的 AI 输出
      //        （如景点故事、推荐列表），用 { data: obj } 返回。
      if (obj) return { data: obj };
    } catch (e) {
      // callLLM 抛了异常（网络超时、服务端错误等），
      // 不立即返回失败，而是继续下一次循环尝试。
      // 继续下一次尝试
    }
    // 无论是因为解析失败还是请求异常走到这里，
    // 都往 messages 里追加一条「纠错指令」，告诉模型：
    // 「你上次的输出我无法解析，请只输出纯 JSON，不要任何解释文字」。
    // 这样第二次请求时模型会倾向于输出更规范的格式。
    messages.push({ role: "user", content: "上一次输出无法解析，请只输出约定结构的 JSON，不要任何解释。" });
  }

  // 两次尝试都失败了，返回错误并标记 offline:true，
  // 小程序端收到后会使用本地兜底算法生成一条基础路线。
  return { error: "LLM 输出无法解析", offline: true };
};
