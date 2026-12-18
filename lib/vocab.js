// 生词本：所有写入都排队执行，避免多个标签页同时写丢数据
import { newCard, review, isDue, TOTAL_STAGES } from './srs.js';

const MAX_CONTEXTS = 10;
let chain = Promise.resolve();

function withVocab(fn) {
  const p = chain.then(async () => {
    const { vocab = {} } = await chrome.storage.local.get('vocab');
    const result = await fn(vocab);
    await chrome.storage.local.set({ vocab });
    return result;
  });
  chain = p.catch(() => {});
  return p;
}

export async function getVocab() {
  const { vocab = {} } = await chrome.storage.local.get('vocab');
  return vocab;
}

export function addWord({ word, phonetic = '', meaning = '', context = null }) {
  return withVocab((vocab) => {
    const now = Date.now();
    const item = (Object.hasOwn(vocab, word) && vocab[word]) || { word, phonetic, meaning, contexts: [], addedAt: now, ...newCard(now) };
    if (phonetic) item.phonetic = phonetic;
    if (meaning) item.meaning = meaning;
    if (context?.sentence && !item.contexts.some((c) => c.sentence === context.sentence)) {
      item.contexts.unshift({ ...context, time: now });
      item.contexts.length = Math.min(item.contexts.length, MAX_CONTEXTS);
    }
    vocab[word] = item;
    return item;
  });
}

export function setContextGloss(word, sentence, gloss) {
  return withVocab((vocab) => {
    const ctx = !Object.hasOwn(vocab, word) ? null : vocab[word].contexts.find((c) => c.sentence === sentence);
    if (ctx) ctx.gloss = gloss;
  });
}

export function removeWord(word) {
  return withVocab((vocab) => {
    delete vocab[word];
  });
}

// ---------- 生词本管理（只给插件自己的页面用） ----------
const MAX_TEXT = 2000;
const str = (x, max = MAX_TEXT) => (typeof x === 'string' ? x.slice(0, max) : '');
const num = (x, d) => (Number.isFinite(x) ? x : d);

// 批量改：master 标为已掌握；relearn 从头学（马上进入待复习，复习次数保留）；edit 改释义和笔记（一次一个词）
export function updateWords(words, action, data = {}) {
  return withVocab((vocab) => {
    const now = Date.now();
    let n = 0;
    for (const w of words) {
      if (!Object.hasOwn(vocab, w)) continue;
      const v = vocab[w];
      if (action === 'master') Object.assign(v, { mastered: true, due: null, stage: TOTAL_STAGES });
      else if (action === 'relearn') Object.assign(v, { mastered: false, stage: 0, due: now });
      else if (action === 'edit') {
        if (typeof data.meaning === 'string') v.meaning = str(data.meaning).trim();
        if (typeof data.note === 'string') v.note = str(data.note).trim();
      } else continue;
      n++;
    }
    return n;
  });
}

// 批量删，返回删掉的词（页面用来撤销）
export function removeWords(words) {
  return withVocab((vocab) => {
    const removed = [];
    for (const w of words) if (Object.hasOwn(vocab, w)) {
      removed.push(vocab[w]);
      delete vocab[w];
    }
    return removed;
  });
}

export function removeContext(word, sentence) {
  return withVocab((vocab) => {
    if (!Object.hasOwn(vocab, word)) return false;
    const v = vocab[word];
    const before = v.contexts.length;
    v.contexts = v.contexts.filter((c) => c.sentence !== sentence);
    return v.contexts.length < before;
  });
}

// 导入的数据来自文件，逐项检查、只留认识的字段
function cleanItem(raw, now) {
  const word = str(raw?.word, 80).trim().toLowerCase().replace(/\s+/g, ' ');
  if (!/^[a-z][a-z' .-]{0,79}$/.test(word)) return null; // 只收英文单词和短语，和手动添加一样
  const contexts = (Array.isArray(raw.contexts) ? raw.contexts : [])
    .filter((c) => c && typeof c.sentence === 'string' && c.sentence.trim())
    .slice(0, MAX_CONTEXTS)
    .map((c) => {
      const o = { sentence: str(c.sentence).trim(), time: num(c.time, now) };
      if (typeof c.gloss === 'string') o.gloss = str(c.gloss, 200);
      if (typeof c.url === 'string' && /^https?:\/\//.test(c.url)) o.url = str(c.url, 1000);
      if (typeof c.title === 'string') o.title = str(c.title, 300);
      return o;
    });
  const card = newCard(now);
  const item = {
    word, phonetic: str(raw.phonetic, 100), meaning: str(raw.meaning), contexts,
    addedAt: num(raw.addedAt, now),
    stage: Math.min(TOTAL_STAGES, Math.max(0, Math.floor(num(raw.stage, card.stage)))),
    due: raw.due === null ? null : num(raw.due, card.due),
    reviews: Math.max(0, Math.floor(num(raw.reviews, 0))),
    lapses: Math.max(0, Math.floor(num(raw.lapses, 0))),
    mastered: raw.mastered === true,
    lastReview: num(raw.lastReview, null),
  };
  if (item.mastered) item.due = null;
  else if (item.due == null) item.due = card.due;
  if (typeof raw.note === 'string' && raw.note.trim()) item.note = str(raw.note).trim();
  return item;
}

// restore：撤销删除，原样放回；merge：导入备份，没有的词加进来，已有的词保留自己的复习进度，只补原句、空着的释义和笔记
export function putWords(items, mode = 'merge') {
  return withVocab((vocab) => {
    const now = Date.now();
    let added = 0, merged = 0;
    for (const raw of Array.isArray(items) ? items : []) {
      const it = cleanItem(raw, now);
      if (!it) continue;
      if (mode === 'restore' || !Object.hasOwn(vocab, it.word)) {
        if (!Object.hasOwn(vocab, it.word)) added++;
        vocab[it.word] = it;
        continue;
      }
      const v = vocab[it.word];
      for (const c of it.contexts) if (!v.contexts.some((x) => x.sentence === c.sentence)) v.contexts.push(c);
      v.contexts.sort((a, b) => (b.time || 0) - (a.time || 0));
      v.contexts.length = Math.min(v.contexts.length, MAX_CONTEXTS);
      if (!v.meaning && it.meaning) v.meaning = it.meaning;
      if (!v.phonetic && it.phonetic) v.phonetic = it.phonetic;
      if (!v.note && it.note) v.note = it.note;
      v.addedAt = Math.min(v.addedAt || now, it.addedAt);
      merged++;
    }
    return { added, merged };
  });
}

export function reviewWord(word, grade) {
  return withVocab((vocab) => {
    if (!Object.hasOwn(vocab, word)) return null;
    vocab[word] = { ...vocab[word], ...review(vocab[word], grade) };
    return vocab[word];
  });
}

export async function dueCount() {
  const vocab = await getVocab();
  const now = Date.now();
  return Object.values(vocab).filter((v) => isDue(v, now)).length;
}
