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
function contextBlock(word, c, onRemove) {
  const meta = [];
  if (c.gloss) {
    const m = c.gloss.match(/^([a-z]+\.)\s*(.+)$/i);
    meta.push(h('span', {}, '句中 ', m ? h('span', { class: 'gpos' }, m[1]) : null, h('b', {}, m ? m[2] : c.gloss)));
  }
  if (c.time) meta.push(h('span', {}, fmtDate(c.time)));
  if (c.url) meta.push(h('a', { href: c.url, target: '_blank', rel: 'noopener', title: c.url }, c.title || new URL(c.url).hostname));
  return h('div', { class: 'ctx-item' },
    onRemove ? h('button', { class: 'ctx-del', title: '删掉这个原句', 'aria-label': '删掉这个原句', onclick: onRemove }, '×') : null,
    h('div', { class: 'sent' }, markSentence(c.sentence, word)),
    meta.length ? h('div', { class: 'ctx-meta' }, meta.flatMap((m, i) => (i ? [h('span', { class: 'dot' }, '·'), m] : [m]))) : null);
}

const SHOW_CONTEXTS = 2;
function contextList(v) {
  const list = (v.contexts || []).filter((c) => c.sentence);
  if (!list.length) return null;
  const block = (c) => contextBlock(v.word, c, async () => {
    await send('removeContext', { word: v.word, sentence: c.sentence });
    await reload();
  });
  const wrap = h('div', { class: 'ctxs' }, list.slice(0, SHOW_CONTEXTS).map(block));
  if (list.length > SHOW_CONTEXTS) {
    const more = h('button', { class: 'more' }, `还有 ${list.length - SHOW_CONTEXTS} 个句子`);
    more.onclick = () => more.replaceWith(...list.slice(SHOW_CONTEXTS).map(block));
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
  if ($('reviewView').hidden || !current || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
  if (e.code === 'Space') {
    e.preventDefault();
    if (!revealed) current.reveal();
  } else if (revealed && ['1', '2', '3'].includes(e.key)) {
    doGrade({ 1: 'again', 2: 'hard', 3: 'good' }[e.key]);
  }
});

// ---------- 列表 ----------
let selecting = false; // 批量管理模式：每个词前面有勾选框
const selected = new Set();
let shown = []; // 当前列表里显示的词（筛选、搜索之后），“全选”用
let editing = null; // 正在编辑释义的词

const SORTS = {
  new: (a, b) => b.addedAt - a.addedAt,
  old: (a, b) => a.addedAt - b.addedAt,
  az: (a, b) => a.word.localeCompare(b.word),
  looks: (a, b) => looked(b.word) - looked(a.word) || b.addedAt - a.addedAt,
  // 学习中的按下次复习时间，已掌握的排最后
  due: (a, b) => (a.mastered - b.mastered) || (a.due ?? Infinity) - (b.due ?? Infinity),
};

function matches(v, q) {
  if (!q) return true;
  return v.word.includes(q) || (v.meaning || '').toLowerCase().includes(q) || (v.note || '').toLowerCase().includes(q) ||
    (v.contexts || []).some((c) => (c.sentence || '').toLowerCase().includes(q) || (c.gloss || '').includes(q));
}

function renderStats() {
  const now = Date.now();
  const all = Object.values(vocab);
  const mastered = all.filter((v) => v.mastered).length;
  const due = all.filter((v) => isDue(v, now)).length;
  $('stats').textContent = all.length
    ? `共 ${all.length} 个 · 学习中 ${all.length - mastered} · 已掌握 ${mastered} · 现在要复习 ${due}`
    : '';
}

function renderList() {
  renderStats();
  const q = $('search').value.trim().toLowerCase();
  const f = $('filter').value;
  const now = Date.now();
  shown = Object.values(vocab)
    .filter((v) => matches(v, q))
    .filter((v) => f === 'all' || (f === 'due' && isDue(v, now)) || (f === 'mastered' && v.mastered) || (f === 'learning' && !v.mastered))
    .sort(SORTS[$('sort').value] || SORTS.new);
  for (const w of [...selected]) if (!Object.hasOwn(vocab, w)) selected.delete(w);
  renderBulkBar();
  if (!shown.length) return $('list').replaceChildren(h('div', { class: 'card empty' }, Object.keys(vocab).length ? '没有符合条件的词' : '生词本还是空的：在网页上划词查单词会自动加入，也可以在上面手动添加'));
  $('list').replaceChildren(h('div', { class: `card${selecting ? ' selecting' : ''}` }, shown.map((v) => itemRow(v, now))));
}

function itemRow(v, now) {
  const next = v.mastered ? '已掌握' : v.due <= now ? '待复习' : `${formatInterval(v.due - now)}后复习`;
  const check = selecting
    ? h('input', { type: 'checkbox', class: 'pick', 'aria-label': `选择 ${v.word}`, onchange: (e) => {
        e.target.checked ? selected.add(v.word) : selected.delete(v.word);
        renderBulkBar();
      } })
    : null;
  if (check) check.checked = selected.has(v.word);
  const body = editing === v.word ? editor(v) : [
    h('div', { class: 'm' }, meaningLines((v.meaning || '').split('\n').slice(0, 3).join('\n'))),
    v.note ? h('div', { class: 'note' }, v.note) : null,
    contextList(v),
  ];
  return h('div', { class: 'item', 'data-word': v.word },
    check,
    h('div', { class: 'main' },
      h('div', { class: 'w' }, h('span', { class: 'word' }, v.word),
        v.phonetic ? h('span', { class: 'ph' }, `/${v.phonetic}/`) : null,
        iconButton(SPEAKER_ICON, '发音', () => speak(v.word))),
      body),
    h('div', { class: 'meta' },
      stageDots(v),
      h('div', { class: next === '待复习' ? 'due' : '' }, next),
      h('div', { class: 'added' }, `${fmtDate(v.addedAt)}加入`),
      looked(v.word) ? h('div', { class: looked(v.word) >= 3 ? 'looks many' : 'looks', title: '在网页或字幕里弹出这个词的次数' }, `查过 ${looked(v.word)} 次`) : null,
      h('div', { class: 'acts' },
        h('button', { onclick: () => { editing = v.word; renderList(); } }, '编辑'),
        v.mastered
          ? h('button', { title: '从第一轮重新开始复习', onclick: () => bulk('relearn', [v.word]) }, '重新学习')
          : h('button', { title: '不再安排复习', onclick: () => bulk('master', [v.word]) }, '已掌握'),
        h('button', { class: 'del', onclick: () => bulk('delete', [v.word]) }, '删除'))));
}

// 编辑释义和笔记
function editor(v) {
  const meaning = h('textarea', { rows: '3', placeholder: '释义（每行一个，例如 v. 放弃）' });
  meaning.value = v.meaning || '';
  const note = h('textarea', { rows: '2', placeholder: '笔记：搭配、例句、容易混的词……' });
  note.value = v.note || '';
  const save = async () => {
    await send('updateWords', { words: [v.word], action: 'edit', data: { meaning: meaning.value, note: note.value } });
    editing = null;
    await reload();
  };
  const cancel = () => { editing = null; renderList(); };
  const wrap = h('div', { class: 'editor' },
    h('label', {}, '释义', meaning),
    h('label', {}, '笔记', note),
    h('div', { class: 'row' }, h('button', { class: 'primary', onclick: save }, '保存'), h('button', { onclick: cancel }, '取消'),
      h('span', { class: 'muted' }, '⌘↩ 保存，Esc 取消')));
  wrap.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') cancel();
    else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) save();
  });
  setTimeout(() => meaning.focus());
  return wrap;
}

