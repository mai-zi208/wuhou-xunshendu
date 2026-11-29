// 云函数 audioUrl：为「朕述音频」批量换取云存储临时链接。
// 存储权限即使是「仅创建者可读写」，云函数以管理员身份仍能取到临时链接，客户端无需读权限。
// 入参：{ prefix: "cloud://env-id.bucket-id/", ids: ["WZT-001", "ST-001"] }
// 出参：{ urls: { "WZT-001": "https://..." }, failed: ["ST-001"], error?: "..." }
const cloud = require("wx-server-sdk");

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const MAX_IDS = 20;
const BASE_PATH = "audio/";

exports.main = async (event) => {
  const prefix = String((event && event.prefix) || "");
  const ids = ((event && event.ids) || [])
    .filter((x) => typeof x === "string" && /^[A-Za-z0-9-]{1,32}$/.test(x))
    .slice(0, MAX_IDS);

  if (!prefix || !ids.length) return { urls: {}, failed: ids };

  const fileList = ids.map((id) => prefix + BASE_PATH + id + ".mp3");
  try {
    const res = await cloud.getTempFileURL({ fileList });
    const urls = {};
    const failed = [];
    (res.fileList || []).forEach((f, i) => {
      const url = f && (f.tempFileURL || f.tempFileUrl);
      if (url) urls[ids[i]] = url;
      else failed.push(ids[i]);
    });
    return { urls, failed };
  } catch (e) {
    return { urls: {}, failed: ids, error: String((e && e.message) || e) };
  }
};
