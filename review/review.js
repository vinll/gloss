import { isDue, review as previewReview, formatInterval, TOTAL_STAGES } from '../lib/srs.js';

const $ = (id) => document.getElementById(id);
const send = async (type, data = {}) => (await chrome.runtime.sendMessage({ type, ...data }))?.data;

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v);
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c);
  return el;
}

let vocab = {};
let lookups = {}; // 每个词查过几次：{ 词: { n, last } }
const looked = (w) => (Object.hasOwn(lookups, w) ? lookups[w].n || 0 : 0); // 用 hasOwn：constructor 这类词不能取到原型上的东西
let queue = [];
let current = null;
let revealed = false;
let doneCount = 0;

function defs(translation) {
  return (translation || '').split('\n').filter(Boolean).map((line) => {
    const m = line.match(/^((?:[a-z]+\.\s*)+)(.*)$/i);
    return m ? h('div', { class: 'def' }, h('span', { class: 'pos' }, m[1].trim()), m[2]) : h('div', { class: 'def' }, line);
  });
}

// 把句子里的生词（含变形）标出来
function markSentence(sentence, word) {
  const re = new RegExp(`(?<![A-Za-z])(${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[a-z]*)(?![A-Za-z])`, 'i');
  const m = sentence.match(re);
  if (!m) return [sentence];
  return [sentence.slice(0, m.index), h('mark', {}, m[0]), sentence.slice(m.index + m[0].length)];
}

const SPEAKER_ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 5.5a9 9 0 0 1 0 13"/></svg>';

function iconButton(svg, title, onclick) {
  const b = h('button', { class: 'icon-btn', title, 'aria-label': title, onclick });
  b.innerHTML = svg;
  return b;
}

// 今年的日期只写月日，往年的加上年份
function fmtDate(t) {
  if (!t) return '';
  const d = new Date(t);
  const md = `${d.getMonth() + 1}月${d.getDate()}日`;
  return d.getFullYear() === new Date().getFullYear() ? md : `${d.getFullYear()}年${md}`;
}

// 词典释义：词性用灰色小标签，中文加粗
function meaningLines(translation) {
  return (translation || '').split('\n').filter(Boolean).map((line) => {
    const m = line.match(/^((?:[a-z]+\.\s*)+)(.*)$/i);
    return m
      ? h('div', { class: 'mline' }, h('span', { class: 'pos' }, m[1].trim()), h('b', {}, m[2]))
      : h('div', { class: 'mline' }, h('b', {}, line));
  });
}

// 一个原句：句子（生词标出来）+ 句中意思、日期、来源
function contextBlock(word, c) {
  const meta = [];
  if (c.gloss) {
    const m = c.gloss.match(/^([a-z]+\.)\s*(.+)$/i);
    meta.push(h('span', {}, '句中 ', m ? h('span', { class: 'gpos' }, m[1]) : null, h('b', {}, m ? m[2] : c.gloss)));
  }
  if (c.time) meta.push(h('span', {}, fmtDate(c.time)));
  if (c.url) meta.push(h('a', { href: c.url, target: '_blank', rel: 'noopener', title: c.url }, c.title || new URL(c.url).hostname));
  return h('div', { class: 'ctx-item' },
    h('div', { class: 'sent' }, markSentence(c.sentence, word)),
    meta.length ? h('div', { class: 'ctx-meta' }, meta.flatMap((m, i) => (i ? [h('span', { class: 'dot' }, '·'), m] : [m]))) : null);
}

const SHOW_CONTEXTS = 2;
function contextList(v) {
  const list = (v.contexts || []).filter((c) => c.sentence);
  if (!list.length) return null;
  const wrap = h('div', { class: 'ctxs' }, list.slice(0, SHOW_CONTEXTS).map((c) => contextBlock(v.word, c)));
  if (list.length > SHOW_CONTEXTS) {
    const more = h('button', { class: 'more' }, `还有 ${list.length - SHOW_CONTEXTS} 个句子`);
    more.onclick = () => more.replaceWith(...list.slice(SHOW_CONTEXTS).map((c) => contextBlock(v.word, c)));
    wrap.append(more);
  }
  return wrap;
}

