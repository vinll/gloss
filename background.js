import { getSettings, aiReady, rankVoices, ytAiSettings, isLocalBase } from './lib/settings.js';
import { loadDict, lookup, formsOf, shortGloss, baseCandidates, hasEntry } from './lib/dict.js';
import { streamChat, chat, prompts, parseJSONObject, formatGloss } from './lib/ai.js';
import { getVocab, addWord, removeWord, reviewWord, setContextGloss, updateWords, removeWords, removeContext, putWords } from './lib/vocab.js';

loadDict(); // 预热，第一次查词不用等

// ---------- AI 结果缓存（同一个词 + 同一句话不重复请求） ----------
const cache = new Map();
function cacheSet(key, value) {
  cache.set(key, value);
  if (cache.size > 2000) cache.delete(cache.keys().next().value);
}

// ---------- 发音 ----------
let autoVoice;
function pickVoice() {
  if (autoVoice !== undefined) return Promise.resolve(autoVoice);
  return new Promise((resolve) => {
    chrome.tts.getVoices((voices) => {
      const v = rankVoices(voices)[0];
      autoVoice = v ? v.voiceName : '';
      resolve(autoVoice);
    });
  });
}

chrome.tts.onVoicesChanged?.addListener?.(() => (autoVoice = undefined));

// 本机 Kokoro：声音由隐藏的 offscreen 页面播放（后台服务本身不能出声）
let creatingOffscreen = null;
let kokoroDownUntil = 0; // Kokoro 连不上时，30 秒内直接用系统语音，不再反复等

async function hasOffscreen() {
  const ctx = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  return ctx.length > 0;
}

async function ensureOffscreen() {
  if (await hasOffscreen()) return;
  creatingOffscreen ||= chrome.offscreen
    .createDocument({ url: 'offscreen/offscreen.html', reasons: ['AUDIO_PLAYBACK'], justification: '朗读单词和句子' })
    .catch((e) => {
      if (!/single offscreen/i.test(e.message)) throw e;
    })
    .finally(() => (creatingOffscreen = null));
  await creatingOffscreen;
}

async function speakKokoro(text, s, gen) {
  await ensureOffscreen();
  if (gen !== speakGen) return; // 准备期间已经被停止
  const r = await chrome.runtime.sendMessage({
    target: 'offscreen', type: 'play', text, url: s.kokoroUrl, voice: s.kokoroVoice, speed: Number(s.speechRate) || 1,
  });
  if (!r?.ok && r?.error !== 'aborted') throw new Error(r?.error || 'Kokoro 无响应');
}

// 每次朗读、每次停止都加一：停止之后，还在准备中的朗读（等设置、等播放页面建好）不再开始
let speakGen = 0;

async function stopSpeak() {
  speakGen++;
  chrome.tts.stop();
  if (await hasOffscreen().catch(() => false)) chrome.runtime.sendMessage({ target: 'offscreen', type: 'stop' }).catch(() => {});
}

async function speak(text) {
  const gen = ++speakGen;
  const s = await getSettings();
  if (gen !== speakGen) return;
  if (s.ttsEngine === 'kokoro' && Date.now() > kokoroDownUntil) {
    try {
      chrome.tts.stop();
      await speakKokoro(text, s, gen);
      return;
    } catch (e) {
      console.warn('[Gloss] Kokoro 不可用，改用系统语音：', e.message);
      kokoroDownUntil = Date.now() + 30000;
    }
  }
  const voiceName = s.voiceName || (await pickVoice());
  if (gen !== speakGen) return;
  chrome.tts.stop();
  chrome.tts.speak(text, { lang: 'en-US', rate: Number(s.speechRate) || 1, ...(voiceName ? { voiceName } : {}) });
}

async function kokoroHealth() {
  const s = await getSettings();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 2000);
  try {
    const res = await fetch(`${s.kokoroUrl.replace(/\/+$/, '')}/health`, { signal: ctrl.signal });
    const j = await res.json();
    kokoroDownUntil = 0;
    return { ok: true, voices: j.voices || [] };
  } catch {
    return { ok: false, voices: [] };
  } finally {
    clearTimeout(timer);
  }
}

