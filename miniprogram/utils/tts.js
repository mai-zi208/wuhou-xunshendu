/**
 * tts.js —— 沿路新景「朕述音频」生成（阿里云百炼 CosyVoice v3.5-flash）
 *
 * 链路：复刻音色 → 合成 mp3 → 落存（云存储优先，失败降级本机临时链接）。
 * 注意：cosyvoice-v3.5-flash 不支持系统音色，voice 必须是复刻/设计出的音色 ID，
 *       因此这里自动拿一段现有朕述音频当样本复刻，结果缓存本机复用。
 * 密钥：用户在「我的 → 语音合成」自填百炼 API Key，只存本机缓存。
 */
const config = require("./config");
const wztData = require("../data/stories-wzt");

const VOICE_KEY = "wzt_tts_voice"; // 复刻音色缓存 { voiceId, model, at }
const AUDIO_KEY = "wzt_tts_audio"; // 故事id → { fileID } 或 { url, exp }

const AUDIO_TTL = 23 * 60 * 60 * 1000; // 官方链接 24h 失效，留 1h 余量

function readAudioMap() {
  try {
    const v = wx.getStorageSync(AUDIO_KEY);
    return v && typeof v === "object" ? v : {};
  } catch (e) {
    return {};
  }
}

function writeAudioMap(m) {
  try { wx.setStorageSync(AUDIO_KEY, m); } catch (e) {}
}

// 音色 ID 与模型绑定，缓存里的 model 不一致必须重新复刻
function readVoice() {
  try {
    const v = wx.getStorageSync(VOICE_KEY);
    if (v && v.voiceId && v.model === config.ttsModel) return v;
  } catch (e) {}
  return null;
}

function writeVoice(v) {
  try { wx.setStorageSync(VOICE_KEY, v); } catch (e) {}
}

