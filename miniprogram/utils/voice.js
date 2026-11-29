// 朕述音频播放器：单例 + 顺序播放队列（播完自动接下一段）。
//
// 三种取源方式，按优先级：
// 1) 云开发存储（config.cloudFilePrefix 非空）：云函数 audioUrl 以管理员身份换临时链接，
//    存储权限是「仅创建者可读写」也能播；临时链接本地缓存 1 小时。
// 2) CDN / 自定义域名（config.audioBase 非空）：base + <storyId>.mp3
// 3) 小程序包内：/assets/audio/<storyId>.mp3（仅开发者工具调试用）
const config = require("./config");

const URL_CACHE_KEY = "wzt_audio_urls";
const URL_TTL = 60 * 60 * 1000;

let ctx = null;
let list = [];
let idx = -1;
let playing = false;
let token = 0;
let changeCb = null;
let errorCb = null;

function cloudOn() {
  return !!(config.useCloud && config.cloudFilePrefix);
}

function readCache() {
  try {
    return wx.getStorageSync(URL_CACHE_KEY) || {};
  } catch (e) {
    return {};
  }
}

function writeCache(c) {
  try {
    wx.setStorageSync(URL_CACHE_KEY, c);
  } catch (e) {}
}

function cachedUrl(id) {
  const item = readCache()[id];
  return item && item.exp > Date.now() ? item.url : "";
}

function fetchUrls(ids) {
  return new Promise((resolve) => {
    if (!cloudOn() || !wx.cloud) {
      resolve({});
      return;
    }
    wx.cloud.callFunction({
      name: "audioUrl",
      data: { prefix: config.cloudFilePrefix, ids: ids },
      success: (r) => resolve((r && r.result && r.result.urls) || {}),
      fail: () => resolve({})
    });
  });
}

async function srcOf(id) {
  if (cloudOn()) {
    const hit = cachedUrl(id);
    if (hit) return hit;
    const urls = await fetchUrls([id]);
    const url = urls[id];
    if (url) {
      const cache = readCache();
      cache[id] = { url: url, exp: Date.now() + URL_TTL };
      writeCache(cache);
      return url;
    }
  }
  const base = config.audioBase || "/assets/audio/";
  return base + id + ".mp3";
}

function current() {
  return list[idx] || null;
}

function emit() {
  if (!changeCb) return;
  const cur = current();
  changeCb({
    id: cur ? cur.id : "",
    title: cur ? cur.title : "",
    playing: playing,
    index: idx,
    total: list.length
  });
}

function ensureCtx() {
  if (ctx) return ctx;
  ctx = wx.createInnerAudioContext();
  ctx.onPlay(() => {
    playing = true;
    emit();
  });
  ctx.onPause(() => {
    playing = false;
    emit();
  });
  ctx.onStop(() => {
    playing = false;
    emit();
  });
  ctx.onEnded(() => {
    if (idx + 1 < list.length) {
      idx += 1;
      start();
    } else {
      playing = false;
      idx = -1;
      emit();
    }
  });
  ctx.onError((e) => {
    playing = false;
    emit();
    if (errorCb) errorCb(e, current());
  });
  return ctx;
}

async function start() {
  const cur = current();
  if (!cur) return;
  const my = ++token;
  playing = false;
  emit();
  const src = await srcOf(cur.id);
  if (my !== token || !list[idx] || list[idx].id !== cur.id) return; // 期间切歌了
  const c = ensureCtx();
  c.stop();
  c.src = src;
  c.play();
  emit();
}

// 从第 from 段开始顺序播放
function play(items, from) {
  const next = (items || []).filter((x) => x && x.id);
  if (!next.length) return;
  list = next;
  idx = Math.max(0, Math.min(from || 0, list.length - 1));
  start();
}

// 点同一条：播放中则暂停，暂停中则续播；点其他条：切歌
function toggle(items, from) {
  const next = (items || []).filter((x) => x && x.id);
  if (!next.length) return;
  const want = next[from || 0];
  const cur = current();
  if (cur && want && cur.id === want.id) {
    if (playing) {
      ctx.pause();
      return;
    }
    if (ctx) {
      ctx.play();
      return;
    }
  }
  play(next, from);
}

function stop() {
  token += 1;
  if (ctx) ctx.stop();
  playing = false;
  idx = -1;
  emit();
}

// 页面绑定播放状态回调；离开页面记得 unbind
function bind(onChange, onError) {
  changeCb = onChange;
  errorCb = onError || null;
}

function unbind() {
  changeCb = null;
  errorCb = null;
}

function currentId() {
  const cur = current();
  return cur ? cur.id : "";
}

module.exports = { play, toggle, stop, bind, unbind, currentId };