// ---------- 高亮用的词表 ----------
async function highlightTerms() {
  const vocab = await getVocab();
  const terms = {};
  const glosses = {};
  for (const item of Object.values(vocab)) {
    // 单个字母（w、l 这类缩写）不高亮：中文里的 25w、3k 会被认成它
    if (item.mastered || item.word.length < 2) continue;
    terms[item.word] = item.word;
    for (const f of await formsOf(item.word)) if (f.length > 1 && !Object.hasOwn(terms, f)) terms[f] = item.word;
    // 词形表里没有的变化（voluminously → voluminous 这类按词尾猜出原形存进来的）：
    // 从记下的原句里找回当时查的那个词形，也拿来高亮
    for (const c of item.contexts || []) {
      for (const t of String(c.sentence || '').toLowerCase().replace(/[’‘]/g, "'").match(/[a-z]+(?:'[a-z]+)?/g) || []) {
        if (t !== item.word && !Object.hasOwn(terms, t) && !hasEntry(t) && baseCandidates(t).includes(item.word)) terms[t] = item.word;
      }
    }
    glosses[item.word] = shortGloss(item.meaning) || item.contexts[0]?.gloss || '';
  }
  return { terms, glosses };
}

async function batchGloss(items) {
  const settings = await getSettings();
  const out = {};
  const todo = [];
  for (const it of items) {
    const key = `g|${it.word}|${it.sentence}`;
    if (cache.has(key)) out[it.id] = cache.get(key);
    else todo.push(it);
  }
  if (todo.length && aiReady(settings)) {
    const text = await chat(settings, prompts.glossBatch(todo), { maxTokens: 36 * todo.length + 50 });
    const result = parseJSONObject(text);
    todo.forEach((it, i) => {
      const g = formatGloss(result[i + 1]);
      if (g) {
        cacheSet(`g|${it.word}|${it.sentence}`, g);
        out[it.id] = g;
      }
    });
  }
  return out;
}

// ---------- YouTube 字幕 ----------
// 同一时间只跑一个字幕请求，免得几个标签页一起抢本机模型
let ytQueue = Promise.resolve();
function ytCall(fn) {
  const run = ytQueue.then(async () => {
    const s = ytAiSettings(await getSettings());
    if (!aiReady(s)) throw new Error('字幕用的 AI 接口还没设置好');
    // 2 分钟没回就放弃：一个请求卡住会让所有标签页的字幕都排队等着
    return fn(s, AbortSignal.timeout(120000));
  });
  ytQueue = run.catch(() => {});
  return run;
}

// ---------- 本机语音识别：听写 YouTube 视频的声音 ----------
// 收到的是 16 kHz 单声道 16 位 PCM（base64），包成 WAV 发给本机服务（Gloss 语音识别：Parakeet，services/stt_server.py）。
// 接口沿用以前 whisper.cpp 的 /inference，所以这里和设置里的名字还叫 whisper
function wavFromPcm(pcm, rate = 16000) {
  const head = new DataView(new ArrayBuffer(44));
  const str = (o, t) => [...t].forEach((c, i) => head.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF');
  head.setUint32(4, 36 + pcm.length, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  head.setUint32(16, 16, true);
  head.setUint16(20, 1, true);
  head.setUint16(22, 1, true);
  head.setUint32(24, rate, true);
  head.setUint32(28, rate * 2, true);
  head.setUint16(32, 2, true);
  head.setUint16(34, 16, true);
  str(36, 'data');
  head.setUint32(40, pcm.length, true);
  return new Blob([head.buffer, pcm], { type: 'audio/wav' });
}
let whisperQueue = Promise.resolve();
function whisperRun(pcmB64, prompt) {
  const run = whisperQueue.then(async () => {
    const s = await getSettings();
    const bin = atob(pcmB64);
    const pcm = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) pcm[i] = bin.charCodeAt(i);
    const fd = new FormData();
    fd.append('file', wavFromPcm(pcm), 'chunk.wav');
    fd.append('response_format', 'verbose_json');
    fd.append('temperature', '0');
    fd.append('language', 'en');
    // 提示词：给 Whisper 用的（带口头语的一句话 + 视频标题）。Parakeet 不看提示词，换回 Whisper 时还用得上，就留着；
    // Parakeet 删掉的口头语和重复词由 youtube.js 的 restoreFillers 按自动字幕补回
    fd.append('prompt', `Um, uh, so, you know, I- I mean, it's, it's like, hmm. ${String(prompt || '').slice(0, 160)}`);
    let res;
    try {
      res = await fetch(`${s.whisperUrl.replace(/\/+$/, '')}/inference`, { method: 'POST', body: fd, signal: AbortSignal.timeout(60000) });
    } catch (e) {
      throw new Error(e?.name === 'TimeoutError' ? '本机语音识别一分钟没有回应' : '连不上本机语音识别（Gloss 语音识别）');
    }
    if (!res.ok) throw new Error(`本机语音识别出错：${res.status}`);
    const j = await res.json();
    // 只留插件要用的：每段的静音概率、平均置信度，和每个词（其实是词片段）的文字、起止秒数、概率
    return (j.segments || []).map((g) => ({
      nsp: g.no_speech_prob ?? 0,
      lp: g.avg_logprob ?? 0,
      words: (g.words || []).map((w) => [w.word, w.start, w.end, w.probability]),
    }));
  });
  whisperQueue = run.catch(() => {});
  return run;
}
async function whisperHealth() {
  const s = await getSettings();
  try {
    const r = await fetch(`${s.whisperUrl.replace(/\/+$/, '')}/`, { signal: AbortSignal.timeout(2000) });
    return r.ok;
  } catch {
    return false;
  }
}

// 处理好的字幕按视频存起来，重看时直接用；最多留 60 个视频
const YT_INDEX = 'ytCacheIndex';
async function ytCacheGet(key) {
  const k = `yt:${key}`;
  return (await chrome.storage.local.get(k))[k] || null;
}
// 几个标签页同时保存时排队写，免得互相覆盖索引、留下永远删不掉的旧缓存
let ytCacheWrite = Promise.resolve();
function ytCacheSet(key, data) {
  const run = ytCacheWrite.then(async () => {
    const k = `yt:${key}`;
    const { [YT_INDEX]: index = [] } = await chrome.storage.local.get(YT_INDEX);
    const next = [k, ...index.filter((x) => x !== k)];
    const drop = next.splice(60);
    await chrome.storage.local.set({ [k]: data, [YT_INDEX]: next });
    if (drop.length) await chrome.storage.local.remove(drop);
  });
  ytCacheWrite = run.catch(() => {});
  return run;
}

// ---------- 查询次数 ----------
// { 词: { n: 查了几次, last: 最近一次的时间 } }；30 秒内重复查同一个词只算一次（误点、连点）
async function getLookups() {
  return (await chrome.storage.local.get('lookups')).lookups || {};
}
let lookupWrite = Promise.resolve();
function countLookup(key) {
  const run = lookupWrite.then(async () => {
    const all = await getLookups();
    const now = Date.now();
    // 用 hasOwn：查 constructor、toString 这类词时，all[key] 会取到对象原型上的东西
    const cur = Object.hasOwn(all, key) ? all[key] : { n: 0, last: 0 };
    if (now - cur.last >= 30000) cur.n++;
    cur.last = now;
    all[key] = cur;
    await chrome.storage.local.set({ lookups: all });
    return cur.n;
  });
  lookupWrite = run.catch(() => {});
  return run;
}

// ---------- 普通消息 ----------
const handlers = {
  getSettings: async () => {
    const s = await getSettings();
    return { ...s, aiReady: aiReady(s), ytAiReady: aiReady(ytAiSettings(s)) };
  },
  async lookup({ word }) {
    const r = (await lookup(word)) || { word: String(word).toLowerCase(), found: false };
    if (r.headword) r.inVocab = Object.hasOwn(await getVocab(), r.headword);
    // 第几次查：和生词本用同一个词作键（running 记在 run 上），短语用小写原文
    r.lookups = await countLookup(r.headword || r.word || String(word).toLowerCase());
    return r;
  },
  getLookups: () => getLookups(),
  speak: ({ text }) => speak(text),
  stopSpeak: () => stopSpeak(),
  kokoroHealth: () => kokoroHealth(),
  addWord: ({ data }) => addWord(data),
  removeWord: ({ word }) => removeWord(word),
  reviewWord: ({ word, grade }) => reviewWord(word, grade),
  setContextGloss: ({ word, sentence, gloss }) => setContextGloss(word, sentence, gloss),
  getVocab: () => getVocab(),
  dictEntry: ({ word }) => lookup(word), // 只查离线词典，不记查询次数（生词本手动添加用）
  // 生词本管理：批量标记、批量删除（可撤销）、删单个原句、导入备份
  updateWords: ({ words, action, data }) => updateWords(Array.isArray(words) ? words : [], action, data),
  removeWords: ({ words }) => removeWords(Array.isArray(words) ? words : []),
  removeContext: ({ word, sentence }) => removeContext(word, sentence),
  putWords: ({ items, mode }) => putWords(items, mode === 'restore' ? 'restore' : 'merge'),
  highlightTerms: () => highlightTerms(),
  batchGloss: ({ items }) => batchGloss(items),
  async testApi({ yt } = {}) {
    let s = await getSettings();
    if (yt) s = ytAiSettings(s);
    const t0 = Date.now();
    const text = await chat(s, prompts.sentence('Hello, world!'), { maxTokens: 20 });
    return { text, ms: Date.now() - t0 };
  },
  ytSegment: ({ title, text, fix }) =>
    ytCall((s, signal) => chat(s, prompts.ytSegment(title, text, fix), { signal, maxTokens: Math.round(text.split(' ').length * 2.2) + 120 })),
  async ytTranslate({ title, context, lines }) {
    const raw = await ytCall((s, signal) => chat(s, prompts.ytTranslate(title, context, lines), { signal, maxTokens: 90 * lines.length + 80 }));
    const obj = parseJSONObject(raw);
    // 一条能用的译文都没有（JSON 坏了、被截断）：当成失败，让字幕那边过一会儿重试，别把空译文存下来
    if (!Object.values(obj).some((v) => typeof v === 'string' && v.trim())) throw new Error('翻译结果格式不对');
    return obj;
  },
  whisper: ({ pcm, prompt }) => whisperRun(pcm, prompt),
  whisperHealth: () => whisperHealth(),
  ytCacheGet: ({ key }) => ytCacheGet(key),
  ytCacheSet: ({ key, data }) => ytCacheSet(key, data),
  getVoices: () => new Promise((r) => chrome.tts.getVoices(r)),
  // PDF 阅读页里点“Chrome 阅读器”：这个地址接下来一分钟内不再自动换成 Gloss 阅读页
  async pdfBypass({ url }) {
    const { pdfBypass = {} } = await chrome.storage.session.get('pdfBypass');
    pdfBypass[String(url)] = Date.now() + 60000;
    await chrome.storage.session.set({ pdfBypass });
  },
  openPage: ({ page }) => {
    if (page === 'options') return chrome.runtime.openOptionsPage();
    if (page === 'review') return chrome.tabs.create({ url: chrome.runtime.getURL('review/review.html') });
    throw new Error('不认识的页面');
  },
};

// 网页里的脚本（content script，sender.tab 有值）用不到、也不该拿到的：
// 整本生词本、查询次数、复习打分、生词本管理（批量改、删、导入）、测试接口、语音列表——这些只给插件自己的页面（设置页、生词本、工具栏小窗）
const EXTENSION_ONLY = new Set(['getVocab', 'getLookups', 'reviewWord', 'testApi', 'getVoices', 'kokoroHealth', 'updateWords', 'removeWords', 'removeContext', 'putWords', 'dictEntry', 'pdfBypass']);

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.target === 'offscreen') return false;
  const h = handlers[msg?.type];
  if (!h) return false;
  const fromPage = !!sender?.tab && !String(sender.url || '').startsWith(chrome.runtime.getURL(''));
  if (fromPage && EXTENSION_ONLY.has(msg.type)) {
    sendResponse({ ok: false, error: '没有权限' });
    return false;
  }
  migrated // 先等换模型那一步做完，免得刚启动的第一个请求还读到旧模型
    .then(() => h(msg))
    .then((data) => {
      // 设置发给网页里的脚本时去掉 API Key：它们只需要知道 AI 能不能用（aiReady），不需要 Key 本身
      if (fromPage && msg.type === 'getSettings') {
        const { apiKey, ytApiKey, ...rest } = data;
        data = rest;
      }
      sendResponse({ ok: true, data });
    }, (e) => sendResponse({ ok: false, error: e.message }));
  return true;
});

