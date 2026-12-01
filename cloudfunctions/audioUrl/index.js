/**
 * 云函数 audioUrl：批量把景点音频编号换成临时播放链接（约 2 小时有效）。
 * 云存储权限是「仅创建者可读写」，前端拿不到链接，必须由云函数以管理员身份 getTempFileURL 换取。
 * ids 必须经 /^[A-Za-z0-9-]{1,32}$/ 白名单过滤防路径遍历，最多取 MAX_IDS 个。
 * getTempFileURL 返回顺序与入参 fileList 一致，故用索引 i 把结果对应回 id。
 */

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