function renderBulkBar() {
  $('bulkBar').hidden = !selecting;
  $('selectMode').classList.toggle('on', selecting);
  $('selectMode').textContent = selecting ? '完成' : '批量管理';
  const inView = shown.filter((v) => selected.has(v.word)).length;
  $('selCount').textContent = selected.size ? `已选 ${selected.size} 个` : '勾选要处理的词';
  $('selAll').checked = shown.length > 0 && inView === shown.length;
  $('selAll').indeterminate = inView > 0 && inView < shown.length;
  for (const b of $('bulkBar').querySelectorAll('button')) b.disabled = !selected.size;
}

// 标记、删除：一个词或一批词。删除不弹确认框，删完给“撤销”
async function bulk(act, words) {
  if (!words.length) return;
  if (act === 'delete') {
    const removed = (await send('removeWords', { words })) || [];
    words.forEach((w) => selected.delete(w));
    await reload();
    toast(removed.length === 1 ? `已删除 “${removed[0].word}”` : `已删除 ${removed.length} 个词`, '撤销', async () => {
      await send('putWords', { items: removed, mode: 'restore' });
      await reload();
      toast(`已恢复 ${removed.length} 个词`);
    });
    return;
  }
  const n = (await send('updateWords', { words, action: act })) || 0;
  await reload();
  toast(act === 'master' ? `已把 ${n} 个词标为已掌握，不再安排复习` : `${n} 个词从头开始学，已放进今日复习`);
}