function stageDots(item) {
  return h('span', { class: 'stage', title: `第 ${item.stage} / ${TOTAL_STAGES} 轮` },
    Array.from({ length: TOTAL_STAGES }, (_, i) => h('i', { class: i < item.stage || item.mastered ? 'on' : '' })));
}

// ---------- 复习 ----------
function buildQueue() {
  const now = Date.now();
  queue = Object.values(vocab).filter((v) => isDue(v, now)).sort((a, b) => a.due - b.due);
}

function renderCard() {
  const area = $('cardArea');
  current = queue[0];
  revealed = false;
  if (!current) {
    const upcoming = Object.values(vocab).filter((v) => !v.mastered && v.due).sort((a, b) => a.due - b.due)[0];
    area.replaceChildren(h('div', { class: 'card empty' },
      h('div', { class: 'big' }, doneCount ? `完成！本次复习了 ${doneCount} 个词` : '现在没有要复习的词'),
      upcoming ? h('div', {}, `下一个复习：${upcoming.word}，${formatInterval(upcoming.due - Date.now())}后`) :
        h('div', {}, '在网页上划词查单词，就会自动加入生词本')));
    return;
  }
  const ctx = current.contexts?.[0];
  const answer = h('div', { class: 'answer', hidden: '' },
    defs(current.meaning),
    ctx?.gloss ? h('div', { class: 'cg' }, '句中意思：', h('b', {}, ctx.gloss)) : null,
    ctx?.url ? h('div', { class: 'src' }, '来自：', h('a', { href: ctx.url, target: '_blank' }, ctx.title || ctx.url)) : null);

  const now = Date.now();
  const grade = (g, label, cls, key) => {
    const next = previewReview(current, g, now);
    const hint = next.mastered ? '已掌握' : `${formatInterval(next.due - now)}后`;
    return h('button', { class: cls, onclick: () => doGrade(g) }, `${label} `, h('kbd', {}, key), h('small', {}, hint));
  };

  const grades = h('div', { class: 'grades', hidden: '' }, grade('again', '忘了', 'again', '1'), grade('hard', '模糊', 'hard', '2'), grade('good', '记得', 'good', '3'));
  const showBtn = h('button', { class: 'primary', onclick: reveal }, '显示释义 ', h('kbd', {}, '空格'));

  area.replaceChildren(
    h('div', { class: 'progress' }, `还剩 ${queue.length} 个`),
    h('div', { class: 'card flash' },
      h('div', { class: 'word' }, current.word),
      h('div', { class: 'ph' }, current.phonetic ? `/${current.phonetic}/ ` : '', h('button', { onclick: () => speak(current.word) }, '🔊 发音')),
      ctx?.sentence ? h('div', { class: 'ctx' }, markSentence(ctx.sentence, current.word)) : null,
      answer,
      h('div', { class: 'grades', id: 'showRow' }, showBtn),
      grades));
  speak(current.word);

  function reveal() {
    revealed = true;
    answer.hidden = false;
    grades.hidden = false;
    $('showRow').hidden = true;
  }
  current.reveal = reveal;
}

function speak(text) {
  send('speak', { text });
}

// 正在提交打分时不接受新的打分：连按两下会给同一个词记两次复习，还会跳过下一张卡片
let grading = false;
async function doGrade(g) {
  if (!current || grading) return;
  grading = true;
  try {
    await send('reviewWord', { word: current.word, grade: g });
    doneCount++;
    queue.shift();
    vocab = await send('getVocab');
    renderCard();
    updateCounts();
  } finally {
    grading = false;
  }
}

document.addEventListener('keydown', (e) => {
  if ($('reviewView').hidden || !current || e.target.tagName === 'INPUT') return;
  if (e.code === 'Space') {
    e.preventDefault();
    if (!revealed) current.reveal();
  } else if (revealed && ['1', '2', '3'].includes(e.key)) {
    doGrade({ 1: 'again', 2: 'hard', 3: 'good' }[e.key]);
  }
});

