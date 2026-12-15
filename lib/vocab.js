// 生词本：所有写入都排队执行，避免多个标签页同时写丢数据
import { newCard, review, isDue } from './srs.js';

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