let toastTimer;
function toast(text, actionLabel, onAction) {
  const el = $('toast');
  el.replaceChildren(...[h('span', {}, text), actionLabel && h('button', { onclick: () => { el.hidden = true; onAction(); } }, actionLabel)].filter(Boolean));
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), actionLabel ? 8000 : 3000);
}

$('selectMode').onclick = () => {
  selecting = !selecting;
  if (!selecting) selected.clear();
  renderList();
};
$('selAll').onchange = (e) => {
  for (const v of shown) e.target.checked ? selected.add(v.word) : selected.delete(v.word);
  renderList();
};
for (const b of $('bulkBar').querySelectorAll('button')) b.onclick = () => bulk(b.dataset.act, [...selected]);

// 手动添加：先查离线词典填上音标和释义；词典里没有的照样加，加完打开编辑框自己写释义
$('addForm').onsubmit = async (e) => {
  e.preventDefault();
  const raw = $('addWord').value.trim();
  if (!raw) return;
  if (!/^[A-Za-z][A-Za-z' -]{0,60}$/.test(raw)) return toast('只能添加英文单词或短语');
  const r = (await send('dictEntry', { word: raw })) || {};
  const word = r.headword || raw.toLowerCase().replace(/\s+/g, ' ');
  if (Object.hasOwn(vocab, word)) {
    toast(`“${word}” 已经在生词本里`);
  } else {
    await send('addWord', { data: { word, phonetic: r.phonetic || r.basePhonetic || '', meaning: r.translation || r.baseTranslation || '' } });
    if (!r.found) editing = word;
    toast(r.found ? `已加入 “${word}”` : `离线词典里没有 “${word}”，已加入，写一下释义吧`);
  }
  $('addWord').value = '';
  $('search').value = '';
  $('filter').value = 'all';
  $('sort').value = 'new';
  await reload();
  document.querySelector(`.item[data-word="${CSS.escape(word)}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
};

function download(name, text, type) {
  const a = h('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
const today = () => new Date().toISOString().slice(0, 10).replace(/-/g, '');

$('export').onclick = () => {
  // 每个原句占一行；没有原句的词也占一行
  const rows = [['单词', '音标', '释义', '笔记', '查询次数', '原句', '句中意思', '原句日期', '来源', '加入时间', '状态']];
  for (const v of Object.values(vocab)) {
    const ctxs = (v.contexts || []).filter((c) => c.sentence);
    for (const c of ctxs.length ? ctxs : [{}]) {
      rows.push([v.word, v.phonetic, v.meaning, v.note || '', looked(v.word), c.sentence || '', c.gloss || '', c.time ? new Date(c.time).toLocaleString() : '',
        c.url || '', new Date(v.addedAt).toLocaleString(), v.mastered ? '已掌握' : '学习中']);
    }
  }
  download(`生词本-${today()}.csv`, '﻿' + rows.map((r) => r.map((x) => `"${String(x ?? '').replace(/"/g, '""')}"`).join(',')).join('\n'), 'text/csv');
};

// 完整备份：所有词和复习进度，可以在别的电脑上导入
$('backup').onclick = () => {
  const data = { app: 'Gloss', type: 'vocab-backup', version: 1, exportedAt: new Date().toISOString(), vocab: Object.values(vocab) };
  download(`Gloss-生词本备份-${today()}.json`, JSON.stringify(data, null, 1), 'application/json');
  toast(`已备份 ${Object.keys(vocab).length} 个词`);
};

$('importBtn').onclick = () => $('importFile').click();
$('importFile').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  let items;
  try {
    const data = JSON.parse(await file.text());
    items = Array.isArray(data) ? data : Array.isArray(data?.vocab) ? data.vocab : data && typeof data === 'object' ? Object.values(data) : null;
  } catch {
    items = null;
  }
  if (!items?.length) return toast('这个文件不是 Gloss 的生词本备份');
  const r = await send('putWords', { items, mode: 'merge' });
  await reload();
  toast(r ? `导入完成：新加 ${r.added} 个词，${r.merged} 个已有的词补上了原句` : '导入失败');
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
$('sort').onchange = renderList;

(async () => {
  await reload();
  switchTab(location.hash === '#list');
})();
