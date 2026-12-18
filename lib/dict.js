// 内置离线词典（ECDICT）：常用词 dict.json 启动就加载；生僻词 dict-ext.json 查不到时才加载；
// 新词、网络用语、人名地名品牌 dict-more.json（yolo、emoji、Obama、Brexit…）前两层都查不到时才加载
let dict = null;
let ext = null;
let extLoading = null;
let more = null;
let moreLoading = null;
let lemma = null;
let inverse = null;
let loading = null;

async function fetchJSON(path) {
  const res = await fetch(chrome.runtime.getURL(path));
  return res.json();
}

export function loadDict() {
  if (!loading) {
    loading = Promise.all([fetchJSON('data/dict.json'), fetchJSON('data/lemma.json')]).then(([d, l]) => {
      dict = d;
      lemma = l;
    });
  }
  return loading;
}

function loadExt() {
  if (!extLoading) extLoading = fetchJSON('data/dict-ext.json').then((e) => (ext = e));
  return extLoading;
}

function loadMore() {
  if (!moreLoading) moreLoading = fetchJSON('data/dict-more.json').then((m) => (more = m));
  return moreLoading;
}

// 测试用：直接注入数据
export function setDictData(d, l, e = {}, m = {}) {
  dict = d;
  lemma = l;
  ext = e;
  extLoading = Promise.resolve();
  more = m;
  moreLoading = Promise.resolve();
  inverse = null;
  loading = Promise.resolve();
}

// JSON 对象带原型链，“constructor”这类词会取到原型上的属性，查询一律用 own
const own = (obj, k) => (Object.hasOwn(obj, k) ? obj[k] : undefined);
const get = (w) => own(dict, w) || (ext ? own(ext, w) : undefined) || (more ? own(more, w) : undefined);

const INFLECT_RE = /的(过去式|过去分词|现在分词|复数|第三人称单数|比较级|最高级)/;

export function normalize(raw) {
  return raw.toLowerCase().replace(/[’‘]/g, "'").replace(/^[^a-z]+|[^a-z]+$/g, '').replace(/\s+/g, ' ');
}

// 词典里没有的变形，用简单规则猜原形
// 按词尾规则猜可能的原形（只列候选，不查词典）
export function baseCandidates(w) {
  const c = [];
  if (w.endsWith("'s")) c.push(w.slice(0, -2));
  if (w.endsWith('ies')) c.push(w.slice(0, -3) + 'y');
  if (w.endsWith('es')) c.push(w.slice(0, -2));
  if (w.endsWith('s')) c.push(w.slice(0, -1));
  if (w.endsWith('ied')) c.push(w.slice(0, -3) + 'y');
  if (w.endsWith('ed')) c.push(w.slice(0, -2), w.slice(0, -1), w.slice(0, -3));
  if (w.endsWith('ing')) c.push(w.slice(0, -3), w.slice(0, -3) + 'e', w.slice(0, -4));
  if (w.endsWith('er')) c.push(w.slice(0, -2), w.slice(0, -1));
  if (w.endsWith('est')) c.push(w.slice(0, -3), w.slice(0, -2));
  if (w.endsWith('ly')) c.push(w.slice(0, -2));
  return c.filter((x) => x.length > 1);
}

// 是不是词典里独立收录的词（常用和扩展两层）
export function hasEntry(w) {
  return !!(own(dict, w) || (ext && own(ext, w)));
}

function guessBase(w) {
  return baseCandidates(w).find((x) => get(x)) || null;
}

export async function lookup(raw) {
  await loadDict();
  const word = normalize(raw);
  if (!word) return null;
  const lemmaBase = own(lemma, word);
  // 常用词库里找不到这个词（或它的原形），才加载生僻词库
  const foundInCore = own(dict, word) || (lemmaBase && own(dict, lemmaBase)) || guessBase(word);
  if (!ext && !foundInCore) await loadExt();
  // 前两层都没有（连原形也没有）：再加载第三层
  if (!more && !get(word) && !(lemmaBase && get(lemmaBase)) && !guessBase(word)) await loadMore();
  const entry = get(word);
  let base = lemmaBase || null;
  if (base && !get(base)) base = null;
  if (!entry && !base) base = guessBase(word);
  const baseEntry = base ? get(base) : null;
  // 生词本里存原形：本词没有独立释义，或者释义只是“xx的过去式”这类
  const headword = baseEntry && (!entry || INFLECT_RE.test(entry[1])) ? base : entry ? word : null;
  return {
    word,
    found: !!(entry || baseEntry),
    phonetic: entry ? entry[0] : '',
    translation: entry ? entry[1] : '',
    base,
    basePhonetic: baseEntry ? baseEntry[0] : '',
    baseTranslation: baseEntry ? baseEntry[1] : '',
    headword,
  };
}

// 一个原形的所有变形，用于网页高亮
export async function formsOf(word) {
  await loadDict();
  if (!inverse) {
    inverse = new Map();
    for (const [form, base] of Object.entries(lemma)) {
      if (!inverse.has(base)) inverse.set(base, []);
      inverse.get(base).push(form);
    }
  }
  return inverse.get(word) || [];
}

// 从词典释义取一个最短的中文义项，例如 “vt. 放弃, 抛弃” -> “放弃”
export function shortGloss(translation) {
  if (!translation) return '';
  const line = translation.split('\n').find((l) => !l.startsWith('[')) || translation.split('\n')[0];
  const pos = (line.match(/^([a-z]+\.)/i) || [])[1];
  const body = line.replace(/^([a-z]+\.\s*)+/i, '').replace(/[（(][^）)]*[）)]/g, '').trim();
  let first = body.split(/[,，;；/]/)[0].trim();
  if (first.length > 10) first = first.slice(0, 10) + '…';
  return first && pos ? `${pos} ${first}` : first;
}
