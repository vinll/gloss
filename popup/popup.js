import { getSettings, saveSettings, aiReady } from '../lib/settings.js';
import { isDue } from '../lib/srs.js';

const $ = (id) => document.getElementById(id);
const open = (path) => {
  chrome.tabs.create({ url: chrome.runtime.getURL(path) });
  window.close();
};
const send = async (type, data = {}) => (await chrome.runtime.sendMessage({ type, ...data }))?.data;

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v; // 只用于下面写死的图标
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v);
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c);
  return el;
}

const ICON_SPEAK = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H2v6h4l5 4V5z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M19 5a10 10 0 0 1 0 14"/></svg>';
const ICON_STAR = '<svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="m12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z"/></svg>';

let settings = {};

async function refreshCounts() {
  const { vocab = {} } = await chrome.storage.local.get('vocab');
  const all = Object.values(vocab);
  $('due').textContent = all.filter((v) => isDue(v)).length;
  $('total').textContent = all.length;
}

(async () => {
  settings = await getSettings();
  settings.aiReady = aiReady(settings);
  refreshCounts();
  $('highlight').checked = settings.highlightEnabled;
  $('trigger').checked = settings.triggerMode !== 'off';
  $('tip').hidden = settings.aiReady;
  showHotkey();
  fromClipboard();
})();

$('review').onclick = () => open('review/review.html');
$('list').onclick = () => open('review/review.html#list');
$('options').onclick = () => {
  chrome.runtime.openOptionsPage();
  window.close();
};
$('highlight').onchange = (e) => saveSettings({ highlightEnabled: e.target.checked });
$('trigger').onchange = (e) => saveSettings({ triggerMode: e.target.checked ? 'auto' : 'off' });

// ================= 快捷查词 =================
// 从别的软件复制英文，切回 Chrome 按快捷键（默认 ⌥⇧L）打开这个小窗：剪贴板里是新复制的英文就直接查。
// 单词、短语查词典和常用意思，一句话以上翻译。剪贴板只在打开小窗时读一次，不发到别处

// 显示实际设置的快捷键（用户可能在 chrome://extensions/shortcuts 改过）
async function showHotkey() {
  try {
    const cmd = (await chrome.commands.getAll()).find((c) => c.name === '_execute_action');
    if (cmd?.shortcut) $('hotkey').textContent = cmd.shortcut;
    else $('hotkey').hidden = true;
  } catch {
    $('hotkey').hidden = true;
  }
}

// 看起来是英文：有字母，中日韩文字不到两成，不是网址、邮箱
function englishText(t) {
  const s = t.replace(/\s+/g, ' ').trim();
  if (!s || s.length > 1500 || !/[A-Za-z]/.test(s)) return '';
  if (/^(https?:\/\/|www\.)\S+$|^\S+@\S+\.\S+$/.test(s)) return '';
  const cjk = (s.match(/[　-鿿＀-￯]/g) || []).length;
  return cjk > s.length * 0.2 ? '' : s;
}

async function fromClipboard() {
  let text = '';
  try {
    text = englishText(await navigator.clipboard.readText());
  } catch {
    // 没有读剪贴板的权限或读不到：直接输入
  }
  $('q').focus();
  if (!text) return;
  $('q').value = text;
  // 同一段剪贴板内容只自动查一次：不然每次打开小窗都会多算一次“查过”
  const { quickLast } = await chrome.storage.local.get('quickLast');
  if (quickLast === text) return $('q').select();
  chrome.storage.local.set({ quickLast: text });
  run(text);
}

$('qForm').onsubmit = (e) => {
  e.preventDefault();
  const text = englishText($('q').value);
  if (!text) return showRes(h('div', { class: 'rnote' }, '请输入英文单词或句子'));
  chrome.storage.local.set({ quickLast: text });
  run(text);
};

let seq = 0;
let port = null;
function stop() {
  try {
    port?.disconnect();
  } catch {}
  port = null;
}

function showRes(...children) {
  $('res').replaceChildren(...children);
  $('res').hidden = false;
}

// 单词、短语（6 个词以内、中间没有句号问号）按查词处理，其余翻译
function run(text) {
  const clean = text.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9']+$/g, '');
  const n = clean.split(' ').length;
  if (clean && n <= 6 && !/[.?!;:]\s/.test(clean)) lookupWord(clean);
  else translate(text);
}

function streamAI(payload, onUpdate, onError) {
  stop();
  const p = chrome.runtime.connect({ name: 'ai' });
  port = p;
  let text = '';
  p.onMessage.addListener((m) => {
    if (p !== port) return;
    if (m.type === 'delta') onUpdate((text += m.text));
    else if (m.type === 'done') {
      onUpdate(m.text);
      stop();
    } else if (m.type === 'error') {
      onError(m.message);
      stop();
    }
  });
  p.postMessage(payload);
}

