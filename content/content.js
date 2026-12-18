(() => {
  if (window.__ellLoaded) return;
  window.__ellLoaded = true;

  // ================= 通用 =================
  const alive = () => !!chrome.runtime?.id; // 插件重新加载后，旧页面里的脚本会失效
  function send(type, data = {}) {
    return new Promise((resolve) => {
      if (!alive()) return resolve(null);
      try {
        chrome.runtime.sendMessage({ type, ...data }, (res) => {
          if (chrome.runtime.lastError || !res) return resolve(null);
          if (!res.ok) console.warn('[Gloss]', res.error);
          resolve(res.ok ? res.data : null);
        });
      } catch {
        resolve(null);
      }
    });
  }

  function h(tag, attrs = {}, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') el.className = v;
      else if (k === 'html') el.innerHTML = v; // 只用于本文件里的固定图标
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v);
    }
    for (const c of children.flat()) if (c != null && c !== false) el.append(c);
    return el;
  }

  let settings = null;
  let excluded = false;

  function checkExcluded() {
    const host = location.hostname;
    excluded = (settings.excludedSites || '')
      .split(/[\s,]+/)
      .map((d) => d.trim().toLowerCase())
      .filter(Boolean)
      .some((d) => host === d || host.endsWith('.' + d));
  }

  // ================= 取句子（语境） =================
  const BLOCK_TAGS = new Set(
    'P DIV LI TD TH H1 H2 H3 H4 H5 H6 BLOCKQUOTE ARTICLE SECTION DD DT FIGCAPTION PRE BODY MAIN HEADER FOOTER ASIDE NAV FORM TABLE UL OL'.split(' ')
  );

  function blockOf(node) {
    let el = node.nodeType === 1 ? node : node.parentElement;
    const start = el;
    while (el && !BLOCK_TAGS.has(el.tagName)) el = el.parentElement;
    if (!el || el.textContent.length > 20000) return start || document.body;
    return el;
  }

  function cutSentence(text, pos, len) {
    const isEnd = (i) => /[.!?。！？]/.test(text[i]) && (i + 1 >= text.length || /[\s"'”’)\]]/.test(text[i + 1]));
    let s = pos;
    while (s > 0 && !isEnd(s - 1) && pos - s < 400) s--;
    let e = pos + len;
    while (e < text.length && !isEnd(e) && e - pos < 400) e++;
    return text.slice(s, Math.min(text.length, e + 1)).replace(/\s+/g, ' ').trim();
  }

  // 块里的文字，<br> 当作空格：PDF 阅读页的文字层、网页里的换行都用 <br>，直接取 textContent 会把上一行末尾和下一行开头的词粘在一起
  function textWithBreaks(node) {
    let text = '';
    const w = document.createTreeWalker(node, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (n.nodeType === 3) text += n.data;
      else if (n.tagName === 'BR') text += ' ';
    }
    return text;
  }

  function sentenceOfRange(range) {
    const block = blockOf(range.startContainer);
    if (!block.contains(range.startContainer)) return '';
    const pre = document.createRange();
    pre.selectNodeContents(block);
    pre.setEnd(range.startContainer, range.startOffset);
    const pos = textWithBreaks(pre.cloneContents()).length;
    return cutSentence(textWithBreaks(block), pos, range.toString().length);
  }

  function sentenceOfElement(el) {
    const r = document.createRange();
    r.selectNodeContents(el);
    return sentenceOfRange(r);
  }

  // ================= 弹窗 =================
  const ICON_SPEAK =
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H2v6h4l5 4V5z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M19 5a10 10 0 0 1 0 14"/></svg>';
  const ICON_STAR =
    '<svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="m12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z"/></svg>';
  const ICON_CLOSE =
    '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>';

  const POPUP_CSS = `
    :host { all: initial; }
    .box {
      --bg: #ffffff; --fg: #1c1917; --fg2: #57534e; --muted: #a8a29e; --line: rgba(28, 25, 23, .09);
      --chip: #f5f5f4; --hover: #f5f5f4; --accent: #0f766e; --accent-bg: #f0f7f6; --amber: #d97706; --err: #b91c1c;
      position: absolute; width: 360px; max-width: calc(100vw - 16px); box-sizing: border-box;
      background: var(--bg); color: var(--fg); border: 1px solid var(--line); border-radius: 14px;
      box-shadow: 0 1px 2px rgba(0,0,0,.04), 0 16px 40px -12px rgba(0,0,0,.22);
      padding: 14px 16px 16px; text-align: left;
      font: 14px/1.6 -apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", "Microsoft YaHei", sans-serif;
      -webkit-font-smoothing: antialiased; animation: pop .16s cubic-bezier(.2,.8,.2,1);
    }
    .box[hidden] { display: none; }
    @keyframes pop { from { opacity: 0; transform: translateY(4px) scale(.985); } to { opacity: 1; transform: none; } }

    .hd { display: flex; align-items: center; gap: 2px; min-height: 30px; }
    /* 单词和音标一组：放不下时音标换到下一行，单词保持完整；只有一整行都放不下的超长词才断开 */
    .wt { flex: 1; min-width: 0; display: flex; flex-wrap: wrap; align-items: baseline; column-gap: 10px; }
    .word { font: 600 22px/1.25 "New York", "Iowan Old Style", Charter, Georgia, serif; letter-spacing: -.01em; overflow-wrap: anywhere; }
    .ph { color: var(--fg2); font-size: 13px; white-space: nowrap; }
    .title { font-size: 12px; font-weight: 600; letter-spacing: .08em; color: var(--muted); }
    .sp { flex: 1; }
    .cnt { display: inline-block; margin: 1px 0 2px; padding: 0 8px; border-radius: 999px; font-size: 11.5px; line-height: 19px; white-space: nowrap;
      color: var(--muted); background: var(--chip); }
    .cnt[hidden] { display: none; }
    .cnt.many { color: var(--amber); background: color-mix(in srgb, var(--amber) 12%, transparent); font-weight: 600; }
    button { all: unset; cursor: pointer; width: 28px; height: 28px; display: inline-flex; align-items: center; justify-content: center;
      border-radius: 8px; color: var(--muted); transition: background .12s, color .12s; flex: none; }
    button:hover { background: var(--hover); color: var(--fg); }
    button:active { transform: scale(.94); }
    .star { fill: none; }
    .star.on { color: var(--amber); fill: currentColor; }
    .base { font-size: 12px; color: var(--fg2); margin-top: 2px; }
    .base b { font-weight: 600; color: var(--fg); }

    .defs { margin-top: 10px; display: grid; gap: 5px; }
    .def { display: flex; gap: 8px; align-items: baseline; font-size: 13.5px; line-height: 1.55; color: var(--fg); }
    .pos { flex: none; min-width: 26px; text-align: center; font: 500 11px/19px ui-monospace, "SF Mono", Menlo, monospace;
      color: var(--fg2); background: var(--chip); border-radius: 5px; padding: 0 5px; }
    .note { font-size: 13px; color: var(--muted); }

    .ai { margin-top: 12px; padding: 10px 12px 11px; background: var(--accent-bg); border-radius: 10px; }
    .label { display: flex; align-items: center; gap: 6px; font-size: 11px; font-weight: 600; letter-spacing: .08em; color: var(--accent); margin-bottom: 3px; }
    .label::before { content: ""; width: 5px; height: 5px; border-radius: 50%; background: currentColor; }
    .gloss { font-size: 16px; font-weight: 600; color: var(--accent); line-height: 1.45; display: flex; align-items: baseline; gap: 7px; }
    .gloss .pos { position: relative; top: -1px; }
    .ai p { margin: 2px 0 0; font-size: 13px; color: var(--fg2); }
    .err { color: var(--err); font-size: 13px; }
    .link { color: var(--accent); cursor: pointer; text-decoration: underline; text-underline-offset: 2px; }

    .orig { margin: 8px 0 10px; padding-left: 10px; border-left: 2px solid var(--line);
      font: italic 15px/1.55 "New York", "Iowan Old Style", Charter, Georgia, serif; color: var(--fg2);
      max-height: 140px; overflow-y: auto; }
    .trans { font-size: 15px; line-height: 1.7; color: var(--fg); }

    .box.wide { width: 440px; max-height: calc(100vh - 16px); overflow-y: auto; overscroll-behavior: contain; }
    .tools { margin-top: 10px; }
    button.txt { width: auto; height: 26px; padding: 0 10px; gap: 5px; font-size: 12.5px; font-weight: 600;
      color: var(--accent); background: var(--accent-bg); border-radius: 7px; }
    button.txt:hover { color: var(--accent); filter: brightness(.97); }
    .an { margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--line); }
    .an .struct { font-size: 13px; line-height: 1.6; color: var(--fg2); }
    .an .sub { font-size: 11px; font-weight: 600; letter-spacing: .08em; color: var(--muted); margin: 12px 0 5px; }
    .an .key { font: 600 15px/1.5 "New York", "Iowan Old Style", Charter, Georgia, serif; color: var(--fg); }
    .an .key i { font-style: normal; color: var(--muted); font-weight: 400; margin: 0 6px; }
    .an .key + .zh { font-size: 13px; color: var(--fg2); margin-top: 1px; }
    .chunks { display: grid; gap: 4px; }
    .chunk { padding: 5px 10px 6px; border-left: 3px solid var(--line); border-radius: 0 8px 8px 0; transition: background .12s; }
    .chunk:hover { background: var(--hover); }
    .chunk.main { border-left-color: var(--accent); }
    .chunk .en { font: 14.5px/1.45 "New York", "Iowan Old Style", Charter, Georgia, serif; color: var(--fg); cursor: pointer; }
    .chunk .zh { font-size: 13px; line-height: 1.5; color: var(--fg2); margin-top: 1px; }
    .chunk .role { font-size: 11.5px; line-height: 1.5; color: var(--accent); }
    .chunk:not(.main) .role { color: var(--muted); }
    .notes { margin: 0; padding-left: 18px; font-size: 13px; line-height: 1.6; color: var(--fg2); }
    .notes li { margin: 2px 0; }
    .notes li::marker { color: var(--muted); }
    .typing { display: inline-flex; gap: 4px; margin-top: 8px; }
    .typing i { width: 5px; height: 5px; border-radius: 50%; background: var(--muted); animation: blink 1s infinite; }
    .typing i:nth-child(2) { animation-delay: .2s; } .typing i:nth-child(3) { animation-delay: .4s; }
    @keyframes blink { 0%, 100% { opacity: .25; } 50% { opacity: 1; } }
    .orig .k { color: var(--fg); font-weight: 600; font-style: normal; }
    .orig .seg { border-radius: 3px; transition: background .12s; }
    .orig .seg.on { background: var(--accent-bg); color: var(--fg); }

    .sk { display: grid; gap: 7px; padding: 3px 0; }
    .sk i { display: block; height: 9px; border-radius: 5px; background: linear-gradient(90deg, rgba(120,113,108,.10) 25%, rgba(120,113,108,.20) 50%, rgba(120,113,108,.10) 75%);
      background-size: 200% 100%; animation: shimmer 1.1s linear infinite; }
    .sk i:nth-child(1) { width: 42%; } .sk i:nth-child(2) { width: 78%; } .sk i:nth-child(3) { width: 64%; }
    @keyframes shimmer { from { background-position: 100% 0; } to { background-position: -100% 0; } }

    @media (prefers-color-scheme: dark) {
      .box { --bg: #1c1c1e; --fg: #f5f5f4; --fg2: #c4c0bc; --muted: #8a8580; --line: rgba(255,255,255,.10);
        --chip: rgba(255,255,255,.08); --hover: rgba(255,255,255,.08); --accent: #5eead4; --accent-bg: rgba(94,234,212,.08);
        --amber: #fbbf24; --err: #f87171;
        box-shadow: 0 1px 2px rgba(0,0,0,.3), 0 16px 40px -12px rgba(0,0,0,.6); }
    }`;

  const ui = (window.__glossUI = {
    showWord: (...a) => showWord(...a),
    showSentence: (...a) => showSentence(...a),
    hide: () => hidePopup(),
    isOpen: () => !!box && !box.hidden,
    onHide: null,
    // 生词匹配规则，YouTube 字幕用它高亮生词；ver 在生词本或高亮开关变化时加一
    vocab: () => (settings?.highlightEnabled && !excluded && regex ? { regex, termMap, glossMap } : null),
    vocabVer: 0,
  });
  let hostEl, box, port, anchorRect;
  let seq = 0;
  let lastShownText = '';

  function ensureHost() {
    // 全屏播放视频时，只有全屏元素里的内容看得见：弹窗跟着搬进去，改成按视口定位
    const parent = document.fullscreenElement || document.documentElement;
    if (hostEl?.isConnected) {
      if (hostEl.parentNode !== parent) parent.append(hostEl);
      hostEl.style.position = parent === document.documentElement ? 'absolute' : 'fixed';
      return;
    }
    hostEl = document.createElement('ell-popup-host');
    hostEl.style.cssText = 'position:absolute;top:0;left:0;width:0;height:0;z-index:2147483647;';
    const shadow = hostEl.attachShadow({ mode: 'closed' });
    shadow.append(h('style', {}, POPUP_CSS));
    box = h('div', { class: 'box', hidden: '' });
    shadow.append(box);
    parent.append(hostEl);
    hostEl.style.position = parent === document.documentElement ? 'absolute' : 'fixed';
  }

  function place(grow = false) {
    if (!box || box.hidden || !anchorRect) return;
    const pad = 8;
    const w = box.offsetWidth;
    const hgt = box.offsetHeight;
    let left = Math.min(anchorRect.left, innerWidth - w - pad);
    left = Math.max(pad, left);
    let top;
    if (grow) {
      // 内容在变长（拆解逐行出来）：不上下翻转，只在超出屏幕底部时往上挪
      top = Math.max(pad, Math.min(box.getBoundingClientRect().top, innerHeight - pad - hgt));
    } else {
      top = anchorRect.bottom + 8;
      if (top + hgt > innerHeight - pad) {
        top = anchorRect.top - hgt - 8 > pad ? anchorRect.top - hgt - 8 : Math.max(pad, innerHeight - pad - hgt);
      }
    }
    const fixed = hostEl.style.position === 'fixed';
    box.style.left = `${left + (fixed ? 0 : scrollX)}px`;
    box.style.top = `${top + (fixed ? 0 : scrollY)}px`;
  }

  function closePort() {
    const p = port;
    port = null;
    p?.onAbort?.();
    try {
      p?.disconnect();
    } catch {}
  }

  function hidePopup() {
    seq++;
    closePort();
    const wasOpen = box && !box.hidden;
    if (box) box.hidden = true;
    lastShownText = '';
    if (wasOpen) {
      send('stopSpeak'); // 卡片关了，正在读（或正在准备读）的单词、句子也停下
      ui.onHide?.();
    }
  }

  function openPopup(children, rect) {
    ensureHost();
    closePort();
    anchorRect = rect;
    box.className = 'box';
    box.replaceChildren(...children);
    box.hidden = false;
    place();
  }

  // “adj. 鹰派的” → 灰色词性标签 + 加粗意思
  function glossLine(text) {
    const m = text.match(/^([a-z]+\.)\s*(.+)$/i);
    return m ? h('div', { class: 'gloss' }, h('span', { class: 'pos' }, m[1]), m[2]) : h('div', { class: 'gloss' }, text);
  }

  function skeleton() {
    return h('div', { class: 'sk' }, h('i'), h('i'), h('i'));
  }

  function speakBtn(text) {
    return h('button', { title: '发音', html: ICON_SPEAK, onclick: () => send('speak', { text }) });
  }

  function closeBtn() {
    return h('button', { title: '关闭 (Esc)', html: ICON_CLOSE, onclick: hidePopup });
  }

  function noKeyTip() {
    return h('div', { class: 'note' }, '在 ', h('span', { class: 'link', onclick: () => send('openPage', { page: 'options' }) }, '插件设置'), ' 里填写 AI 接口后，可显示语境释义和翻译');
  }

  // 连接后台，接收流式结果
  function streamAI(payload, onUpdate, onDone, onError) {
    let text = '';
    try {
      port = chrome.runtime.connect({ name: 'ai' });
    } catch {
      return onError('插件已更新，请刷新页面');
    }
    const p = port;
    p.onAbort = () => onError(null); // 弹窗关闭或被新的划词替换
    p.onDisconnect.addListener(() => {
      if (p !== port) return;
      port = null;
      onError('连接中断了，请重新选一次');
    });
    p.onMessage.addListener((m) => {
      if (p !== port) return;
      if (m.type === 'delta') {
        text += m.text;
        onUpdate(text);
      } else if (m.type === 'done') {
        p.onAbort = null;
        onUpdate(m.text, true);
        onDone?.(m.text);
        closePort();
      } else if (m.type === 'error') {
        p.onAbort = null;
        onError(m.message);
        closePort();
      }
    });
    p.postMessage(payload);
  }

  function renderDefs(translation) {
    return translation.split('\n').map((line) => {
      const m = line.match(/^((?:[a-z]+\.\s*)+)(.*)$/i);
      return m ? h('div', { class: 'def' }, h('span', { class: 'pos' }, m[1].trim()), m[2]) : h('div', { class: 'def' }, line);
    });
  }

  // ---------- 单词 ----------
  // opts.url：生词本里记录的来源地址（YouTube 字幕会带上时间点）
  async function showWord(word, sentence, rect, opts = {}) {
    const my = ++seq;
    lastShownText = word;
    const single = !word.includes(' ');
    const phEl = h('span', { class: 'ph' });
    const star = h('button', { class: 'star', title: '加入生词本', html: ICON_STAR });
    const baseEl = h('div', { class: 'base' });
    const defsEl = h('div', { class: 'defs' });
    const aiBody = skeleton();
    const aiBox = h('div', { class: 'ai' }, h('div', { class: 'label' }, '句中意思'), aiBody);
    const cntEl = h('span', { class: 'cnt', hidden: '' });
    // 查询次数单独一行放在单词下面：放进标题行会把长单词挤成两行
    openPopup([h('div', { class: 'hd' }, h('div', { class: 'wt' }, h('span', { class: 'word' }, word), phEl), speakBtn(word), star, closeBtn()), cntEl, baseEl, defsEl, aiBox], rect);

    const state = { headword: null, inVocab: false, gloss: '', info: null, aiFailed: false };

    // 弹窗里的语境义直接给同一句里的高亮用，不再单独请求 AI
    let glossKey = null;
    const shareGloss = () => {
      if (!glossKey) return;
      if (state.gloss) {
        glossCache.set(glossKey, state.gloss);
        for (const el of waiting.get(glossKey) || []) setGloss(el, state.gloss);
        waiting.delete(glossKey);
      } else if (state.aiFailed) {
        // AI 失败或被中断：排队的高亮改走批量请求
        const els = waiting.get(glossKey) || [];
        waiting.delete(glossKey);
        els.forEach(requestGloss);
      } else if (!waiting.has(glossKey)) {
        waiting.set(glossKey, []); // AI 还在返回，高亮先排队等它
      }
    };

    // 1) 先发 AI 请求（最慢的环节先开始）
    if (settings.aiReady) {
      streamAI(
        { kind: 'word', word, sentence },
        (text) => {
          if (my !== seq) return;
          const [first, ...rest] = text.split('\n').filter((l) => l.trim());
          aiBody.replaceChildren(glossLine(first || ''), rest.length ? h('p', {}, rest.join(' ')) : '');
          place();
        },
        (text) => {
          state.gloss = (text.split('\n').find((l) => l.trim()) || '').trim();
          shareGloss();
          if (state.inVocab && state.headword && sentence) send('setContextGloss', { word: state.headword, sentence, gloss: state.gloss });
        },
        (msg) => {
          state.aiFailed = true;
          shareGloss();
          if (my !== seq) return;
          aiBody.replaceChildren(h('div', { class: 'err' }, msg));
          place();
        }
      );
    } else {
      aiBody.replaceChildren(noKeyTip());
    }

    // 2) 发音
    if (settings.autoSpeakWord) send('speak', { text: word });

    // 3) 离线词典（几毫秒）
    const r = await send('lookup', { word });
    if (my !== seq) return;
    state.info = r;
    // 第几次查这个词：第 3 次起用琥珀色提醒
    if (r?.lookups) {
      cntEl.hidden = false;
      cntEl.textContent = `第 ${r.lookups} 次查`;
      cntEl.classList.toggle('many', r.lookups >= 3);
      cntEl.title = `这是你第 ${r.lookups} 次查这个${single ? '词' : '短语'}${r.lookups >= 3 ? '，多看两眼' : ''}`;
    }
    if (r?.found) {
      phEl.textContent = r.phonetic ? `/${r.phonetic}/` : '';
      if (r.translation) defsEl.replaceChildren(...renderDefs(r.translation));
      else defsEl.replaceChildren();
      if (r.base && r.base !== r.word) {
        baseEl.replaceChildren('原形 ', h('b', {}, r.base), r.basePhonetic ? `  /${r.basePhonetic}/` : '');
        if (!r.translation) defsEl.replaceChildren(...renderDefs(r.baseTranslation));
        else defsEl.append(h('div', { class: 'base', style: 'margin-top:4px' }, h('b', {}, r.base)), ...renderDefs(r.baseTranslation));
      }
    } else {
      defsEl.replaceChildren(h('div', { class: 'note' }, '离线词典未收录，参考下方句中意思'));
    }
    state.headword = r?.headword || (single ? null : r?.word || word.toLowerCase());
    state.inVocab = !!r?.inVocab;
    if (state.headword && sentence && settings.aiReady) {
      glossKey = `${state.headword}|${sentence}`;
      shareGloss();
    }
    star.classList.toggle('on', state.inVocab);
    star.title = state.inVocab ? '移出生词本' : '加入生词本';
    place();

    const add = async () => {
      if (!state.headword) return;
      const isBase = state.headword === r?.base;
      state.inVocab = true; // 先置位：AI 结果若在保存途中返回，也会补写进生词本
      await send('addWord', {
        data: {
          word: state.headword,
          phonetic: (isBase ? r?.basePhonetic : r?.phonetic) || '',
          meaning: (isBase ? r?.baseTranslation : r?.translation) || '',
          context: sentence ? { sentence, gloss: state.gloss, url: opts.url || location.href, title: document.title } : null,
        },
      });
      if (state.gloss && sentence) send('setContextGloss', { word: state.headword, sentence, gloss: state.gloss });
      star.classList.add('on');
      star.title = '移出生词本';
    };
    star.onclick = async () => {
      if (!state.headword) return;
      if (state.inVocab) {
        await send('removeWord', { word: state.headword });
        state.inVocab = false;
        star.classList.remove('on');
        star.title = '加入生词本';
      } else add();
    };
    if (!state.headword) star.style.display = 'none';
    // 已在生词本里的词：在新句子里再查时，把这个句子也记下来（同一句不会重复记）
    else if (state.inVocab ? !!sentence : settings.autoAddWord && single && r?.found && state.headword.length > 1) add(); // 单个字母不自动收
  }

  // ---------- 句子 ----------
  // opts.translation：已经有译文（YouTube 字幕），不再请求翻译
  function showSentence(text, rect, opts = {}) {
    const my = ++seq;
    lastShownText = text;
    const body = skeleton();
    const orig = h('div', { class: 'orig' }, text);
    const an = h('div', { class: 'an', hidden: '' });
    const tools = h('div', { class: 'tools', hidden: '' }, h('button', { class: 'txt', onclick: () => analyze() }, '拆解句子'));
    openPopup([h('div', { class: 'hd' }, h('span', { class: 'title' }, '翻译'), h('span', { class: 'sp' }), speakBtn(text), closeBtn()), orig, body, tools, an], rect);
    if (settings.autoSpeakSentence) send('speak', { text });
    if (opts.translation) body.replaceChildren(h('div', { class: 'trans' }, opts.translation));
    if (!settings.aiReady) return opts.translation ? undefined : body.replaceChildren(noKeyTip());

    const words = text.split(' ').length;
    const oneSentence = (text.match(/[.!?;](?=\s+["“‘(]?[A-Z])/g) || []).length === 0;
    // 拆解是给句子用的：spinning out of control 这类短语没有主谓，模型多半回一段“无法拆解”，格式也乱，干脆不给拆解按钮
    const canAnalyze = words >= 6;
    // 6 个词以上的单句翻译完自动拆解；一次选了好几句的，给按钮让用户自己点
    const autoGo = settings.autoAnalyze && canAnalyze && oneSentence;

    function analyze() {
      tools.hidden = true;
      an.hidden = false;
      box.classList.add('wide');
      an.replaceChildren(h('div', { class: 'label' }, '句子拆解'), skeleton());
      place(true);
      streamAI(
        { kind: 'analyze', text },
        (t, done) => {
          if (my !== seq) return;
          renderAnalysis(an, orig, text, parseAnalysis(t, done), done);
          place(true);
        },
        null,
        (msg) => {
          if (my !== seq || msg === null) return;
          an.replaceChildren(h('div', { class: 'label' }, '句子拆解'), h('div', { class: 'err' }, msg));
          place(true);
        }
      );
    }

    const afterTranslation = () => {
      if (my !== seq) return;
      if (autoGo) analyze();
      else if (canAnalyze) {
        tools.hidden = false;
        place(true);
      }
    };
    if (opts.translation) return afterTranslation();

    streamAI(
      { kind: 'sentence', text },
      (t) => {
        if (my !== seq) return;
        body.replaceChildren(h('div', { class: 'trans' }, t));
        place(true);
      },
      () => {
        if (my !== seq) return;
        // 等这一路连接收尾后再开下一路
        setTimeout(afterTranslation);
      },
      (msg) => {
        if (my !== seq) return;
        body.replaceChildren(h('div', { class: 'err' }, msg));
        place(true);
      }
    );
  }

  // ---------- 长难句拆解 ----------
  // 模型按行输出：结构|… / 主干|a / b / c|中文 / 意群|原文|作用|中文 / 要点|…；还没写完的最后一行先不解析
  function parseAnalysis(text, done) {
    const lines = text.split('\n');
    if (!done) lines.pop();
    const a = { struct: '', main: null, chunks: [], notes: [], raw: text };
    for (const raw of lines) {
      const line = raw.trim().replace(/^[-*•\d.、\s]+(?=[^\s|])/, '').replace(/\*\*/g, '');
      const p = line.split(/\s*[|｜]\s*/);
      const tag = p[0].replace(/[:：]$/, '');
      if (tag === '结构' && p[1]) a.struct = p.slice(1).join('，');
      else if (tag === '主干' && p.length >= 3) {
        a.main = { pieces: p[1].split(/\s*[\/…]+\s*|\.\.\./).map((x) => x.trim()).filter((x) => x.length > 1), zh: p.slice(2).join('，') };
      } else if (tag === '意群' && p.length >= 4) a.chunks.push({ en: p[1], role: p[2], zh: p.slice(3).join('，') });
      else if (tag === '意群' && p.length === 3) a.chunks.push({ en: p[1], role: '', zh: p[2] });
      else if (tag === '要点' && p[1]) a.notes.push(p.slice(1).join('，'));
    }
    return a;
  }

  // 只换引号、只改大小写，长度不变，下标能对回原文
  const fold = (t) => t.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').toLowerCase();
  const isLetter = (c) => !!c && /[a-z0-9]/i.test(c);

  // 在原句里找一段，要求前后不是字母（避免 is 匹配到 this）
  function findIn(hay, needle, from) {
    const n = fold(needle.replace(/^[\s,;:]+|[\s.,;:…]+$/g, ''));
    if (!n) return null;
    for (let i = hay.indexOf(n, from); i >= 0; i = hay.indexOf(n, i + 1)) {
      if (!isLetter(hay[i - 1]) && !isLetter(hay[i + n.length])) return [i, i + n.length];
    }
    return null;
  }

  function renderAnalysis(wrap, orig, text, a, done) {
    const hay = fold(text);
    const segOf = new Array(text.length).fill(-1);
    const isKey = new Array(text.length).fill(false);

    // 意群按顺序对回原句
    let from = 0;
    a.chunks.forEach((c, i) => {
      const r = findIn(hay, c.en, from) || findIn(hay, c.en, 0);
      if (!r) return;
      for (let k = r[0]; k < r[1]; k++) if (segOf[k] < 0) segOf[k] = i;
      from = r[1];
    });
    // 主干各块加粗；含主干的意群算主句部分
    from = 0;
    const keyRanges = [];
    for (const piece of a.main?.pieces || []) {
      const r = findIn(hay, piece, from) || findIn(hay, piece, 0);
      if (!r) continue;
      keyRanges.push(r);
      for (let k = r[0]; k < r[1]; k++) isKey[k] = true;
      from = r[1];
    }
    const chunkIsMain = a.chunks.map((c, i) =>
      /^主句|主干/.test(c.role) || keyRanges.some(([s0, e0]) => segOf.slice(s0, e0).includes(i)));

    // 原句：按（属于哪个意群, 是否主干）切成小段
    if (a.chunks.length || keyRanges.length) {
      const parts = [];
      let start = 0;
      for (let k = 1; k <= text.length; k++) {
        if (k < text.length && segOf[k] === segOf[start] && isKey[k] === isKey[start]) continue;
        const piece = text.slice(start, k);
        const cls = [segOf[start] >= 0 ? 'seg' : '', isKey[start] ? 'k' : ''].filter(Boolean).join(' ');
        parts.push(cls ? h('span', { class: cls, 'data-i': segOf[start] }, piece) : piece);
        start = k;
      }
      const top = orig.scrollTop;
      orig.replaceChildren(...parts);
      orig.scrollTop = top;
    }
    const lightSeg = (i, on) => orig.querySelectorAll(`.seg[data-i="${i}"]`).forEach((el) => el.classList.toggle('on', on));

    const kids = [h('div', { class: 'label' }, '句子拆解')];
    if (a.struct) kids.push(h('div', { class: 'struct' }, a.struct));
    if (a.main) {
      const key = h('div', { class: 'key' });
      a.main.pieces.forEach((p, i) => {
        if (i) key.append(h('i', {}, '/'));
        key.append(p);
      });
      kids.push(h('div', { class: 'sub' }, '主干'), key, h('div', { class: 'zh' }, a.main.zh));
    }
    if (a.chunks.length) {
      kids.push(h('div', { class: 'sub' }, '意群'));
      kids.push(h('div', { class: 'chunks' }, ...a.chunks.map((c, i) => h('div', {
        class: `chunk${chunkIsMain[i] ? ' main' : ''}`,
        onmouseenter: () => lightSeg(i, true),
        onmouseleave: () => lightSeg(i, false),
      },
      h('div', { class: 'en', title: '点一下朗读这一段', onclick: () => send('speak', { text: c.en }) }, c.en),
      h('div', { class: 'zh' }, c.zh),
      c.role ? h('div', { class: 'role' }, c.role) : null))));
    }
    if (a.notes.length) {
      kids.push(h('div', { class: 'sub' }, '要点'));
      kids.push(h('ul', { class: 'notes' }, ...a.notes.map((n) => h('li', {}, n))));
    }
    if (!done) kids.push(kids.length > 1 ? h('div', { class: 'typing' }, h('i'), h('i'), h('i')) : skeleton());
    else if (kids.length === 1) {
      // 模型没按格式写（比如回了一段讲解）：有内容就照原样显示，总比只报错有用
      const plain = (a.raw || '').replace(/\*\*|^#+\s*/gm, '').replace(/\n{3,}/g, '\n\n').trim();
      kids.push(plain ? h('div', { class: 'struct', style: 'white-space: pre-wrap' }, plain) : h('div', { class: 'err' }, '这次没拆出来，换个模型或再选一次试试'));
    }
    wrap.replaceChildren(...kids);
  }

  // ---------- 触发 ----------
  const WORD_RE = /^[A-Za-z][A-Za-z'’-]*( [A-Za-z][A-Za-z'’-]*){0,2}$/;

  // ---------- 选中的是不是英文：代码、账号、订单号、网址之类不弹卡片、不朗读、不进生词本 ----------
  const CODE_SEL = 'code, pre, kbd, samp, tt, var, textarea, input, select, [contenteditable=""], [contenteditable="true"]';
  function inCode(node) {
    const el = node?.nodeType === 1 ? node : node?.parentElement;
    if (!el) return false;
    if (el.isContentEditable || el.closest(CODE_SEL)) return true;
    // 网页把代码、编号放在等宽字体里（GitHub 的代码视图、订单详情等）。
    // PDF 阅读页不看字体：文字层用的是 PDF 里的字体（打字机字体排的正文、论文都很常见），不代表是代码
    if (window.__glossPdf) return false;
    return /mono|courier|consolas|menlo|monaco/i.test(getComputedStyle(el).fontFamily);
  }
  // 正常的英文单词：只有字母、撇号、连字符，前后可以带标点；U.S. 这种缩写也算
  const PLAIN = /^[("'“‘[]*(?:[A-Za-z][A-Za-z'’-]*|(?:[A-Za-z]\.){2,})[)"'”’\].,!?;:…]*$/;
  const plainWord = (t) => {
    if (!PLAIN.test(t)) return false; // 带数字、下划线、点、斜杠的：abc123、user_name、foo.bar
    const w = t.replace(/[^A-Za-z]/g, '');
    if (/^[a-z]+[A-Z]/.test(w) || (w.match(/[a-z][A-Z]/g) || []).length >= 2) return false; // userName、getElementById
    if (/^[A-Z]{4,}$/.test(w) && !/[AEIOUY]/.test(w)) return false; // XJZK 这种没有元音的大写串
    return true;
  };
  // 一看就是代码的写法：出现一处就不弹（箭头函数、作用域、函数调用、模板字符串、HTML 标签、比较和逻辑运算、反引号、花括号、Windows 路径）
  const CODE_RE = /=>|::|\w\(\)|\$\{|\w\.\w+\(|<\/?[a-z][\w-]*(\s[^<>]*)?\/?>|&&|\|\||[!=]==?|`|[{}]|[A-Za-z]:\\|\\[A-Za-z]/;
  // 每行开头的引用、列表记号：> 引用（X、Reddit 上常见的 >a dedicated script）、- * • 列表、1. 1) 编号
  const LINE_MARK = /^(?:[>»›]+|[-*+•·▪◦–—]|\(?\d{1,3}[.)])\s*/;
  const EMOJI = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{FE0F}\u{200D}]/gu;
  function looksLikeEnglish(text) {
    const lines = text.split(/\n+/).map((l) => l.trim().replace(LINE_MARK, '')).filter(Boolean);
    const t = lines.join(' ').replace(EMOJI, ' ').replace(/\s+/g, ' ').trim();
    if (!t || CODE_RE.test(t)) return false;
    const tokens = t.split(' ');
    // 单词和短语（三个词以内）：每个都得是正常单词，网址、邮箱、@账号、命令行参数（-m、--save）都不算
    if (tokens.length <= 3) return tokens.every(plainWord);
    // 长一点的：大部分是正常单词就行，允许夹着数字、金额、@提到的人、网址、单个 > = | 符号（In 2019, she had $40,000…）
    return tokens.filter(plainWord).length / tokens.length >= 0.7;
  }

  function rectOf(range) {
    const r = range.getBoundingClientRect();
    if (r.width || r.height) return r;
    const rects = range.getClientRects();
    return rects[0] || r;
  }

  function handleSelection(e) {
    const sel = getSelection();
    if (!sel || !sel.rangeCount) return;

    // 点击已高亮的生词，直接弹出
    if (sel.isCollapsed) {
      const hl = e.target?.closest?.('ell-hl');
      if (hl) showWord(hl.textContent, sentenceOfElement(hl), hl.getBoundingClientRect());
      return;
    }

    const raw = sel.toString().replace(/\s+/g, ' ').trim();
    if (!raw || raw.length > 2000 || !/[a-z]/i.test(raw)) return;
    // 代码块、输入框、等宽字体里的不管；代码、账号、订单号、网址这类不是英文的也不管
    if (inCode(sel.anchorNode) || inCode(sel.focusNode) || !looksLikeEnglish(sel.toString())) return; // 原文带着换行，好认出每行开头的 > - 1.
    const cjk = (raw.match(/[　-鿿＀-￯]/g) || []).length;
    if (cjk > raw.length * 0.2) return;
    const anchor = sel.anchorNode;
    const anchorEl = anchor?.nodeType === 1 ? anchor : anchor?.parentElement;
    // YouTube 字幕里还留着的选中（比如点了视频画面），不要再弹一次：字幕里的选中只由 youtube.js 处理
    if (anchorEl?.closest('gloss-yt')) return;
    if (raw === lastShownText && box && !box.hidden) return;

    const range = sel.getRangeAt(0);
    const rect = rectOf(range);
    // 数字和字母连在一起的单个记号（25w、4K、mp3、2nd）是数量、型号，不当单词查
    if (!raw.includes(' ') && /\d/.test(raw)) return;
    // 短语开头的冠词去掉（a biting satire → biting satire），记进生词本也更干净；去掉后只剩一个词的不去（the end）
    const word = raw.replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, '').replace(/^(?:a|an|the) (?=\S+ \S)/i, '');
    if (WORD_RE.test(word) && word.length <= 40) showWord(word, sentenceOfRange(range), rect);
    else showSentence(raw, rect);
  }

  document.addEventListener(
    'mousedown',
    (e) => {
      if (box && !box.hidden && !e.composedPath().includes(hostEl)) hidePopup();
    },
    true
  );

  document.addEventListener(
    'mouseup',
    (e) => {
      if (!settings || excluded || !alive() || e.button !== 0) return;
      if (settings.triggerMode === 'off') return;
      if (hostEl && e.composedPath().includes(hostEl)) return;
      if (e.composedPath().some((n) => n.tagName === 'GLOSS-YT')) return; // YouTube 字幕里的选中由 youtube.js 处理（它知道时间点和译文）
      if (settings.triggerMode === 'alt' && !e.altKey) return;
      setTimeout(() => handleSelection(e), 10);
    },
    true
  );

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && box && !box.hidden) hidePopup();
  });

  // ================= 网页生词高亮 =================
  const SKIP_SELECTOR =
    'script,style,noscript,textarea,input,select,option,code,pre,kbd,samp,svg,math,ell-hl,ell-popup-host,gloss-yt,[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"]';
  let termMap = {};
  let glossMap = {};
  let regex = null;
  let termsSig = '';
  let observing = false;
  let queue = [];
  let queueHead = 0;
  let scheduled = false;
  const pendingRoots = new Set();
  let moTimer = null;

  const idle = window.requestIdleCallback || ((fn) => setTimeout(() => fn({ timeRemaining: () => 8 }), 16));
  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  function acceptText(n, re = regex) {
    if (n.data.length < 2 || !re) return false;
    // 先看位置再跑正则：脚本、样式里的大段文字跑一遍大正则很慢
    const p = n.parentElement;
    if (!p || p.closest(SKIP_SELECTOR)) return false;
    re.lastIndex = 0;
    return re.test(n.data);
  }

  function collect(root, out, re = regex) {
    if (root.nodeType === 3) {
      if (acceptText(root, re)) out.push(root);
      return;
    }
    if (root.nodeType !== 1 || root.closest(SKIP_SELECTOR)) return;
    // 遇到脚本、样式、代码块、可编辑区域整棵跳过，不进去逐个文字节点检查
    const tw = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => {
        if (n.nodeType === 1) return n.matches(SKIP_SELECTOR) || n.isContentEditable ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
        if (n.data.length < 2) return NodeFilter.FILTER_SKIP;
        re.lastIndex = 0;
        return re.test(n.data) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      },
    });
    let n;
    while ((n = tw.nextNode())) out.push(n);
  }

  function wrapTextNode(node) {
    if (!node.isConnected || !regex) return;
    const text = node.data;
    regex.lastIndex = 0;
    const frag = document.createDocumentFragment();
    let last = 0;
    let found = false;
    const created = [];
    let m;
    while ((m = regex.exec(text))) {
      const head = termMap[m[0].toLowerCase()];
      if (!head) continue;
      found = true;
      if (m.index > last) frag.append(text.slice(last, m.index));
      const el = document.createElement('ell-hl');
      el.dataset.w = head;
      el.dataset.dict = glossMap[head] || '';
      // AI 模式先不放释义（等句中释义回来一次放好）；没配 AI 时退回词典释义
      el.dataset.gloss = settings.highlightGloss === 'none' || aiGlossMode() ? '' : el.dataset.dict;
      el.textContent = m[0];
      frag.append(el);
      created.push(el);
      last = m.index + m[0].length;
    }
    if (!found) return;
    if (last < text.length) frag.append(text.slice(last));
    node.replaceWith(frag);
    for (const el of created) watchGloss(el);
  }

  const mo = new MutationObserver((records) => onMutations(records));
  function onMutations(records) {
    for (const r of records) for (const n of r.addedNodes) pendingRoots.add(n);
    if (pendingRoots.size && !moTimer) moTimer = setTimeout(flushMutations, 400);
  }
  function flushMutations() {
    moTimer = null;
    const nodes = [];
    for (const n of pendingRoots) if (n.isConnected) collect(n, nodes);
    pendingRoots.clear();
    enqueue(nodes);
  }
  function pauseObserver() {
    if (!observing) return;
    onMutations(mo.takeRecords());
    mo.disconnect();
  }
  function resumeObserver() {
    if (observing && document.body) mo.observe(document.body, { childList: true, subtree: true });
  }

  function enqueue(nodes) {
    if (!nodes.length) return;
    queue.push(...nodes);
    if (!scheduled) {
      scheduled = true;
      idle(processQueue);
    }
  }

  function processQueue(deadline) {
    pauseObserver();
    let count = 0;
    while (queueHead < queue.length && (count < 30 || deadline.timeRemaining() > 2) && count < 400) {
      wrapTextNode(queue[queueHead++]);
      count++;
    }
    resumeObserver();
    if (queueHead < queue.length) idle(processQueue);
    else {
      queue = [];
      queueHead = 0;
      scheduled = false;
    }
  }

  function clearHighlights() {
    pauseObserver();
    queue = [];
    queueHead = 0;
    const parents = new Set();
    for (const el of document.querySelectorAll('ell-hl')) {
      parents.add(el.parentNode);
      el.replaceWith(el.textContent);
    }
    for (const p of parents) p?.normalize();
    io.disconnect();
    resumeObserver();
  }

  async function refreshHighlights(force = false) {
    // PDF 阅读页（pdf/web/viewer.html）不高亮：文字层是透明的、按字宽拉伸过，插进高亮和释义会错位
    const active = settings.highlightEnabled && !excluded && !window.__glossPdf;
    if (/^#[0-9a-f]{6}$/i.test(settings.highlightColor || '')) document.documentElement.style.setProperty('--ell-hl', settings.highlightColor);
    document.documentElement.classList.toggle('ell-gloss-on', active && settings.highlightGloss !== 'none');
    if (!active) {
      if (termsSig) ui.vocabVer++;
      termsSig = '';
      clearHighlights();
      observing = false;
      mo.disconnect();
      return;
    }
    const r = await send('highlightTerms');
    if (!r) return;
    const sig = JSON.stringify(r);
    if (sig === termsSig && !force) return;
    const incremental = !force && termsSig !== '';
    termsSig = sig;
    const prevTerms = termMap;
    termMap = r.terms;
    glossMap = r.glosses;
    regex = buildRegex(Object.keys(termMap));
    ui.vocabVer++;
    if (!incremental) {
      clearHighlights();
      if (!regex || !document.body) return;
      observing = true;
      resumeObserver();
      const nodes = [];
      collect(document.body, nodes);
      enqueue(nodes);
      return;
    }
    // 增量：去掉移出生词本的词，补上新加的词，其他高亮和已有释义保持不动
    const heads = new Set(Object.values(termMap));
    pauseObserver();
    const parents = new Set();
    for (const el of document.querySelectorAll('ell-hl')) {
      if (!heads.has(el.dataset.w)) {
        parents.add(el.parentNode);
        io.unobserve(el);
        el.replaceWith(el.textContent);
        continue;
      }
      const d = glossMap[el.dataset.w] || '';
      if (el.dataset.dict !== d) {
        el.dataset.dict = d;
        if (settings.highlightGloss !== 'none' && !aiGlossMode()) el.dataset.gloss = d;
      }
    }
    for (const p of parents) p?.normalize();
    const added = Object.keys(termMap).filter((k) => !Object.hasOwn(prevTerms, k));
    const addedRe = buildRegex(added);
    // 不管有没有新词都要恢复监听（只删了词时以前会直接返回，之后动态加载的内容就再也不高亮）
    if (regex) observing = true;
    resumeObserver();
    if (!addedRe || !document.body) return;
    const nodes = [];
    collect(document.body, nodes, addedRe);
    enqueue(nodes);
  }

  function buildRegex(terms) {
    const keys = terms.sort((a, b) => b.length - a.length).map(escapeRe);
    return keys.length ? new RegExp(`(?<![A-Za-z0-9])(?:${keys.join('|')})(?![A-Za-z0-9])`, 'gi') : null;
  }

  // ---------- 句中 AI 释义（只处理出现在屏幕上的生词） ----------
  let aiBudget = 0;
  const glossCache = new Map(); // word|sentence -> 释义
  const waiting = new Map(); // word|sentence -> [元素]
  let batch = [];
  let batchTimer = null;

  const io = new IntersectionObserver(
    (entries) => {
      for (const en of entries) {
        if (!en.isIntersecting) continue;
        io.unobserve(en.target);
        requestGloss(en.target);
      }
    },
    { rootMargin: '900px 0px' }
  );

  const aiGlossMode = () => settings.highlightGloss === 'ai' && settings.aiReady;

  function watchGloss(el) {
    if (!aiGlossMode()) return;
    const key = glossKeyOf(el);
    if (key && glossCache.has(key)) setGloss(el, glossCache.get(key));
    else io.observe(el);
  }

  function glossKeyOf(el) {
    const sentence = sentenceOfElement(el);
    if (!sentence || sentence.length < el.textContent.length + 3) return null;
    return `${el.dataset.w}|${sentence}`;
  }

  // 拿不到句中释义时（额度用完、出错、没有完整句子）改用词典释义
  function useDictGloss(el) {
    if (!el.classList.contains('ell-ai')) el.dataset.gloss = el.dataset.dict || '';
  }

  function requestGloss(el) {
    if (!el.isConnected) return;
    const key = glossKeyOf(el);
    if (!key) return useDictGloss(el);
    if (glossCache.has(key)) return setGloss(el, glossCache.get(key));
    if (waiting.has(key)) return waiting.get(key).push(el);
    if (aiBudget <= 0) return useDictGloss(el);
    aiBudget--;
    waiting.set(key, [el]);
    batch.push({ key, word: el.textContent, sentence: key.slice(el.dataset.w.length + 1) });
    if (!batchTimer) batchTimer = setTimeout(flushBatch, 300);
  }

  async function flushBatch() {
    batchTimer = null;
    const items = batch.splice(0, 12);
    if (batch.length) batchTimer = setTimeout(flushBatch, 300);
    if (!items.length) return;
    const res = await send('batchGloss', { items: items.map((it, i) => ({ id: i, word: it.word, sentence: it.sentence })) });
    items.forEach((it, i) => {
      const g = res?.[i];
      const els = waiting.get(it.key) || [];
      waiting.delete(it.key);
      if (g) glossCache.set(it.key, g);
      els.forEach((el) => (g ? setGloss(el, g) : useDictGloss(el)));
    });
  }

  function setGloss(el, g) {
    el.dataset.gloss = g;
    el.classList.add('ell-ai');
  }

  // ================= 启动 =================
  async function init() {
    settings = await send('getSettings');
    if (!settings) return;
    checkExcluded();
    aiBudget = Number(settings.maxAiGlossPerPage) || 0;
    refreshHighlights();
  }

  chrome.storage.onChanged.addListener(async (changes) => {
    if (!alive()) return;
    if (changes.settings) {
      const prev = settings;
      settings = await send('getSettings');
      if (!settings) return;
      checkExcluded();
      // 只有影响“高亮哪些词、显示哪种释义”的设置变了才重建；改颜色等只更新样式
      const keys = ['highlightEnabled', 'highlightGloss', 'excludedSites', 'aiReady', 'apiBase', 'model'];
      const rebuild = !prev || keys.some((k) => prev[k] !== settings[k]);
      if (rebuild) aiBudget = Number(settings.maxAiGlossPerPage) || 0;
      refreshHighlights(rebuild);
    } else if (changes.vocab && settings) {
      refreshHighlights();
    }
  });

  init();
})();
