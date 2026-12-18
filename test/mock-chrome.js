// 模拟 chrome.* API 和 AI 接口，让插件代码能在普通网页里测试
// ---------- 模拟 chrome.* API，让插件代码能在普通网页里跑 ----------
  const origAttach = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function (o) { return origAttach.call(this, { ...o, mode: 'open' }); };
  window.__log = [];
  const msgListeners = [], connListeners = [], changeListeners = [];
  const store = JSON.parse(localStorage.getItem('mockStore') || 'null') || { settings: {} };
  const ev = (arr) => ({ addListener: (f) => arr.push(f) });
  function portPair(name) {
    const mk = () => ({ name, l: [], d: [], onMessage: { addListener(f) { this._p.l.push(f); } }, onDisconnect: { addListener(f) { this._p.d.push(f); } } });
    const a = mk(), b = mk();
    a.onMessage._p = a; a.onDisconnect._p = a; b.onMessage._p = b; b.onDisconnect._p = b;
    a.postMessage = (m) => setTimeout(() => b.l.forEach((f) => f(m)));
    b.postMessage = (m) => setTimeout(() => a.l.forEach((f) => f(m)));
    a.disconnect = () => b.d.forEach((f) => f());
    b.disconnect = () => a.d.forEach((f) => f());
    return [a, b];
  }
  // ?clip=… 模拟剪贴板里的内容（快捷查词读剪贴板）
  const clip = new URLSearchParams(location.search).get('clip');
  if (clip != null) navigator.clipboard.readText = async () => clip;
  const tabListeners = []; // 测试里可以手动触发：__fireTabUpdated(tabId, url)
  window.__fireTabUpdated = (id, url) => tabListeners.forEach((f) => f(id, { url }, { id, url }));
  window.chrome = {
    commands: { async getAll() { return [{ name: '_execute_action', shortcut: '⌥⇧L' }]; } },
    runtime: {
      id: 'test', lastError: null,
      getURL: (p) => new URL('../' + p, location.href).href,
      sendMessage(msg, cb) {
        return new Promise((res) => {
          const done = (r) => { cb && cb(r); res(r); };
          // 测试用：消息里带 __sender 时，假装是从那个来源发的（比如网页里的脚本 { tab: {}, url: 'https://…' }）
          const sender = msg.__sender || {};
          for (const f of msgListeners) if (f(msg, sender, done) === true) return;
          done(undefined);
        });
      },
      connect({ name }) { const [a, b] = portPair(name); connListeners.forEach((f) => f(b)); return a; },
      onMessage: ev(msgListeners), onConnect: ev(connListeners),
      onInstalled: ev([]), onStartup: ev([]), openOptionsPage() { __log.push('openOptions'); },
      async getContexts() { return chrome.offscreen._created ? [{ contextType: 'OFFSCREEN_DOCUMENT' }] : []; },
    },
    storage: {
      local: {
        async get(k) { return { [k]: structuredClone(store[k]) }; },
        async set(obj) {
          const changes = {};
          for (const [k, v] of Object.entries(obj)) { changes[k] = { oldValue: store[k], newValue: v }; store[k] = structuredClone(v); }
          localStorage.setItem('mockStore', JSON.stringify(store));
          changeListeners.forEach((f) => f(changes, 'local'));
        },
        async remove(keys) {
          for (const k of [].concat(keys)) delete store[k];
          localStorage.setItem('mockStore', JSON.stringify(store));
        },
      },
      // 会话存储：只在内存里（和真的一样，关浏览器就没了）
      session: (() => { const mem = {}; return { async get(k) { return { [k]: structuredClone(mem[k]) }; }, async set(obj) { Object.assign(mem, structuredClone(obj)); } }; })(),
      onChanged: ev(changeListeners),
    },
    tts: { speak: (t, o) => __log.push(['speak', t, o]), stop() {}, getVoices: (cb) => cb([{ voiceName: 'Samantha', lang: 'en-US', remote: false }]) },
    alarms: { create() {}, onAlarm: ev([]) },
    action: { setBadgeText: (o) => __log.push(['badge', o.text]), setBadgeBackgroundColor() {} },
    tabs: { create: (o) => __log.push(['tab', o.url]), update: async (id, o) => __log.push(['tabUpdate', id, o.url]), onUpdated: ev(tabListeners) },
    extension: { isAllowedFileSchemeAccess: async () => !!window.__fileAccess },
    offscreen: {
      _created: false,
      async createDocument({ url }) {
        if (this._created) throw new Error('Only a single offscreen document may be created.');
        this._created = true;
        await new Promise((res) => { const sc = document.createElement('script'); sc.src = chrome.runtime.getURL(url.replace('.html', '.js')); sc.onload = res; document.head.append(sc); });
        __log.push(['offscreen', 'created']);
      },
    },
  };

  // ---------- 模拟 AI 接口 ----------
  const realFetch = window.fetch;
  window.fetch = async (url, opt) => {
    // 本机语音识别服务不给网页跨域读结果（插件有权限，不受影响）：测试页经测试服务器的 /stt/ 转过去
    if (String(url).startsWith('http://127.0.0.1:8178')) return realFetch(String(url).replace('http://127.0.0.1:8178', '/stt'), opt);
    if (!/mock\.ai|localhost:11434/.test(String(url))) return realFetch(url, opt);
    // 测试服务器把 /ollama/ 转给本机 Ollama：设了 __realAI 就用真模型
    if (window.__realAI) return realFetch(String(url).replace(/^https?:\/\/localhost:11434/, '/ollama'), opt);
    if (window.__mockStatus) return new Response('{}', { status: window.__mockStatus });
    const body = JSON.parse(opt.body);
    __log.push(['ai', body.stream ? 'stream' : 'batch', body.messages[1].content.slice(0, 40)]);
    if (!body.stream) {
      const n = (body.messages[1].content.match(/^\d+\./gm) || []).length;
      const obj = Object.fromEntries(Array.from({ length: n }, (_, i) => [i + 1, `句义${i + 1}|n`]));
      return new Response(JSON.stringify({ choices: [{ message: { content: '```json\n' + JSON.stringify(obj) + '\n```' } }] }));
    }
    const isWord = body.messages[1].content.startsWith('单词：');
    const isAnalyze = body.messages[0].content.includes('长难句');
    window.__models = [...(window.__models || []), body.model];
    // 拆解的假回复取自 gemma3:12b 对 harness 里 #p4 那句的真实输出
    const ANALYSIS = [
      '结构|Had + 过去分词 引导的虚拟条件句，后跟插入语 economists argue，再接主句。',
      '主干|the inflation / might have been contained|通货膨胀可能会被控制住',
      '意群|Had the central bank moved sooner|虚拟条件句，表示“如果央行更早行动”|如果央行更早行动',
      '意群|economists argue|插入语，可先跳过|经济学家认为',
      '意群|the inflation that has since eroded real wages|主句的主语，一个定语从句修饰 inflation|那之后侵蚀了实际工资的通货膨胀',
      '意群|might have been contained|主句的谓语部分|可能会被控制住',
      '意群|before it became entrenched in expectations.|时间状语，说明在什么时候之前|在它在预期中根深蒂固之前',
      '要点|Had 开头的是省略 if 的虚拟条件句，等于 If the central bank had moved sooner',
      '要点|economists argue 是插入语，读的时候先跳过它',
      '要点|entrenched in expectations 意思是“在预期中根深蒂固”',
    ].join('\n');
    const text = isAnalyze ? ANALYSIS : isWord ? 'v. 放弃\n指船长决定离开这艘船，不再留守。' : '船长在风暴来袭时决定弃船。';
    const enc = new TextEncoder();
    const stream = new ReadableStream({
      async start(c) {
        for (const ch of text.match(isAnalyze ? /.{1,6}/gs : /.{1,3}/gs)) {
          c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: ch } }] })}\n\n`));
          await new Promise((r) => setTimeout(r, 20));
        }
        c.enqueue(enc.encode('data: [DONE]\n\n'));
        c.close();
      },
    });
    return new Response(stream);
  };