// ---------- 本机 Ollama 预加载 ----------
// 新版 Ollama（MLX 引擎）第一次加载模型要 10 秒左右，而加载是跟着请求走的：卡片一关、请求一取消，加载也跟着取消，
// 下次查词又得从头加载。所以查词时另发一个不跟卡片走的预加载请求（Ollama 的 /api/generate 只带模型名就是加载模型），
// 模型一定能加载完。不传 keep_alive，沿用 Ollama 自己的设置（OLLAMA_KEEP_ALIVE）。
const warmedAt = new Map();
function warmModel(s) {
  if (!s.model || !isLocalBase(s.apiBase)) return;
  const now = Date.now();
  if (warmedAt.get(s.model) > now - 60000) return; // 一分钟内发过就不再发
  warmedAt.set(s.model, now);
  const root = s.apiBase.trim().replace(/\/+$/, '').replace(/\/v1$/, '');
  fetch(`${root}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: s.model }),
    signal: AbortSignal.timeout(180000),
  }).catch(() => warmedAt.delete(s.model));
}

// ---------- AI 流式输出：单词语境义 / 句子翻译 / 长难句拆解 ----------
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'ai') return;
  const ctrl = new AbortController();
  let closed = false;
  port.onDisconnect.addListener(() => {
    closed = true;
    ctrl.abort();
  });
  const post = (m) => !closed && port.postMessage(m);

  port.onMessage.addListener(async (msg) => {
    const isWord = msg.kind === 'word';
    const isAnalyze = msg.kind === 'analyze';
    await migrated;
    let settings = await getSettings();
    if (isAnalyze && settings.analyzeModel.trim()) settings = { ...settings, model: settings.analyzeModel.trim() };
    const key = isWord ? `w|${msg.word}|${msg.sentence}` : isAnalyze ? `a|${settings.model}|${msg.text}` : `s|${msg.text}`;
    if (cache.has(key)) {
      post({ type: 'done', text: cache.get(key) });
      return;
    }
    warmModel(settings);
    const messages = isWord ? (/\s/.test(msg.word.trim()) ? prompts.phrase : prompts.word)(msg.word, msg.sentence) : isAnalyze ? prompts.analyze(msg.text) : prompts.sentence(msg.text);
    const maxTokens = isWord ? 160 : isAnalyze ? 1500 : Math.min(2000, msg.text.length * 2 + 100);
    let full = '';
    try {
      for await (const t of streamChat(settings, messages, { signal: ctrl.signal, maxTokens })) {
        full += t;
        post({ type: 'delta', text: t });
      }
      if (full.trim()) cacheSet(key, full); // 空结果不缓存，下次再查会重新请求
      post({ type: 'done', text: full });
    } catch (e) {
      if (!ctrl.signal.aborted) post({ type: 'error', message: e.message });
    }
  });
});

// ---------- PDF：自动换成 Gloss 的 PDF 阅读页 ----------
// Chrome 自带的 PDF 阅读器不让插件碰里面的文字，地址以 .pdf 结尾的网页和本地文件改用 pdf/web/viewer.html（PDF.js）打开。
// 本地文件要用户在扩展详情页打开“允许访问文件网址”；没开就不换（换了也读不到），还是用 Chrome 自带的。
// 不是 .pdf 结尾的 PDF（有的网站用 /download?id=… 这种地址）认不出来，照旧用 Chrome 自带的
const PDF_URL = /^(https?|file):\/\/[^?#]*\.pdf([?#].*)?$/i;
const VIEWER = chrome.runtime.getURL('pdf/web/viewer.html');
chrome.tabs.onUpdated.addListener(async (tabId, info) => {
  const url = info.url;
  if (!url || !PDF_URL.test(url)) return;
  if (!(await getSettings()).pdfViewer) return;
  const { pdfBypass = {} } = await chrome.storage.session.get('pdfBypass');
  if (pdfBypass[url] > Date.now()) return;
  if (url.startsWith('file:') && !(await chrome.extension.isAllowedFileSchemeAccess())) return;
  chrome.tabs.update(tabId, { url: `${VIEWER}?src=${encodeURIComponent(url)}` }).catch(() => {});
});

// 工具栏图标不显示数字角标；清掉旧版本留下的角标
chrome.runtime.onInstalled.addListener(({ reason }) => {
  chrome.action.setBadgeText({ text: '' });
  if (reason === 'install') chrome.runtime.openOptionsPage();
});

// 1.0.3 起本机默认模型从 gemma3:12b 换成 gemma4:26b（同一套题更准、快 2～5 倍）。
// 每次后台启动都检查一次，只换一次：不只靠 onInstalled（它没触发到时，设置里会一直留着已经删掉的 gemma3，查词就报“本地还没有模型”）；
// 换过之后打上记号，以后用户自己再改回 gemma3（内存小的电脑）也不会被换掉
async function migrateModel() {
  const { settings, modelMigrated } = await chrome.storage.local.get(['settings', 'modelMigrated']);
  if (modelMigrated) return;
  const patch = {};
  for (const k of ['model', 'analyzeModel', 'ytModel']) if (settings?.[k] === 'gemma3:12b') patch[k] = 'gemma4:26b';
  await chrome.storage.local.set({ modelMigrated: 1, ...(Object.keys(patch).length && { settings: { ...settings, ...patch } }) });
}
const migrated = migrateModel().catch(() => {});