// 配音脚本里的 [short pause] 等语气标签是给人工配音看的，TTS 不认，先删掉
function cleanText(t) {
  return String(t || "")
    .replace(/\[[^\]]*\]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

// 百炼返回的 OSS 链接有时是 http，小程序正式环境只允许 https
function toHttps(u) {
  return String(u || "").replace(/^http:/, "https:");
}

function post(url, apiKey, body, timeout, cb) {
  wx.request({
    url: url,
    method: "POST",
    timeout: timeout,
    header: {
      "content-type": "application/json",
      Authorization: "Bearer " + apiKey
    },
    data: body,
    success(res) {
      const d = res.data || {};
      // 百炼出错时返回 { code, message }，直接透出 message 给用户看
      if (res.statusCode !== 200 || d.code) {
        return cb(new Error(d.message || "HTTP " + res.statusCode));
      }
      cb(null, d);
    },
    fail(e) { cb(new Error((e && e.errMsg) || "network fail")); }
  });
}

// 取一段内置朕述音频的公网临时链接当复刻样本（百炼服务端自行下载，无需先存到手机）
function sampleTempUrl(cb) {
  if (!config.useCloud || !wx.cloud || !wx.cloud.callFunction) {
    return cb(new Error("云开发不可用，无法自动复刻音色"));
  }
  const first = (wztData.spots || [])[0];
  const story = first && (first.stories || [])[0];
  if (!story || !story.id) return cb(new Error("找不到可作样本的内置音频"));
  wx.cloud.callFunction({
    name: "audioUrl",
    data: { prefix: config.cloudFilePrefix, ids: [story.id] },
    success: (r) => {
      const url = r && r.result && r.result.urls && r.result.urls[story.id];
      url ? cb(null, url) : cb(new Error("样本音频不存在（请先上传内置讲解音频）"));
    },
    fail: (e) => cb(new Error((e && e.errMsg) || "换取样本音频失败"))
  });
}

// 音色解析优先级：用户手填 > 本机缓存 > 自动复刻
function ensureVoice(cb) {
  const cfg = config.ttsConfig();
  if (!cfg) return cb(new Error("未配置语音密钥"));
  if (cfg.voiceId) return cb(null, cfg.voiceId);
  const cached = readVoice();
  if (cached) return cb(null, cached.voiceId);
  sampleTempUrl((err, sampleUrl) => {
    if (err) return cb(err);
    post(config.ttsCloneUrl, cfg.apiKey, {
      model: "voice-enrollment",
      input: {
        action: "create_voice",
        target_model: config.ttsModel,
        audio: sampleUrl,
        prefix: config.ttsVoicePrefix,
        language_hints: ["zh"]
      }
    }, 30000, (err2, data) => {
      const voiceId = data && data.output && data.output.voice_id;
      if (err2) return cb(err2);
      if (!voiceId) return cb(new Error("复刻未返回音色 ID"));
      writeVoice({ voiceId: voiceId, model: config.ttsModel, at: Date.now() });
      cb(null, voiceId);
    });
  });
}

function synth(apiKey, voiceId, text, cb) {
  post(config.ttsUrl, apiKey, {
    model: config.ttsModel,
    input: { text: text, voice: voiceId, format: "mp3" }
  }, 60000, (err, data) => {
    if (err) return cb(err);
    const audio = data && data.output && data.output.audio;
    if (!audio || !audio.url) return cb(new Error("合成未返回音频链接"));
    cb(null, { url: audio.url, expiresAt: audio.expires_at || 0 });
  });
}

// 云存储 fileID 可被 InnerAudioContext 直接播放，无需再换临时链接
function persist(storyId, url, expiresAt, cb) {
  const done = (rec) => {
    const m = readAudioMap();
    m[storyId] = rec;
    writeAudioMap(m);
    cb(null, rec);
  };
  const https = toHttps(url);
  const local = { url: https, exp: expiresAt ? expiresAt * 1000 : Date.now() + AUDIO_TTL };
  if (!config.useCloud || !wx.cloud || !wx.cloud.uploadFile) return done(local);
  wx.downloadFile({
    url: https,
    timeout: 60000,
    success: (d) => {
      if (d.statusCode !== 200 || !d.tempFilePath) return done(local);
      wx.cloud.uploadFile({
        cloudPath: "audio/" + storyId + ".mp3",
        filePath: d.tempFilePath,
        success: (u) => done({ fileID: u.fileID, at: Date.now() }),
        fail: () => done(local)
      });
    },
    fail: () => done(local)
  });
}

// voice.js 播放前先查这里：有记录就直接用，跳过换链接
function audioOf(id) {
  const rec = readAudioMap()[id];
  if (!rec) return "";
  if (rec.fileID) return rec.fileID;
  if (rec.url && rec.exp > Date.now()) return rec.url;
  return "";
}

function hasAudio(id) {
  return !!audioOf(id);
}

function generate(storyId, text, cb) {
  const clean = cleanText(text);
  if (!clean) return cb(new Error("这条台词是空的"));
  const cfg = config.ttsConfig();
  if (!cfg) return cb(new Error("未配置语音密钥"));
  ensureVoice((err, voiceId) => {
    if (err) return cb(err);
    synth(cfg.apiKey, voiceId, clean, (err2, audio) => {
      if (err2) return cb(err2);
      persist(storyId, audio.url, audio.expiresAt, cb);
    });
  });
}

// 串行而非并发：同一密钥有并发限制，且便于逐条回报进度
function generateAll(items, onOne, cb) {
  const list = items || [];
  let i = 0;
  let fail = 0;
  const step = () => {
    if (i >= list.length) return cb(fail);
    const it = list[i];
    generate(it.id, it.script, (err) => {
      if (err) fail += 1;
      if (onOne) onOne(i, err);
      i += 1;
      step();
    });
  };
  step();
}

module.exports = { generate, generateAll, audioOf, hasAudio, cleanText };
