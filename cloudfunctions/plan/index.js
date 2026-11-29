// 云函数 plan：调用 OpenAI 兼容 LLM 生成行程。密钥只放云端环境变量。
// 环境变量：LLM_BASE_URL（如 https://ark.cn-beijing.volces.com/api/v3）、LLM_API_KEY、LLM_MODEL
const cloud = require("wx-server-sdk");
const https = require("https");
const http = require("http");
const { URL } = require("url");

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const BASE = process.env.LLM_BASE_URL || "";
const KEY = process.env.LLM_API_KEY || "";
const MODEL = process.env.LLM_MODEL || "";
const TIMEOUT = 45000;

function callLLM(messages, maxTokens, temperature) {
  return new Promise((resolve, reject) => {
    const url = new URL(BASE.replace(/\/$/, "") + "/chat/completions");
    const bodyObj = { model: MODEL, temperature: temperature || 0.7, messages };
    if (maxTokens) bodyObj.max_tokens = maxTokens;
    const body = JSON.stringify(bodyObj);
    const mod = url.protocol === "http:" ? http : https;
    const req = mod.request(
      {
        hostname: url.hostname,
        port: url.port || (url.protocol === "http:" ? 80 : 443),
        path: url.pathname + url.search,
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-length": Buffer.byteLength(body),
          authorization: "Bearer " + KEY
        },
        timeout: TIMEOUT
      },
      (res) => {
        let data = "";
        res.on("data", (d) => (data += d));
        res.on("end", () => {
          try {
            const j = JSON.parse(data);
            const text = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
            if (!text) return reject(new Error("empty completion"));
            resolve(text);
          } catch (e) {
            reject(e);
          }
        });
      }
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

function extractJSON(text) {
  const clean = String(text || "").replace(/```json|```/g, "").trim();
  const start = clean.indexOf("{");
  const end = clean.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(clean.slice(start, end + 1));
  } catch (e) {
    return null;
  }
}

exports.main = async (event) => {
  if (!BASE || !KEY || !MODEL) return { error: "LLM 未配置", offline: true };

  const system = (event && event.system) || "";
  const user = (event && event.user) || "";
  const maxTokens = (event && event.max_tokens) || 0;
  const temperature = (event && event.temperature) || 0.7;
  const messages = [
    { role: "system", content: system },
    { role: "user", content: user }
  ];

  for (let i = 0; i < 2; i++) {
    try {
      const text = await callLLM(messages, maxTokens, temperature);
      const obj = extractJSON(text);
      // 规划：带 days 的路线；沿路新景：其他约定 JSON（如 spot/stories、picks）
      if (obj && Array.isArray(obj.days) && obj.days.length) return { route: obj };
      if (obj) return { data: obj };
    } catch (e) {
      // 继续下一次尝试
    }
    messages.push({ role: "user", content: "上一次输出无法解析，请只输出约定结构的 JSON，不要任何解释。" });
  }
  return { error: "LLM 输出无法解析", offline: true };
};
