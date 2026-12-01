/**
 * voice.js —— 「朕述」语音播放器：单例 InnerAudioContext + 顺序播放队列，所有页面共用。
 * 取源优先级：tts 本机映射（云 fileID/未过期临时链接）→ 云函数换临时链接（本地缓存 1h）→ CDN → 包内路径。
 * token 防竞态：等云端换链接期间用户可能切歌，过期异步结果必须丢弃（见 start()）。
 * 页面离开务必 unbind()，否则回调引用已销毁页面导致泄漏。
 */
const config = require("./config");
const tts = require("./tts");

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
  const gen = tts.audioOf(id);
  if (gen) return gen;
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
  if (my !== token || !list[idx] || list[idx].id !== cur.id) return;
  const c = ensureCtx();
  c.stop();
  c.src = src;
  c.play();
  emit();
}

function play(items, from) {
  const next = (items || []).filter((x) => x && x.id);
  if (!next.length) return;
  list = next;
  idx = Math.max(0, Math.min(from || 0, list.length - 1));
  start();
}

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