// ---------- 列表 ----------
function renderList() {
  const q = $('search').value.trim().toLowerCase();
  const f = $('filter').value;
  const now = Date.now();
  const items = Object.values(vocab)
    .filter((v) => !q || v.word.includes(q) || (v.meaning || '').includes(q) ||
      (v.contexts || []).some((c) => (c.sentence || '').toLowerCase().includes(q) || (c.gloss || '').includes(q)))
    .filter((v) => f === 'all' || (f === 'due' && isDue(v, now)) || (f === 'mastered' && v.mastered) || (f === 'learning' && !v.mastered))
    .sort((a, b) => b.addedAt - a.addedAt);
  if (!items.length) return $('list').replaceChildren(h('div', { class: 'card empty' }, '没有符合条件的词'));
  $('list').replaceChildren(h('div', { class: 'card' }, items.map((v) => {
    const next = v.mastered ? '已掌握' : v.due <= now ? '待复习' : `${formatInterval(v.due - now)}后复习`;
    return h('div', { class: 'item' },
      h('div', { class: 'main' },
        h('div', { class: 'w' }, h('span', { class: 'word' }, v.word),
          v.phonetic ? h('span', { class: 'ph' }, `/${v.phonetic}/`) : null,
          iconButton(SPEAKER_ICON, '发音', () => speak(v.word))),
        h('div', { class: 'm' }, meaningLines((v.meaning || '').split('\n').slice(0, 3).join('\n'))),
        contextList(v)),
      h('div', { class: 'meta' },
        stageDots(v),
        h('div', { class: next === '待复习' ? 'due' : '' }, next),
        h('div', { class: 'added' }, `${fmtDate(v.addedAt)}加入`),
        looked(v.word) ? h('div', { class: looked(v.word) >= 3 ? 'looks many' : 'looks', title: '在网页或字幕里弹出这个词的次数' }, `查过 ${looked(v.word)} 次`) : null,
        h('button', { class: 'del', onclick: async () => { if (confirm(`从生词本删除 “${v.word}”？`)) { await send('removeWord', { word: v.word }); await reload(); } } }, '删除')));
  })));
}

$('export').onclick = () => {
  // 每个原句占一行；没有原句的词也占一行
  const rows = [['单词', '音标', '释义', '查询次数', '原句', '句中意思', '原句日期', '来源', '加入时间']];
  for (const v of Object.values(vocab)) {
    const ctxs = (v.contexts || []).filter((c) => c.sentence);
    for (const c of ctxs.length ? ctxs : [{}]) {
      rows.push([v.word, v.phonetic, v.meaning, looked(v.word), c.sentence || '', c.gloss || '', c.time ? new Date(c.time).toLocaleString() : '',
        c.url || '', new Date(v.addedAt).toLocaleString()]);
    }
  }
  const csv = '﻿' + rows.map((r) => r.map((x) => `"${String(x ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
  const a = h('a', { href: URL.createObjectURL(new Blob([csv], { type: 'text/csv' })), download: '生词本.csv' });
  a.click();
};

// ---------- 页面 ----------
function updateCounts() {
  const now = Date.now();
  const all = Object.values(vocab);
  $('dueNum').textContent = `(${all.filter((v) => isDue(v, now)).length})`;
  $('totalNum').textContent = `(${all.length})`;
}

function switchTab(list) {
  $('tabReview').classList.toggle('on', !list);
  $('tabList').classList.toggle('on', list);
  $('reviewView').hidden = list;
  $('listView').hidden = !list;
  if (list) renderList();
  else {
    buildQueue();
    renderCard();
  }
}

async function reload() {
  vocab = (await send('getVocab')) || {};
  lookups = (await send('getLookups')) || {};
  updateCounts();
  if (!$('listView').hidden) renderList();
}

$('tabReview').onclick = () => switchTab(false);
$('tabList').onclick = () => switchTab(true);
$('search').oninput = renderList;
$('filter').onchange = renderList;

(async () => {
  await reload();
  switchTab(location.hash === '#list');
})();