const skeleton = () => h('div', { class: 'sk' }, h('i'), h('i'), h('i'));
const noAi = () => h('div', { class: 'rnote' }, '在设置里填写 AI 接口后，这里会显示常用意思和翻译');

function defLines(translation) {
  return translation.split('\n').filter(Boolean).map((line) => {
    const m = line.match(/^((?:[a-z]+\.\s*)+)(.*)$/i);
    return m ? h('div', { class: 'def' }, h('span', { class: 'pos' }, m[1].trim()), m[2]) : h('div', { class: 'def' }, line);
  });
}

async function lookupWord(word) {
  const my = ++seq;
  const single = !word.includes(' ');
  const phEl = h('span', { class: 'ph' });
  const star = h('button', { class: 'star', title: '加入生词本', html: ICON_STAR });
  const cntEl = h('span', { class: 'cnt', hidden: '' });
  const baseEl = h('div', { class: 'base', hidden: '' });
  const defsEl = h('div', { class: 'defs' });
  const aiBody = skeleton();
  showRes(
    h('div', { class: 'rh' }, h('div', { class: 'wt' }, h('span', { class: 'w' }, word), phEl),
      h('button', { title: '发音', html: ICON_SPEAK, onclick: () => send('speak', { text: word }) }), star),
    cntEl, baseEl, defsEl,
    h('div', { class: 'ai' }, h('div', { class: 'label' }, '常用意思'), settings.aiReady ? aiBody : noAi()));

  if (settings.aiReady) {
    streamAI({ kind: 'word', word, sentence: '' }, (text) => {
      if (my !== seq) return;
      const [first = '', ...rest] = text.split('\n').filter((l) => l.trim());
      const m = first.match(/^([a-z]+\.)\s*(.+)$/i);
      aiBody.replaceChildren(m ? h('div', { class: 'gloss' }, h('span', { class: 'pos' }, m[1]), m[2]) : h('div', { class: 'gloss' }, first), rest.length ? h('p', {}, rest.join(' ')) : '');
    }, (msg) => my === seq && aiBody.replaceChildren(h('div', { class: 'err' }, msg)));
  }
  if (settings.autoSpeakWord) send('speak', { text: word });

  const r = await send('lookup', { word });
  if (my !== seq || !r) return;
  if (r.lookups) {
    cntEl.hidden = false;
    cntEl.textContent = `第 ${r.lookups} 次查`;
    cntEl.classList.toggle('many', r.lookups >= 3);
  }
  if (r.found) {
    phEl.textContent = r.phonetic ? `/${r.phonetic}/` : r.basePhonetic ? `/${r.basePhonetic}/` : '';
    if (r.base && r.base !== r.word) {
      baseEl.hidden = false;
      baseEl.replaceChildren('原形 ', h('b', {}, r.base));
    }
    defsEl.replaceChildren(...defLines(r.translation || r.baseTranslation || ''));
  } else {
    defsEl.replaceChildren(h('div', { class: 'rnote' }, '离线词典未收录，参考下方常用意思'));
  }

  // 生词本：和网页上查词一样，开着“自动加入生词本”时，查到的单词自动加入；★ 可以手动加入、移出
  const headword = r.headword || (single ? null : word.toLowerCase());
  let inVocab = !!r.inVocab;
  const paint = () => {
    star.classList.toggle('on', inVocab);
    star.title = inVocab ? '移出生词本' : '加入生词本';
  };
  const add = async () => {
    const isBase = headword === r.base;
    await send('addWord', { data: { word: headword, phonetic: (isBase ? r.basePhonetic : r.phonetic) || '', meaning: (isBase ? r.baseTranslation : r.translation) || '' } });
    inVocab = true;
    paint();
    refreshCounts();
  };
  star.onclick = async () => {
    if (inVocab) {
      await send('removeWord', { word: headword });
      inVocab = false;
      paint();
      refreshCounts();
    } else add();
  };
  if (!headword) star.hidden = true;
  else if (!inVocab && settings.autoAddWord && single && r.found) add();
  paint();
}

function translate(text) {
  const my = ++seq;
  const body = skeleton();
  showRes(
    h('div', { class: 'rh' }, h('div', { class: 'wt' }, h('span', { class: 'label', style: 'font-size:11px;font-weight:600;letter-spacing:.08em;color:var(--accent)' }, '翻译')),
      h('button', { title: '朗读原文', html: ICON_SPEAK, onclick: () => send('speak', { text }) })),
    h('div', { class: 'src' }, text),
    settings.aiReady ? body : noAi());
  if (!settings.aiReady) return;
  if (settings.autoSpeakSentence && text.length < 300) send('speak', { text });
  streamAI({ kind: 'sentence', text }, (t) => my === seq && body.replaceChildren(h('div', { class: 'tr' }, t)),
    (msg) => my === seq && body.replaceChildren(h('div', { class: 'err' }, msg)));
}

window.addEventListener('unload', stop);
