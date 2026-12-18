export const DEFAULT_SETTINGS = {
  triggerMode: 'auto',        // auto: 选中即弹出 | alt: 按住 Alt 选中才弹出 | off: 关闭划词
  autoSpeakWord: true,
  autoSpeakSentence: true,
  ttsEngine: 'kokoro',        // kokoro: 本机 Kokoro 神经网络语音 | system: 系统语音
  kokoroUrl: 'http://127.0.0.1:8880',
  kokoroVoice: 'af_heart',
  voiceName: '',              // 系统语音；空 = 自动选择美音
  speechRate: 0.9,
  autoAddWord: true,          // 查单词后自动加入生词本
  autoAnalyze: true,          // 翻译长句后自动拆解句子结构
  apiBase: 'http://localhost:11434/v1', // 默认用本机 Ollama，数据不出电脑
  apiKey: '',
  model: 'gemma4:26b',
  analyzeModel: '',           // 拆解长难句用的模型；空 = 和上面同一个
  highlightEnabled: true,
  highlightGloss: 'ai',       // ai: 句中语境释义 | dict: 词典释义 | none: 只高亮
  highlightColor: '#fbbf24',  // 网页生词高亮颜色
  maxAiGlossPerPage: 40,
  ytEnabled: true,            // YouTube 中英双语字幕
  ytShowZh: true,             // 字幕里显示中文翻译（播放器里 G 按钮的菜单可以切换）
  ytFixAsr: true,             // 自动生成的英文字幕：AI 纠正识别错误（断句总是做）
  ytWhisper: true,            // 只有自动字幕时，用本机语音识别（Parakeet）直接听写视频声音（比按文字纠错准）；名字沿用以前的 Whisper
  whisperUrl: 'http://127.0.0.1:8178', // Gloss 语音识别服务（services/stt_server.py）
  ytAi: 'same',               // same: 和上面的 AI 接口相同 | custom: 字幕单独用一个 AI
  ytApiBase: '',
  ytApiKey: '',
  ytModel: '',
  pdfViewer: true,            // 打开 .pdf 时换成 Gloss 的 PDF 阅读页（pdf/web/viewer.html），里面能划词查词
  excludedSites: '',          // 每行一个域名
};

export function isLocalBase(apiBase = '') {
  return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(apiBase.trim());
}

// AI 可用：填了 Key，或者用的是本机模型
export function aiReady(s) {
  return !!(s.apiBase && s.model && (s.apiKey || isLocalBase(s.apiBase)));
}

// YouTube 字幕用的 AI：可以和划词用的不同
export function ytAiSettings(s) {
  return s.ytAi === 'custom' ? { ...s, apiBase: s.ytApiBase, apiKey: s.ytApiKey, model: s.ytModel } : s;
}

export async function getSettings() {
  const { settings = {} } = await chrome.storage.local.get('settings');
  return { ...DEFAULT_SETTINGS, ...settings };
}

export async function saveSettings(patch) {
  const current = await getSettings();
  const settings = { ...current, ...patch };
  await chrome.storage.local.set({ settings });
  return settings;
}

// macOS 自带的搞怪/特效语音，不适合学发音
const NOVELTY = /^(Albert|Bad News|Bahh|Bells|Boing|Bubbles|Cellos|Wobble|Good News|Jester|Organ|Superstar|Trinoids|Whisper|Zarvox|Fred|Junior|Ralph|Kathy|Grandma|Grandpa|Rocko|Eddy|Flo|Reed|Sandy|Shelley)\b/i;
// 越靠前越自然：高品质（Premium/Enhanced）> 常用自然语音 > 其他
const PREFERRED = ['Ava', 'Zoe', 'Evan', 'Nathan', 'Joelle', 'Noelle', 'Tom', 'Allison', 'Susan', 'Samantha'];

export function rankVoices(voices) {
  const score = (v) => {
    const name = v.voiceName || '';
    let sc = 0;
    if (/premium|高品质/i.test(name)) sc += 300;
    else if (/enhanced|优化/i.test(name)) sc += 200;
    const i = PREFERRED.findIndex((p) => name.startsWith(p));
    if (i >= 0) sc += 100 - i;
    if (!v.remote) sc += 5; // 本地语音延迟低，且不会把文字发给 Google
    return sc;
  };
  return voices
    .filter((v) => /^en[-_]us$/i.test(v.lang || '') && !NOVELTY.test(v.voiceName || ''))
    .sort((a, b) => score(b) - score(a));
}
