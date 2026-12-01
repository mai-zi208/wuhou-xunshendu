/**
 * ============================================================
 * index.js（云函数 audioUrl）—— 批量换取景点讲解语音的临时播放链接
 * ============================================================
 *
 * 【这个文件是干什么的？】
 * 本项目的景点讲解语音（「朕述音频」）存储在微信云开发的「云存储」中。
 * 云存储的文件默认权限是「仅创建者可读写」，小程序前端无法直接播放。
 * 但云函数拥有「管理员权限」，可以调用 cloud.getTempFileURL() 为这些文件
 * 生成一个有时效的 HTTPS 临时链接（通常 2 小时有效），
 * 前端拿到这个临时链接后就能用 <audio> 或 wx.createInnerAudioContext() 播放了。
 *
 * 【为什么不直接在前端取临时链接？】
 * wx.cloud.getTempFileURL() 在前端调用时受存储权限限制，
 * 非创建者会返回空链接。而云函数以管理员身份运行，无视权限限制，
 * 所以必须把「换取链接」这个动作放到云函数里执行。
 *
 * 【关键概念：exports.main 云函数入口】
 * 和 plan 云函数一样，导出 main 函数作为入口。
 * 小程序端调用方式：
 *   wx.cloud.callFunction({ name: "audioUrl", data: { prefix, ids } })
 *   → 云函数执行 → return { urls, failed } → 小程序收到 res.result
 *
 * 【入参格式】
 * event = {
 *   prefix: "cloud://env-id.bucket-id/",   // 云存储文件路径前缀（含环境 ID 和存储桶 ID）
 *   ids: ["WZT-001", "ST-001"]            // 景点音频编号数组
 * }
 *
 * 【出参格式】
 * {
 *   urls:   { "WZT-001": "https://..." },  // 成功换取的临时链接映射
 *   failed: ["ST-001"],                    // 换取失败的编号列表
 *   error?:  "..."                         // 整体异常时的错误信息
 * }
 *
 * 【谁在用？】
 * 由小程序端的景点详情页（pages/spot/spot）或音频播放模块调用，
 * 在用户点击「播放讲解」时批量请求当前景点的语音临时链接。
 */

// wx-server-sdk：微信云开发 Node.js SDK，提供云存储、云数据库等 API。
const cloud = require("wx-server-sdk");

// 初始化云开发，DYNAMIC_CURRENT_ENV 自动匹配当前云函数所在的环境。
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

// ==========================================================
// 常量定义
// ==========================================================
// MAX_IDS：单次请求最多处理的音频编号数量。
// 限制为 20 是因为 getTempFileURL 接口对 fileList 长度有上限，
// 同时也是防御性编程——防止前端传入过大的数组拖慢云函数响应。
const MAX_IDS = 20;

// BASE_PATH：语音文件在云存储中的固定目录前缀。
// 所有音频文件都存放在 audio/ 目录下，文件名格式为 "{编号}.mp3"。
const BASE_PATH = "audio/";

// ==========================================================
// exports.main：云函数入口
// ==========================================================
// event 参数：
//   event.prefix —— 云存储的 cloud:// 路径前缀（由小程序端拼接传入）
//   event.ids    —— 需要换取链接的音频编号字符串数组
// 返回值：{ urls: {编号: 临时链接}, failed: [失败编号], error?: 错误信息 }
exports.main = async (event) => {
  // 安全取出 prefix，确保是字符串（防止前端传了非字符串值导致拼接出错）。
  const prefix = String((event && event.prefix) || "");

  // 处理 ids 数组，分三步：
  // 1. 安全取值：如果 event.ids 不存在或不是数组，用空数组兜底。
  // 2. .filter()：只保留「是字符串」且「符合编号格式」的元素。
  //    正则 /^[A-Za-z0-9-]{1,32}$/ 的含义：
  //      ^$       —— 从头到尾完全匹配
  //      A-Za-z0-9 —— 允许大小写字母和数字
  //      -        —— 允许连字符
  //      {1,32}   —— 长度 1 到 32 个字符
  //    这是安全校验：防止恶意输入（如路径遍历 "../etc/passwd"）被拼进文件路径。
  // 3. .slice(0, MAX_IDS)：最多取前 20 个，防止请求过大。
  const ids = ((event && event.ids) || [])
    .filter((x) => typeof x === "string" && /^[A-Za-z0-9-]{1,32}$/.test(x))
    .slice(0, MAX_IDS);

  // 前置检查：如果 prefix 为空或 ids 经过过滤后为空数组，
  // 说明参数无效，直接返回空结果（不浪费云函数执行时间）。
  if (!prefix || !ids.length) return { urls: {}, failed: ids };

  // 把每个编号拼成完整的云存储文件路径。
  // 拼接规则：prefix + "audio/" + 编号 + ".mp3"
  // 例如：cloud://env-id.bucket-id/ + audio/ + WZT-001 + .mp3
  const fileList = ids.map((id) => prefix + BASE_PATH + id + ".mp3");

  try {
    // cloud.getTempFileURL() 是云开发 SDK 提供的「批量获取云存储文件临时链接」API。
    // 参数 fileList：要换取链接的文件路径数组（cloud:// 格式）。
    // 返回：{ fileList: [{ fileID, tempFileURL, status, errMsg }, ...] }
    // 以管理员身份运行，不受存储权限限制，一定能拿到链接（除非文件不存在）。
    const res = await cloud.getTempFileURL({ fileList });

    // urls：成功的映射表，key 是音频编号，value 是临时 HTTPS 链接。
    const urls = {};

    // failed：失败的编号列表，前端可以据此提示用户「该音频暂时不可用」。
    const failed = [];

    // 遍历返回的 fileList，逐个判断是否成功拿到了链接。
    // (res.fileList || []) 防御性写法：万一返回结构异常不至于崩溃。
    // forEach 的第二个参数 i 是索引，用来和 ids 数组对应（顺序一致）。
    (res.fileList || []).forEach((f, i) => {
      // 临时链接字段名在不同 SDK 版本中可能是 tempFileURL 或 tempFileUrl，
      // 用 || 兼容两种写法。
      const url = f && (f.tempFileURL || f.tempFileUrl);

      // 成功：把 { 编号: 链接 } 存入 urls 映射；
      // 失败（文件不存在或状态码非 0）：把编号推入 failed 数组。
      if (url) urls[ids[i]] = url;
      else failed.push(ids[i]);
    });

    // 返回最终结果给小程序端。
    return { urls, failed };
  } catch (e) {
    // 整个 getTempFileURL 调用抛异常（如网络故障、SDK 内部错误），
    // 把所有编号标记为失败，并附带错误信息，让前端做相应处理。
    // String((e && e.message) || e) 是安全的错误转字符串写法：
    // 如果 e 是 Error 对象取 message，否则直接把 e 转字符串。
    return { urls: {}, failed: ids, error: String((e && e.message) || e) };
  }
};
