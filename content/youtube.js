// YouTube 中英双语字幕：取英文字幕 → （自动字幕）AI 断句纠错 → AI 按批翻译 → 显示在播放器里，点词查词、点中文讲解整句。
// 字幕一打开视频就能拿到全片，所以都是提前处理：从当前播放位置往后做，跳到哪里就先做哪里。
(() => {
  if (window.__glossYtLoaded) return;
  window.__glossYtLoaded = true;

  const alive = () => !!chrome.runtime?.id;
  function send(type, data = {}) {
    return new Promise((resolve) => {
      if (!alive()) return resolve(null);
      try {
        chrome.runtime.sendMessage({ type, ...data }, (res) => resolve(chrome.runtime.lastError ? null : res));
      } catch {
        resolve(null);
      }
    });
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const h = (tag, cls, text) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  };

  let settings = null;
  let V = null; // 当前视频的状态
  const LOOKAHEAD = 10 * 60 * 1000; // 最多提前处理 10 分钟，看两分钟就关掉的视频不白算

  // ================= 取字幕 =================
  function requestCaptions(videoId) {
    const id = Math.random().toString(36).slice(2);
    return new Promise((resolve) => {
      const done = (r) => {
        removeEventListener('message', onMsg);
        clearTimeout(timer);
        resolve(r);
      };
      const onMsg = (e) => {
        if (e.source === window && e.data?.type === 'gloss-yt-captions' && e.data.id === id) done(e.data);
      };
      const timer = setTimeout(() => done({ error: 'timeout' }), 20000);
      addEventListener('message', onMsg);
      window.postMessage({ type: 'gloss-yt-get', id, videoId }, location.origin);
    });
  }

  function parseJson3(json, kind) {
    const events = JSON.parse(json).events || [];
    const raw = [];
    const words = [];
    // 字幕里的 >> 是“换人说话”的记号，不是话：不当词、不进句子（不然 AI 断句会把它单独断成一句，翻译也照抄成“>>”）
    const SPK = /(^|\s)>{2,}(?=\s|$)/g;
    const clean = (t) => t.replace(SPK, ' ').replace(/\s+/g, ' ').trim();
    const evs = events.filter((ev) => ev.segs && clean(ev.segs.map((s) => s.utf8).join('')));
    evs.forEach((ev, i) => {
      const text = clean(ev.segs.map((s) => s.utf8).join(''));
      const s = ev.tStartMs || 0;
      raw.push({ s, e: s + (ev.dDurationMs || 2000), text });
      if (kind !== 'asr') return;
      // 自动字幕一般每个词一个片段、带时间；但有的视频（或视频的某些段落）是一整行一个片段，行里的词没有各自的时间。
      // 这种按字数把这一行的时间（到下一行开始为止）平均分给每个词，不然整行的词都挤在行首那一刻，
      // 按时间和听写结果对照的地方（段首半个词、补口头语、逐句核对）都会对错
      const end = Math.min(s + (ev.dDurationMs || 2000), evs[i + 1]?.tStartMs ?? Infinity);
      ev.segs.forEach((seg, j) => {
        const a = s + (seg.tOffsetMs || 0);
        const b = Math.max(a, j + 1 < ev.segs.length ? s + (ev.segs[j + 1].tOffsetMs || 0) : end);
        const ws = seg.utf8.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)); // 只有符号的（>>、-、♪）不算词
        ws.forEach((w, k) => words.push({ w, t: Math.round(a + ((b - a) * k) / ws.length) }));
      });
    });
    return { raw, words };
  }

  const HAS_WORD = /[\p{L}\p{N}]/u; // 至少有一个字母或数字才算一句话

  // 作者上传的字幕：按标点把行拼成整句
  function manualSentences(raw) {
    const out = [];
    let cur = null;
    const flush = () => {
      if (cur) out.push({ s: cur.s, e: cur.e, en: cur.parts.join(' ') });
      cur = null;
    };
    for (const r of raw) {
      const text = r.text.replace(/^(>>|-)\s*/, '');
      if (/^[[(♪].*[\])♪]$/.test(text)) {
        flush();
        out.push({ s: r.s, e: r.e, en: text });
        continue;
      }
      if (!cur) cur = { s: r.s, e: r.e, parts: [] };
      cur.parts.push(text);
      cur.e = r.e;
      if (/[.!?…:]["'”’)\]]*$/.test(text) || cur.parts.join(' ').split(' ').length > 45) flush();
    }
    flush();
    return out.flatMap(splitLong).filter((x) => HAS_WORD.test(x.en));
  }

  // 太长的句子在中间附近的逗号处切开，时间按字数分
  function splitLong(st) {
    const ws = st.en.split(' ');
    if (ws.length <= 28 || st.fix) return [st];
    const mid = ws.length / 2;
    let best = -1;
    ws.forEach((w, i) => {
      if (i >= 6 && i <= ws.length - 6 && /[,;:—–]$/.test(w) && (best < 0 || Math.abs(i - mid) < Math.abs(best - mid))) best = i;
    });
    if (best < 0) return [st];
    const cut = st.s + ((st.e - st.s) * (best + 1)) / ws.length;
    return [
      ...splitLong({ s: st.s, e: cut, en: ws.slice(0, best + 1).join(' ') }),
      ...splitLong({ s: cut, e: st.e, en: ws.slice(best + 1).join(' ') }),
    ];
  }

  // ================= 自动字幕：AI 断句和纠错 =================
  const key = (w) => w.toLowerCase().replace(/[^a-z0-9]/g, '');

  // 最长公共子序列对齐：返回 b 里每个词对应 a 的下标，对不上的是 -1
  function align(a, b) {
    const n = a.length, m = b.length;
    const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--)
        dp[i][j] = a[i] && a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    const res = new Array(m).fill(-1);
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (a[i] && a[i] === b[j]) {
        res[j] = i;
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
      else j++;
    }
    return res;
  }

  async function segmentChunk(start) {
    const st = V;
    const N = st.words.length;
    // 正在播放的地方还没断好（屏幕上是原始字幕）时用小块，几秒就能出来；往后提前做的用大块，省请求
    const size = st.words[start].t <= nowMs() + 4000 ? 45 : 110;
    // 用 Whisper 时只补它放弃的那一段（或早于现存音频、它听写不了的部分），不越过去替它做后面还没听写的
    const audioFrom = st.audioRanges?.[0]?.[0];
    const mine = (i) => st.wState !== 'ok' || st.wcov.some(([a, b]) => st.words[i].t >= a && st.words[i].t < b) || (audioFrom != null && st.words[i].t < audioFrom - 1000);
    let limit = start;
    while (limit < N && limit - start < size && !st.covered[limit] && mine(limit)) limit++;
    const chunk = st.words.slice(start, limit);
    const bounded = limit >= N || st.covered[limit] || !mine(limit); // 后面没有了，或者接上了已经处理过（或归 Whisper 管）的部分
    const res = await send('ytSegment', { title: st.title, text: chunk.map((x) => x.w).join(' '), fix: !!settings.ytFixAsr });
    if (!res?.ok) throw new Error(res?.error || 'AI 没有响应');
    if (st !== V) return;

    const lines = String(res.data)
      .split('\n')
      .map((l) => l.trim().replace(/[‘’]/g, "'").replace(/^[-*•]\s+/, ''))
      .filter(Boolean);
    const toks = [];
    lines.forEach((l, li) => l.split(/\s+/).forEach((w) => toks.push({ li, w })));
    const m = align(chunk.map((x) => key(x.w)), toks.map((t) => key(t.w)));
    const matched = m.filter((x) => x >= 0).length;

    const addSent = (a, b, en, fix) => {
      if (!HAS_WORD.test(en)) return; // AI 单独断出来的“>>”“-”这类：不是话，不当一句
      const s = chunk[Math.min(a, chunk.length - 1)].t;
      const lastT = chunk[Math.max(a, b - 1)]?.t ?? s;
      const nextT = start + b < N ? st.words[start + b].t : lastT + 2500;
      st.sents.push({ s, e: Math.min(nextT, lastT + 2500), en, fix });
    };

    if (!lines.length || matched < chunk.length * 0.5) {
      // 模型改得太多，对不回原词：退回原样，每 12 个词一行
      for (let a = 0; a < chunk.length; a += 12) addSent(a, Math.min(a + 12, chunk.length), chunk.slice(a, a + 12).map((x) => x.w).join(' '));
      markCovered(st, start, limit);
    } else {
      // 最后一行可能话没说完，留给下一块重新断
      const keep = bounded || lines.length < 2 ? lines.length : lines.length - 1;
      const firstOf = lines.map((_, li) => {
        for (let k = 0; k < toks.length; k++) if (toks[k].li === li && m[k] >= 0) return m[k];
        return -1;
      });
      let end = keep === lines.length ? chunk.length : firstOf[keep];
      if (end <= 0) end = chunk.length;
      const bounds = [0];
      for (let li = 1; li < keep; li++) bounds.push(Math.max(bounds[li - 1], Math.min(end, firstOf[li] >= 0 ? firstOf[li] : bounds[li - 1])));
      bounds.push(end);

      // 找出改过的词：对齐的空隙里，两边都有词且拼起来不一样
      const fixes = lines.map(() => []);
      const tokEnd = toks.findIndex((t) => t.li >= keep);
      const lastTok = tokEnd < 0 ? toks.length : tokEnd;
      let pa = -1, pk = -1;
      for (let k = 0; k <= lastTok; k++) {
        if (k < lastTok && m[k] < 0) continue;
        const a = k < lastTok ? m[k] : end;
        const gapIn = chunk.slice(pa + 1, a).map((x) => x.w);
        const gapOut = toks.slice(pk + 1, k);
        const tag = gapOut.every((t) => /^[[(].*[\])][.,]?$/.test(t.w)); // [Applause] 这类音效标签不算改动
        if (gapOut.length && !tag && gapIn.map(key).join('') !== gapOut.map((t) => key(t.w)).join('')) {
          const orig = gapIn.join(' ');
          for (const t of gapOut) {
            const idx = toks.slice(0, toks.indexOf(t)).filter((x) => x.li === t.li).length;
            fixes[t.li].push([idx, orig]);
          }
        }
        pa = a;
        pk = k;
      }
      for (let li = 0; li < keep; li++) addSent(bounds[li], bounds[li + 1], lines[li], fixes[li].length ? fixes[li] : undefined);
      markCovered(st, start, start + end);
    }
    st.sents.sort((x, y) => x.s - y.s);
  }

  function markCovered(st, a, b) {
    for (let i = a; i < b; i++) st.covered[i] = 1;
  }

  // ================= 翻译 =================
  async function translateFrom(i0) {
    const st = V;
    // 正在播放的这句还没有中文时只翻 2 句，几秒就能出来；快到的翻 4 句；提前翻的一次 10 句
    const lead = st.sents[i0].s - nowMs();
    const size = lead <= 1000 ? 2 : lead <= 6000 ? 4 : 10;
    const idx = [];
    for (let i = i0; i < st.sents.length && idx.length < size && st.sents[i].zh == null; i++) idx.push(i);
    const context = st.sents.slice(Math.max(0, i0 - 2), i0).map((x) => x.en);
    // 记住句子对象本身，不记下标：等翻译的这几秒里 Whisper 可能插入、重排句子，下标会对不上
    const targets = idx.map((i) => st.sents[i]);
    const res = await send('ytTranslate', { title: st.title, context, lines: targets.map((x) => x.en) });
    if (!res?.ok) throw new Error(res?.error || 'AI 没有响应');
    if (st !== V) return;
    const obj = res.data || {};
    targets.forEach((x, k) => {
      const z = obj[k + 1] ?? obj[String(k + 1)];
      if (typeof z === 'string' && z.trim()) x.zh = z.trim();
      else if ((x.tries = (x.tries || 0) + 1) >= 2) x.zh = ''; // 漏翻的再试一次，还不行才放弃
    });
  }

  // ================= 调度：先做播放位置附近的，再往后做 =================
  const video = () => document.querySelector('#movie_player video');
  const nowMs = () => (video()?.currentTime || 0) * 1000;
  // 放广告时 video 的时间是广告的时间，不能拿来对字幕
  const adShowing = () => !!document.querySelector('#movie_player.ad-showing, #movie_player.ad-interrupting');

  function wordIndexAt(t) {
    const w = V.words;
    let lo = 0, hi = w.length - 1, ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (w[mid].t <= t) {
        ans = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return ans;
  }
  function sentIndexAt(t) {
    const s = V.sents;
    let lo = 0, hi = s.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (s[mid].s <= t) {
        ans = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return ans;
  }

  function nextTask() {
    if (!settings.ytAiReady || adShowing()) return null;
    const t = nowMs();
    const firstUncovered = (from, until) => {
      for (let i = from; i < V.words.length && V.words[i].t <= until; i++) if (!V.covered[i]) return i;
      return -1;
    };
    const firstUntranslated = (from, until) => {
      for (let i = Math.max(0, from); i < V.sents.length && V.sents[i].s <= until; i++) if (V.sents[i].zh == null) return i;
      return -1;
    };
    const asr = V.kind === 'asr';
    // 往回退一点，从这句话的开头开始
    const wi = asr ? wordIndexAt(t - 3000) : 0;
    const si = Math.max(0, sentIndexAt(t));
    let k;
    // 眼前 8 秒先断句，眼前 30 秒先翻译，然后再往后铺（断一块要好几秒，播放也在往前走，窗口不能太大）
    const seg = asr && V.wState === 'off'; // 用 Whisper 听写时，不再让 AI 按文字断句纠错
    // 例外：Whisper 听写过、但结果没通过检查被放弃的地方（重复、对不上），交给 AI 按自动字幕断句翻译，免得那几句没有中文。
    // 还有早于现存音频的地方（往回拖到没听写过的位置，那段声音已经清掉了），Whisper 也做不了，一样交给 AI
    const gap = (from, until) => {
      if (!asr || V.wState !== 'ok') return -1;
      const audioFrom = V.audioRanges?.[0]?.[0];
      for (let i = from; i < V.words.length && V.words[i].t <= until; i++) {
        if (V.covered[i]) continue;
        const t = V.words[i].t;
        if (V.wcov.some(([a, b]) => t >= a && t < b) || (audioFrom != null && t < audioFrom - 1000)) return i;
      }
      return -1;
    };
    if (seg && (k = firstUncovered(wi, t + 8000)) >= 0) return Object.assign(() => segmentChunk(k), { kind: 'seg' });
    if ((k = gap(wi, t + 30000)) >= 0) return Object.assign(() => segmentChunk(k), { kind: 'seg-gap' });
    if ((k = firstUntranslated(si, t + 30000)) >= 0) return Object.assign(() => translateFrom(k), { kind: 'tr' });
    if (seg && (k = firstUncovered(wi, t + 60000)) >= 0) return Object.assign(() => segmentChunk(k), { kind: 'seg' });
    if ((k = firstUntranslated(si, t + 90000)) >= 0) return Object.assign(() => translateFrom(k), { kind: 'tr' });
    if ((k = gap(wi, t + LOOKAHEAD)) >= 0) return Object.assign(() => segmentChunk(k), { kind: 'seg-gap' });
    if (seg && (k = firstUncovered(wi, t + LOOKAHEAD)) >= 0) return Object.assign(() => segmentChunk(k), { kind: 'seg' });
    if ((k = firstUntranslated(si, t + LOOKAHEAD)) >= 0) return Object.assign(() => translateFrom(k), { kind: 'tr' });
    return null;
  }

  async function pump() {
    const st = V;
    if (!st?.ready || st.busy || !settings?.ytAiReady || Date.now() < st.retryAt) return;
    st.busy = true;
    try {
      for (let task; st === V && alive() && (task = nextTask()); ) {
        const t0 = performance.now();
        await task();
        st.log?.push([task.kind, Math.round(performance.now() - t0)]);
        st.ver++;
        render();
        scheduleSave();
      }
      if (st.error) {
        st.error = '';
        setStatus('');
      }
    } catch (e) {
      st.error = e.message;
      st.retryAt = Date.now() + 30000;
      setStatus(`字幕 AI 出错：${e.message}（30 秒后重试）`, 0, true);
    } finally {
      st.busy = false;
    }
  }

  // ================= 本机听写（只有自动字幕时） =================
  // 现在用的是 Parakeet（services/stt_server.py），接口和以前的 Whisper 一样，下面的变量名、注释里的 Whisper 指的就是这个听写服务。
  // 为 Whisper 写的检查（重复、编字、和自动字幕对照）对 Parakeet 照样有用，留着
  // 截取播放器已经缓冲好的声音（比播放进度领先几十秒），交给本机 Whisper，听写结果替换自动字幕。
  // 播放位置附近还没听写好时先显示原始自动字幕，结果一到就换上，所以字幕不会晚出来。
  const WHISPER_LEAD = 4 * 60 * 1000;

  // 向网页环境里的 yt-main.js 要声音；它没有这段声音时会马上回 ok: false
  function askPage(type, data, wait) {
    const id = Math.random().toString(36).slice(2);
    return new Promise((resolve) => {
      let fallback = null;
      let timer;
      const done = (r) => {
        removeEventListener('message', onMsg);
        clearTimeout(timer);
        resolve(r);
      };
      const onMsg = (e) => {
        if (e.source !== window || e.data?.type !== 'gloss-yt-audio' || e.data.id !== id) return;
        if (e.data.ok) done(e.data);
        else if (!fallback) {
          fallback = e.data;
          setTimeout(() => done(fallback), 150);
        }
      };
      addEventListener('message', onMsg);
      timer = setTimeout(() => done(fallback), wait);
      window.postMessage({ type, id, ...data }, location.origin);
    });
  }

  const audioOff = (st) => window.postMessage({ type: 'gloss-yt-audio-off', videoId: st.id }, location.origin);

  function addCov(st, a, b) {
    if (b <= a) return;
    const all = [...st.wcov, [a, b]].sort((x, y) => x[0] - y[0]);
    const out = [];
    for (const r of all) {
      const last = out[out.length - 1];
      if (last && r[0] <= last[1] + 50) last[1] = Math.max(last[1], r[1]);
      else out.push([...r]);
    }
    st.wcov = out;
  }

  // 自动字幕的逐词时间里，找 t 之前 4 秒内最长的停顿，返回停顿后那个词开始前一点
  function pauseBefore(st, t) {
    const w = st.words;
    if (w.length < 2) return t; // 几乎没有自动字幕（纯音乐等）
    let best = -1;
    let gap = 0;
    for (let i = Math.max(1, wordIndexAt(t)); i > 0 && w[i].t > t - 4000; i--) {
      const g = w[i].t - w[i - 1].t;
      if (w[i].t <= t && g > gap) {
        gap = g;
        best = i;
      }
    }
    return best > 0 ? Math.max(w[best - 1].t + 200, w[best].t - 150) : t;
  }

  // 从播放位置往前一点开始，找第一段已经缓冲、还没听写的声音，一次最多 28 秒
  function pickWhisperJob(st, ranges) {
    const t = nowMs();
    const dur = (video()?.duration || 0) * 1000;
    const from = Math.max(0, t - 2000);
    for (const [rs, re] of ranges) {
      if (re <= from) continue;
      let a = Math.max(rs, from);
      for (let c; (c = st.wcov.find(([cs, ce]) => cs <= a + 300 && ce > a)); ) a = c[1];
      // 检查三：不是接着上一段（比如刚拖动进度条）时，起点往前挪到词与词之间的停顿，免得把词切成两半让 Whisper 乱猜
      if (!st.wcov.some(([, ce]) => Math.abs(ce - a) < 50)) a = Math.max(rs, pauseBefore(st, a));
      if (a >= re - 800) continue;
      if (a > t + WHISPER_LEAD) return null;
      const nextCov = st.wcov.map(([cs]) => cs).filter((cs) => cs > a).sort((x, y) => x - y)[0] ?? Infinity;
      // 离结尾不到 8 秒就一次听到底，免得最后剩一小截
      const cap = dur > 0 && dur - (a + 28000) < 8000 ? dur : a + 28000;
      let b = Math.min(re, cap, nextCov);
      const atEnd = dur > 0 && re >= dur - 300; // 缓冲到了视频结尾
      const videoEnd = atEnd && b === re;
      // 快到结尾但还没缓冲完：等一等，让最后一段连着结尾一起听（不然最后一个词会被切掉）。
      // 播放快追上缓冲区了还没缓冲到结尾（声音比视频短一点之类），就不等了
      if (b === re && !atEnd && dur > 0 && dur - re < 8000 && re - t > 5000) return null;
      // 只缓冲了一小段：等多缓冲一些再听写，免得把句子切碎
      if (b === re && !videoEnd && b - a < 12000) return null;
      const open = b !== nextCov && !videoEnd;
      // 终点也挪到停顿处：缓冲区的尽头、28 秒的上限都可能落在一个词中间，
      // 下一段又从这里接着听，会把半个词（ideas 的尾音）听成一个多出来的词（is）
      if (open) {
        const p = pauseBefore(st, b);
        if (p - a >= 8000) b = p;
      }
      return { from: a, to: b, open };
    }
    return null;
  }

  function toBase64(u8) {
    let s = '';
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
  }

  async function whisperJob(st, job) {
    const got = await askPage('gloss-yt-audio-get', { videoId: st.id, from: job.from, to: job.to }, 4000);
    if (st !== V) return;
    if (!got?.ok) throw new Error('取不到这段声音');
    const audio = await new OfflineAudioContext(1, 1, 16000).decodeAudioData(got.buffer);
    // 解码结果保留原来的声道数（YouTube 多是立体声）：各声道平均混成单声道，免得左右分声道的访谈漏掉一个人
    let data = audio.getChannelData(0);
    if (audio.numberOfChannels > 1) {
      const mix = new Float32Array(data.length);
      for (let c = 0; c < audio.numberOfChannels; c++) {
        const ch = audio.getChannelData(c);
        for (let i = 0; i < ch.length; i++) mix[i] += ch[i] / audio.numberOfChannels;
      }
      data = mix;
    }
    const i0 = Math.max(0, Math.round((job.from - got.startMs) * 16));
    const i1 = Math.min(data.length, Math.round((job.to - got.startMs) * 16));
    const to = got.startMs + i1 / 16;
    if (i1 - i0 < 16000) return addCov(st, job.from, Math.max(to, job.from + 1000)); // 不到 1 秒
    const pcm = data.subarray(i0, i1);
    let sum = 0;
    for (let i = 0; i < pcm.length; i++) sum += pcm[i] * pcm[i];
    if (Math.sqrt(sum / pcm.length) < 0.003) return addCov(st, job.from, to); // 静音
    const i16 = new Int16Array(pcm.length);
    for (let i = 0; i < pcm.length; i++) i16[i] = Math.max(-1, Math.min(1, pcm[i])) * 0x7fff;
    const res = await send('whisper', { pcm: toBase64(new Uint8Array(i16.buffer)), prompt: st.title });
    if (!res?.ok) throw new Error(res?.error || '本机语音识别没有响应');
    if (st !== V) return;
    applyWhisper(st, job.from, to, job.open && to >= job.to - 50, res.data || []);
  }

  // Whisper 陷入循环时会一遍遍重复同一串词。返回开始重复的位置，没有返回 -1。
  // 一个词连续 4 次、2～3 个词连续 3 次、4 个词以上连续 2 次才算（正常说话的 very very、no no no 不算）
  function repeatAt(keys) {
    for (let i = 0; i < keys.length; i++) {
      for (let n = 1; n <= 10; n++) {
        const need = n === 1 ? 4 : n <= 3 ? 3 : 2;
        if (i + n * need > keys.length) break;
        let same = true;
        for (let r = 1; r < need && same; r++) for (let k = 0; k < n; k++) if (keys[i + k] !== keys[i + r * n + k]) {
          same = false;
          break;
        }
        if (same && keys.slice(i, i + n).join('').length > 0) return i;
      }
    }
    return -1;
  }

  // Whisper 常把 um、uh、you know 和重复的词“清理”掉，可这些正是口语的一部分。
  // YouTube 自动字幕是逐字记的：两边对齐后，Whisper 漏掉、而自动字幕里有的口头语和紧挨着的重复词，按自动字幕的时间插回去
  const FILLERS = new Set(['uh', 'um', 'umm', 'uhm', 'uhh', 'er', 'erm', 'ah', 'eh', 'hmm', 'hm', 'mm', 'mhm', 'oh']);
  const PHRASES = ['you know', 'i mean', 'you see', 'kind of', 'sort of', 'like'];
  // 一串词是不是全由口头语和重复词组成（um you know、to you know、I I…）。
  // 是的话返回每个词后面要不要加逗号；repeatOf 是空隙前后紧挨着的词，和它一样的算重复
  function fillerCommas(run, repeatOf) {
    const commas = [];
    let filler = false;
    for (let i = 0; i < run.length; ) {
      if (i + 1 < run.length && PHRASES.includes(`${run[i]} ${run[i + 1]}`)) {
        commas.push(false, true);
        filler = true;
        i += 2;
      } else if (FILLERS.has(run[i]) || PHRASES.includes(run[i])) {
        commas.push(true);
        filler = true;
        i++;
      } else if (repeatOf.includes(run[i])) {
        commas.push(false);
        i++;
      } else return null;
    }
    return filler ? commas : null;
  }

  function restoreFillers(st, words, from, end) {
    const asr = st.words.filter((x) => x.t >= from - 300 && x.t < end && !/^\[.*\]$/.test(x.w) && key(x.w));
    if (!asr.length || !words.length) return;
    const wk = words.map((x) => key(x.w));
    const ak = asr.map((x) => key(x.w));
    const m = align(wk, ak); // 自动字幕每个词对应 Whisper 的第几个词，对不上是 -1
    const inserts = []; // [插在 Whisper 第几个词前面, 要插的词, 后面那个词在自动字幕里的写法]
    let j = 0;
    while (j < ak.length) {
      if (m[j] >= 0) {
        j++;
        continue;
      }
      let j2 = j;
      while (j2 < ak.length && m[j2] < 0) j2++;
      const prev = j > 0 ? m[j - 1] : -1;
      const next = j2 < ak.length ? m[j2] : words.length;
      // 段落开头：起点之前的词属于上一段，不算
      let js = j;
      if (prev < 0) while (js < j2 && asr[js].t < from) js++;
      const run = ak.slice(js, j2);
      // 只补 Whisper 那边完全没词的空隙：是它删掉的，不是听成了别的词
      // 段落开头（prev = -1）也补，只要是口头语
      if (next === prev + 1 && run.length && run.length <= 4) {
        const commas = fillerCommas(run, prev >= 0 ? [wk[prev], wk[next]] : []);
        // 重复：和紧挨着的前几个或后几个词一样（in in、were were、I I、to to）
        const text = run.join(' ');
        const repeat = prev >= 0 && (text === wk.slice(Math.max(0, prev - run.length + 1), prev + 1).join(' ') || text === wk.slice(next, next + run.length).join(' '));
        if (commas || repeat) {
          const ws = asr.slice(js, j2).map((x, i) => ({ w: commas?.[i] ? `${x.w.replace(/[,.]$/, '')},` : x.w, s: x.t, e: x.t + 250, p: 1 }));
          // 口头语前面也要有逗号：“to, you know, to run”“called, you know, the”
          const starts = commas ? run.map((k, i) => FILLERS.has(k) || PHRASES.includes(k) || PHRASES.includes(`${k} ${run[i + 1]}`)) : [];
          ws.starts = starts;
          inserts.push([next, ws, asr[j2]?.w]);
        }
      }
      j = j2;
    }
    for (const [at, ws, nextAsr] of inserts.reverse()) {
      // 插在句首：第一个补回的词大写，后面那个词按自动字幕的大小写（自动字幕只有专有名词大写）
      const sentenceStart = at === 0 || /[.?!…]["'”’)\]]*$/.test(words[at - 1].w);
      if (sentenceStart) {
        ws[0].w = ws[0].w[0].toUpperCase() + ws[0].w.slice(1);
        const nx = words[at];
        if (nx && nextAsr && /^[a-z]/.test(nextAsr) && nx.w !== 'I' && !/^I'/.test(nx.w)) nx.w = nx.w[0].toLowerCase() + nx.w.slice(1);
      }
      // 补回的词用自动字幕的时间，但 Whisper 的时间常常早个一秒左右：夹在前后两个词之间，保证时间顺序不乱
      // （乱了的话，按时间切段时会把后面的词漏掉）
      const lo = at > 0 ? words[at - 1].s : -Infinity;
      const hi = at < words.length ? words[at].s : Infinity;
      for (const x of ws) x.s = x.e = Math.min(hi, Math.max(lo, x.s));
      ws.starts.forEach((isStart, i) => {
        if (!isStart || (i > 0 && ws.starts[i - 1])) return; // 连在一起的口头语只在最前面加
        const before = i > 0 ? ws[i - 1] : sentenceStart ? null : words[at - 1];
        if (before && !/[,.?!;:…—–-]$/.test(before.w)) before.w += ',';
      });
      words.splice(at, 0, ...ws);
    }
  }

  // 按句末标点把词连成句子，太长的在中间附近的逗号处切开
  function sentencesFromWords(words) {
    const groups = [];
    let cur = [];
    for (const w of words) {
      cur.push(w);
      if (/[.?!…]["'”’)\]]*$/.test(w.w) && !/^(Mr|Mrs|Ms|Dr|St|vs|etc|e\.g|i\.e)\.$/i.test(w.w)) {
        groups.push(cur);
        cur = [];
      }
    }
    if (cur.length) groups.push(cur);
    const out = [];
    const split = (g) => {
      if (g.length <= 28) return out.push(g);
      const mid = g.length / 2;
      let best = -1;
      g.forEach((w, i) => {
        if (i >= 6 && i <= g.length - 6 && /[,;:—–]$/.test(w.w) && (best < 0 || Math.abs(i - mid) < Math.abs(best - mid))) best = i;
      });
      if (best < 0) return out.push(g);
      split(g.slice(0, best + 1));
      split(g.slice(best + 1));
    };
    groups.forEach(split);
    return out.map((g) => ({ s: g[0].s, end: g[g.length - 1].e, en: g.map((w) => w.w).join(' '), done: /[.?!…]["'”’)\]]*$/.test(g[g.length - 1].w) }));
  }

  function applyWhisper(st, from, to, open, segments) {
    const words = [];
    let broken = false; // 中间跳过了一段（没人说话），下一个片段不能接到前面的词上
    for (const g of segments) {
      if (g.nsp > 0.6 && g.lp < -0.8) {
        broken = true; // 这一段多半没人说话
        continue;
      }
      for (const [txt, s, e, p] of g.words) {
        const t = String(txt);
        if (/^\s*(\[_|<\|)/.test(t)) continue; // Whisper 的特殊标记
        const w = t.trim();
        if (!w) continue;
        const ws = from + s * 1000;
        const we = from + e * 1000;
        // 词片段：前面没有空格的接到上一个词后面（Del + gado → Delgado）。
        // 只看空格，不看分段：Whisper 有时把一个词从中间分到两段里（' ind' | 下一段 'eterm' 'inate'）
        if (/^\s/.test(t) || !words.length || broken) words.push({ w, s: ws, e: we, p });
        else {
          const last = words[words.length - 1];
          last.w += w;
          last.e = we;
        }
        broken = false;
      }
    }
    // 段首半个词：开头 0.3 秒内听到的词，自动字幕在这附近又没有，多半是上一个词被切开后剩下的尾音
    if (words.length > 1 && words[0].s - from < 300) {
      const k = key(words[0].w);
      const near = st.words.some((x) => x.t >= from - 1000 && x.t < from + 1000 && key(x.w) === k);
      if (k && !near) {
        st.log?.push(['whisper-cut-word', Math.round(from), words[0].w]);
        words.shift();
      }
    }
    // 检查一：陷入重复（the idea of the technology, the idea of the technology…）——从重复开始的地方整段截掉
    let end = to;
    const rep = repeatAt(words.map((x) => key(x.w)));
    if (rep >= 0) {
      st.log?.push(['whisper-repeat', Math.round(words[rep].s)]);
      end = words[rep].s;
      words.length = rep;
    }
    restoreFillers(st, words, from, end);
    const sents = sentencesFromWords(words);
    // 后面还有声音：最后一句可能没说完，留给下一段
    if ((open || rep >= 0) && sents.length > 1) {
      const last = sents[sents.length - 1];
      // 留给下一段之后剩下不到 8 秒，就不留了，整段都用（否则剩得太短会被当成没听写，那几句只剩原始字幕、没有中文）
      if ((!last.done || last.end > to - 1000) && (rep >= 0 || last.s - from >= 8000)) {
        sents.pop();
        end = last.s;
      }
    }
    // 截完几乎什么都没剩（一开头就重复）：这 10 秒交给 AI 按自动字幕断句翻译，Whisper 接着往后听写
    if (end - from < 2000) {
      addCov(st, from, Math.min(to, from + 10000));
      return;
    }
    addCov(st, from, end);
    // 和自动字幕大体对一下：对不上的多半是广告，或者没人说话时编出来的
    const asr = st.words.filter((x) => x.t >= from && x.t < end && !/^\[.*\]$/.test(x.w)).map((x) => key(x.w)).filter(Boolean);
    const heard = sents.flatMap((x) => x.en.split(/\s+/)).map(key).filter(Boolean);
    if (asr.length >= 6) {
      const bag = new Map();
      asr.forEach((k) => bag.set(k, (bag.get(k) || 0) + 1));
      let hit = 0;
      for (const k of heard) if (bag.get(k) > 0) {
        hit++;
        bag.set(k, bag.get(k) - 1);
      }
      if (hit / asr.length < 0.25) return st.log?.push(['whisper-rejected', from]);
    } else if (heard.length > 8) return st.log?.push(['whisper-rejected', from]);

    // 检查二：逐句和同一时间段的自动字幕对照，对不上的句子丢掉，那段继续显示自动字幕
    const dropped = [];
    const kept = sents.filter((x, i) => {
      // Whisper 的时间常比自动字幕早一秒左右，前后各放宽 1.5 秒再对照
      const a = x.s - 1500;
      const b = (sents[i + 1]?.s ?? x.end) + 1500;
      const near = st.words.filter((w) => w.t >= a && w.t < b && !/^\[.*\]$/.test(w.w)).map((w) => key(w.w)).filter(Boolean);
      const mine = x.en.split(/\s+/).map(key).filter(Boolean);
      const bag = new Map();
      near.forEach((k) => bag.set(k, (bag.get(k) || 0) + 1));
      let hit = 0;
      for (const k of mine) if (bag.get(k) > 0) {
        hit++;
        bag.set(k, bag.get(k) - 1);
      }
      // 一长串没有标点：听写偶尔整段不加标点，断不了句，会变成一句几十个词的字幕。也交回去，由 AI 按自动字幕加标点断句
      const noPunct = mine.length > 20 && !/[,.?!;:—]/.test(x.en.replace(/[.?!…]["'”’)\]]*$/, ''));
      const bad = noPunct || (near.length >= 3 ? mine.length >= 4 && hit / mine.length < 0.3 : mine.length >= 6);
      if (bad) {
        dropped.push([x.s, sents[i + 1]?.s ?? end, sents[i + 1], sents[i - 1]]);
        st.log?.push(['whisper-drop', Math.round(x.s), x.en.slice(0, 40)]);
      }
      return !bad;
    });

    // 丢掉的句子交回自动字幕显示；但自动字幕的时间和 Whisper 差半秒到一秒，
    // 下一句（留下的）开头几个词常落在丢掉的时间段里，会显示两遍。和下一句开头对得上的词算下一句的
    // 起点也一样：自动字幕里落在丢掉的句子开始之前一点、却不属于上一句的词（整行字幕的词时间是估的，前后差个把秒），
    // 也算丢掉的这段，交给 AI；否则这几个词哪边都不显示（“Can we verify…”丢了“Can we”）
    for (const d of dropped) {
      if (!d[3] || !kept.includes(d[3])) continue;
      const tailP = d[3].en.split(/\s+/).map(key).filter(Boolean);
      const cand = st.words.filter((w) => w.t >= d[0] - 2500 && w.t < d[0] && !/^\[.*\]$/.test(w.w));
      let found = false;
      for (let n = Math.min(4, tailP.length); n > 0 && !found; n--) {
        if (n === 1 && tailP[tailP.length - 1].length < 4) break; // 只对上一个 the、and 这种短词不算数
        for (let j = cand.length - 1; j >= n - 1; j--) {
          if (cand.slice(j - n + 1, j + 1).every((w, k) => key(w.w) === tailP[tailP.length - n + k])) {
            if (cand[j + 1]) d[0] = cand[j + 1].t;
            found = true;
            break;
          }
        }
      }
    }
    for (const d of dropped) {
      if (!d[2] || !kept.includes(d[2])) continue;
      const head = d[2].en.split(/\s+/).map(key).filter(Boolean);
      const tail = st.words.filter((w) => w.t >= Math.max(d[0], d[1] - 2500) && w.t < d[1] && !/^\[.*\]$/.test(w.w));
      for (let n = Math.min(tail.length, head.length); n > 0; n--) {
        if (tail.slice(-n).every((w, j) => key(w.w) === head[j])) {
          d[1] = tail[tail.length - n].t;
          break;
        }
      }
    }
    st.sents = st.sents.filter((x) => x.s < from - 50 || x.s >= end);
    kept.forEach((x) => {
      if (!HAS_WORD.test(x.en)) return;
      const next = sents[sents.indexOf(x) + 1];
      st.sents.push({ s: x.s, e: Math.max(x.s + 800, Math.min(next ? next.s : Infinity, x.end + 1200)), en: x.en, src: 'w' });
    });
    st.sents.sort((a, b) => a.s - b.s);
    const inDropped = (t) => dropped.some(([a, b]) => t >= a && t < b);
    for (let i = 0; i < st.words.length; i++) if (st.words[i].t >= from && st.words[i].t < end && !inDropped(st.words[i].t)) st.covered[i] = 1;
  }

  async function whisperPump() {
    const st = V;
    if (!st?.ready || st.kind !== 'asr' || st.wState !== 'ok' || st.wbusy || adShowing() || Date.now() < st.wRetryAt) return;
    st.wbusy = true;
    try {
      for (;;) {
        if (st !== V || st.wState !== 'ok' || adShowing()) break;
        const info = await askPage('gloss-yt-audio-info', { videoId: st.id }, 2000);
        if (st !== V) break;
        if (!info?.ok) {
          // 一直截不到声音（比如声音不是 webm 格式）：放弃 Whisper，回到 AI 按文字纠错
          st.wNoAudio ??= Date.now();
          if (!st.wSeen && !video()?.paused && Date.now() - st.wNoAudio > 12000) {
            st.wState = 'off';
            audioOff(st);
            setStatus('没截到视频声音，改用 AI 按文字纠错', 6000);
            pump();
          }
          break;
        }
        st.wSeen = true;
        st.audioRanges = info.ranges;
        const job = pickWhisperJob(st, info.ranges);
        if (!job) break;
        // 已经领先 20 秒以上，而翻译正在跑：先让翻译用显卡，免得两边一起慢
        if (job.from > nowMs() + 20000 && st.busy) break;
        const t0 = performance.now();
        await whisperJob(st, job);
        st.log?.push(['whisper', Math.round(performance.now() - t0), Math.round(job.from), Math.round(job.to)]);
        st.wFails = 0;
        st.ver++;
        render();
        scheduleSave();
        pump();
      }
    } catch (e) {
      st.wFails = (st.wFails || 0) + 1;
      st.wRetryAt = Date.now() + 5000;
      if (st.wFails >= 3) {
        st.wState = 'off';
        audioOff(st);
        setStatus(`本机语音识别出错，改用 AI 按文字纠错：${e.message}`, 8000, true);
        pump();
      }
    } finally {
      st.wbusy = false;
    }
  }

  // ================= 按视频保存处理结果 =================
  let saveTimer;
  function cacheKey(st) {
    // :3 = 去掉 >> 等只有符号的词（词的下标变了，旧的对不上）；:2 = 保留口头语和重复词之后的版本（旧版本删过这些，不再用）；听写的 :7 = 同上去掉 >>；:6 = 没标点的长句交回 AI、整行自动字幕按字数分时间；:5 = 换成 Parakeet 听写；Whisper 的 :4 = 分段起止都落在停顿处之后的版本（:3 修好了跨段断词）
    if (st.kind === 'asr' && st.wState === 'ok') return `${st.id}:asr:whisper:7`;
    return `${st.id}:${st.kind}${st.kind === 'asr' ? `:${settings.ytFixAsr ? 'fix' : 'raw'}` : ''}:3`;
  }
  function scheduleSave() {
    clearTimeout(saveTimer);
    const st = V;
    saveTimer = setTimeout(() => {
      if (st !== V) return;
      const ranges = [];
      for (let i = 0; i < st.covered.length; i++) {
        if (!st.covered[i]) continue;
        const a = i;
        while (i < st.covered.length && st.covered[i]) i++;
        ranges.push([a, i]);
      }
      send('ytCacheSet', { key: cacheKey(st), data: { v: 1, title: st.title, sents: st.sents, ranges, wcov: st.wcov, at: Date.now() } });
    }, 2000);
  }

  // ================= 加载视频 =================
  const videoIdNow = () => (location.pathname === '/watch' ? new URLSearchParams(location.search).get('v') : null);

  async function load(videoId) {
    // ready：字幕取到、之前存的结果也恢复完之后才置 true，在那之前定时检查不能提前开始断句、翻译、听写
    // cfg：加载时用的设置，设置变了（包括在 G 菜单里改的）就按新设置重新加载
    const st = { log: [], id: videoId, kind: '', title: '', words: [], raw: [], sents: [], covered: new Uint8Array(0), busy: false, error: '', retryAt: 0, ver: 0, wState: 'off', wcov: [], wRetryAt: 0, ready: false, cfg: cfgOf(settings) };
    V = st;
    mount();
    render();
    setStatus('正在获取字幕…', 0);
    let r;
    // 播放器没准备好或者正在放广告：每秒再试，最多等 3 分钟
    for (let i = 0; i < 180; i++) {
      r = await requestCaptions(videoId);
      if (st !== V) return;
      if (r.error !== 'notready') break;
      if (i === 3 && adShowing()) setStatus('广告放完后显示字幕', 0);
      await sleep(1000);
    }
    if (st !== V) return;
    if (r.error) {
      const msg = {
        nocaptions: '这个视频没有英文字幕',
        blocked: '没拿到字幕：播放器没有请求字幕',
        empty: '没拿到字幕：YouTube 返回了空内容',
        timeout: '获取字幕超时，刷新页面再试',
        notready: '播放器还没准备好，刷新页面再试',
      }[r.error] || `获取字幕出错：${r.error}`;
      // 带上诊断信息，方便排查；点一下状态条就关掉
      setStatus(r.diag ? `${msg}（${r.diag}）` : msg, r.diag ? 0 : 8000, !!r.diag);
      return;
    }
    st.kind = r.kind;
    if (r.kind === 'asr') asrVideos.add(videoId);
    else asrVideos.delete(videoId);
    st.title = r.title;
    try {
      Object.assign(st, parseJson3(r.json, r.kind));
    } catch {
      setStatus('字幕格式看不懂，刷新页面再试', 8000);
      return;
    }
    st.covered = new Uint8Array(st.words.length);
    if (st.kind === 'manual') st.sents = manualSentences(st.raw);
    // 只有自动字幕：本机 Whisper 在运行就用它听写
    let whisperDown = false;
    if (st.kind === 'asr' && settings.ytWhisper) {
      st.wState = 'checking';
      const ok = (await send('whisperHealth'))?.data;
      if (st !== V) return;
      st.wState = ok ? 'ok' : 'off';
      whisperDown = !ok;
    }

    const cached = (await send('ytCacheGet', { key: cacheKey(st) }))?.data;
    if (st !== V) return;
    if (cached?.v === 1) {
      if (st.kind === 'asr') {
        st.sents = cached.sents || [];
        for (const [a, b] of cached.ranges || []) markCovered(st, a, Math.min(b, st.words.length));
        st.wcov = cached.wcov || [];
      } else if (cached.sents?.length === st.sents.length) {
        cached.sents.forEach((c, i) => {
          if (c.en === st.sents[i].en && c.zh != null) st.sents[i].zh = c.zh;
        });
      }
    }
    st.ready = true; // 之前存的结果恢复完了，可以开始处理
    renderMenu(); // 菜单开着的话，按加载好的状态刷新（比如 Whisper 有没有在运行）
    if (st.wState !== 'ok') audioOff(st); // 不用 Whisper（有作者字幕、关了、没在运行）：不必再截这个视频的声音
    st.ver++;
    render();
    if (!settings.ytAiReady) {
      setStatus(st.kind === 'asr' ? '自动生成的字幕。设置好 AI 接口后可以断句、纠错和翻译' : '设置好 AI 接口后会显示中文翻译', 6000);
      return;
    }
    const done = st.sents.length && st.sents.every((x) => x.zh != null) && (st.kind !== 'asr' || st.covered.every(Boolean));
    setStatus(
      done
        ? '已载入之前处理好的字幕'
        : st.wState === 'ok'
          ? '自动生成的字幕：本机语音识别正在听写，AI 翻译'
          : st.kind === 'asr'
            ? `${whisperDown ? '本机语音识别没在运行。' : ''}自动生成的字幕：AI 正在断句${settings.ytFixAsr ? '、纠错' : ''}并翻译`
            : '作者上传的字幕：AI 正在翻译',
      whisperDown ? 6000 : 4000
    );
    pump();
    whisperPump();
  }

  // ================= 显示 =================
  let root, boxEl, enEl, zhEl, statusEl, btnEl, statusTimer, resizeObs, observedPlayer;
  let shownKey = '';

  function mount() {
    const player = document.getElementById('movie_player');
    if (!player) return;
    if (!root) {
      root = document.createElement('gloss-yt');
      boxEl = h('div', 'gy-box');
      enEl = h('div', 'gy-en');
      zhEl = h('div', 'gy-zh');
      statusEl = h('div', 'gy-status');
      statusEl.hidden = true;
      statusEl.addEventListener('click', () => (statusEl.hidden = true));
      boxEl.append(enEl, zhEl);
      root.append(statusEl, boxEl);
      // 别让点击字幕穿到播放器上（单击暂停、双击全屏）
      for (const t of ['click', 'dblclick', 'mousedown']) root.addEventListener(t, (e) => e.stopPropagation());
      enEl.addEventListener('click', onWordClick);
      boxEl.addEventListener('mousedown', onPress);
      window.addEventListener('mouseup', onRelease, true);
      // 在字幕以外的地方按下鼠标（点视频画面、点网页），字幕里的选中就不要了
      window.addEventListener('mousedown', (e) => {
        const path = e.composedPath();
        if (!path.includes(root)) clearSubtitleSelection();
        // 记下是不是按在播放器上（视频画面、控制条）：这一下关掉卡片时，要等 YouTube 自己处理完这次点击再决定播不播
        downOnPlayer = !path.includes(root) && !path.includes(menuEl) && path.some((n) => n.id === 'movie_player');
      }, true);
      zhEl.addEventListener('click', onSentenceClick);
      resizeObs = new ResizeObserver(() => sizeFont());
    }
    // 切视频时 YouTube 可能重建播放器节点：换了就重新监听它的大小
    if (observedPlayer !== player) {
      resizeObs.disconnect();
      resizeObs.observe(player);
      observedPlayer = player;
    }
    if (root.parentNode !== player) player.append(root);
    player.classList.toggle('gloss-yt-on', visible);
    root.hidden = !visible;
    sizeFont();
    mountButton();
  }

  function sizeFont() {
    const player = document.getElementById('movie_player');
    if (root && player) root.style.setProperty('--gy-size', `${Math.max(14, Math.min(34, player.clientHeight * 0.042))}px`);
  }

  // 播放器右下角的开关
  let visible = true;
  function mountButton() {
    const bar = document.querySelector('#movie_player .ytp-right-controls');
    if (!bar) return;
    if (!btnEl) {
      btnEl = h('button', 'ytp-button gloss-yt-btn');
      btnEl.title = 'Gloss 中英字幕';
      btnEl.setAttribute('aria-label', 'Gloss 中英字幕');
      btnEl.append(h('span', '', 'G')); // 不用 innerHTML：YouTube 开着 Trusted Types
      btnEl.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleMenu();
      });
    }
    if (btnEl.parentNode !== bar) bar.prepend(btnEl);
    btnEl.classList.toggle('on', visible);
  }

  // ---------- G 按钮的设置菜单（样式和 YouTube 自己的设置菜单一致） ----------
  let menuEl;
  const asrVideos = new Set(); // 已知只有自动字幕的视频（重新加载时菜单用它判断要不要显示 Whisper 开关）
  function toggleMenu(open) {
    const player = document.getElementById('movie_player');
    if (!player) return;
    if (!menuEl) {
      menuEl = document.createElement('gloss-yt-menu');
      menuEl.hidden = true;
      // 菜单里的点击不要传到播放器（会暂停/播放、双击全屏）
      for (const t of ['click', 'dblclick', 'mousedown', 'mouseup']) menuEl.addEventListener(t, (e) => e.stopPropagation());
      // 点菜单和按钮以外的地方、按 Esc 就收起
      document.addEventListener('mousedown', (e) => {
        if (!menuEl.hidden && !e.composedPath().some((n) => n === menuEl || n === btnEl)) menuEl.hidden = true;
      }, true);
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !menuEl.hidden) menuEl.hidden = true;
      }, true);
    }
    if (menuEl.parentNode !== player) player.append(menuEl);
    menuEl.hidden = !(open ?? menuEl.hidden);
    if (!menuEl.hidden) renderMenu();
  }

  function renderMenu() {
    if (!menuEl || menuEl.hidden) return;
    const row = (label, on, onClick, hint) => {
      const r = h('div', 'gm-row');
      r.setAttribute('role', 'menuitemcheckbox');
      r.setAttribute('aria-checked', String(on));
      r.append(h('span', 'gm-label', label));
      if (hint) r.append(h('span', 'gm-hint', hint));
      r.append(h('span', `gm-switch${on ? ' on' : ''}`));
      r.addEventListener('click', onClick);
      return r;
    };
    const rows = [h('div', 'gm-title', 'Gloss 字幕')];
    rows.push(row('显示 Gloss 字幕', visible, () => {
      visible = !visible;
      mount();
      renderMenu();
    }));
    rows.push(row('中文字幕', settings.ytShowZh !== false, () => saveSetting('ytShowZh', settings.ytShowZh === false)));
    // 只有自动字幕的视频才用得上 Whisper
    // 切换 Whisper 会重新加载当前视频，加载那几秒还不知道字幕类型：按之前记下的类型照常显示这一项，不让它消失
    if (V?.kind === 'asr' || (V && !V.ready && asrVideos.has(V.id))) {
      const down = V.ready && settings.ytWhisper && V.wState === 'off'; // 检查完才提示“没在运行”
      rows.push(row('用本机语音识别听写', !!settings.ytWhisper, () => saveSetting('ytWhisper', !settings.ytWhisper), down ? '没在运行' : ''));
    }
    const more = h('div', 'gm-row gm-link', '更多设置…');
    more.addEventListener('click', () => {
      send('openPage', { page: 'options' });
      toggleMenu(false);
    });
    rows.push(h('div', 'gm-sep'), more);
    menuEl.replaceChildren(...rows);
  }

  // 菜单里的开关直接存进设置（其他打开着的 YouTube 页面也会跟着变），界面先按新值更新
  async function saveSetting(k, v) {
    settings = { ...settings, [k]: v };
    shownKey = '';
    render();
    renderMenu();
    const { settings: cur = {} } = await chrome.storage.local.get('settings');
    await chrome.storage.local.set({ settings: { ...cur, [k]: v } });
  }

  function unmount() {
    menuEl?.remove();
    root?.remove();
    btnEl?.remove();
    document.getElementById('movie_player')?.classList.remove('gloss-yt-on');
  }

  function setStatus(text, ms = 4000, err = false) {
    if (!statusEl) return;
    clearTimeout(statusTimer);
    statusEl.textContent = text ? `Gloss · ${text}` : '';
    statusEl.classList.toggle('err', err);
    statusEl.hidden = !text;
    if (text && ms) statusTimer = setTimeout(() => (statusEl.hidden = true), ms);
  }

  // 当前该显示哪句
  function current() {
    const t = nowMs();
    const i = sentIndexAt(t);
    if (i >= 0 && t < V.sents[i].e) return { i, st: V.sents[i] };
    // 自动字幕还没断好的地方，先显示原始字幕
    if (V.kind === 'asr' && V.raw.length) {
      const wi = wordIndexAt(t);
      if (!V.covered[wi]) {
        let r = -1;
        for (let k = 0; k < V.raw.length && V.raw[k].s <= t; k++) r = k;
        if (r >= 0 && t < V.raw[r].e) return { i: `r${r}`, st: { s: V.raw[r].s, e: V.raw[r].e, en: V.raw[r].text, raw: true } };
      }
    }
    return null;
  }

  let shown = null;
  function render() {
    if (!root || !V) return;
    const c = visible && !adShowing() ? current() : null;
    const vocab = window.__glossUI?.vocab?.();
    const k = c ? `${V.id}|${c.i}|${V.ver}|${window.__glossUI?.vocabVer || 0}|${vocab ? 1 : 0}|${settings.ytShowZh === false ? 0 : 1}` : '';
    if (k === shownKey) return;
    shownKey = k;
    shown = c?.st || null;
    boxEl.hidden = !c;
    if (!c) return;
    const { st } = c;
    boxEl.classList.toggle('raw', !!st.raw);
    const fixes = new Map(st.fix || []);
    // 生词本里的词（包括变形和短语）在句子里的位置
    const hits = [];
    if (vocab) {
      vocab.regex.lastIndex = 0;
      for (const m of st.en.matchAll(vocab.regex)) {
        const head = vocab.termMap[m[0].toLowerCase()];
        hits.push([m.index, m.index + m[0].length, vocab.glossMap[head] || '']);
      }
    }
    const parts = [];
    let wi = 0;
    let pos = 0;
    for (const tok of st.en.split(/(\s+)/)) {
      const at = pos;
      pos += tok.length;
      if (!tok) continue;
      if (/^\s+$/.test(tok)) {
        parts.push(' ');
        continue;
      }
      const span = h('span', 'gy-w', tok);
      const hit = hits.find(([a, b]) => a < at + tok.length && b > at);
      if (hit) {
        span.classList.add('gy-hl');
        if (hit[2]) span.title = `生词本：${hit[2]}`;
      }
      if (fixes.has(wi)) {
        span.classList.add('fix');
        const o = fixes.get(wi);
        span.title = o ? `自动字幕原来识别成：${o}` : '自动字幕里没有这个词，AI 补上的';
      }
      parts.push(span);
      wi++;
    }
    enEl.replaceChildren(...parts);
    if (st.raw) zhEl.textContent = '';
    else if (st.zh == null) zhEl.replaceChildren(h('span', 'gy-wait', settings.ytAiReady ? '翻译中…' : ''));
    else zhEl.textContent = st.zh;
    zhEl.title = st.raw || st.zh == null ? '' : '点一下讲解这句';
    zhEl.hidden = settings.ytShowZh === false; // 菜单里关了中文字幕
  }

  // ================= 点词、点句 =================
  let pausedByUs = false;
  let resumeTimer;
  let downOnPlayer = false;
  function pauseForPopup() {
    clearTimeout(resumeTimer);
    const v = video();
    if (v && !v.paused) {
      v.pause();
      pausedByUs = true;
    }
    const ui = window.__glossUI;
    if (ui)
      ui.onHide = () => {
        // 关掉弹窗后接着播；如果是马上又点了别的词，就不播
        clearSubtitleSelection();
        const resume = () => {
          if (pausedByUs && video()?.paused) video().play();
          pausedByUs = false;
          if (window.__glossUI) window.__glossUI.onHide = null;
        };
        // 点视频画面关掉的：YouTube 会在松开后约 0.2 秒切换一次播放/暂停（它要先分清单击还是双击）。
        // 我们抢先播了，它再一切换就又停了，得再点一下。所以等它切换完：它已经播了就不管，没播（拖走了、点的是进度条）再由我们播
        if (downOnPlayer) {
          window.addEventListener('mouseup', () => (resumeTimer = setTimeout(resume, 500)), { capture: true, once: true });
        } else resumeTimer = setTimeout(resume, 250);
      };
  }
  const watchUrl = (ms) => `https://www.youtube.com/watch?v=${V.id}&t=${Math.floor(ms / 1000)}s`;

  // 清掉字幕里的选中：不然点视频画面、点别处时，它还会被当成新的选中再弹一次
  function clearSubtitleSelection() {
    const sel = getSelection();
    if (sel?.rangeCount && enEl?.contains(sel.anchorNode)) sel.removeAllRanges();
  }

  // 按下字幕就暂停：拖选几个词时字幕不会换走
  let pressing = false;
  function onPress(e) {
    if (e.button !== 0) return;
    pressing = true;
    clearTimeout(resumeTimer);
    const v = video();
    if (v && !v.paused) {
      v.pause();
      pausedByUs = true;
    }
  }
  // 松开：拖选了几个词查短语，选得多（或整句）就翻译讲解；只是点了一下空白处就接着播
  function onRelease(e) {
    if (!pressing) return;
    pressing = false;
    setTimeout(() => {
      const ui = window.__glossUI;
      const sel = getSelection();
      const text = (sel?.toString() || '').replace(/\s+/g, ' ').trim();
      const inside = sel?.rangeCount && enEl.contains(sel.anchorNode) && enEl.contains(sel.focusNode);
      if (text && inside && shown && ui) {
        const rect = sel.getRangeAt(0).getBoundingClientRect();
        const clean = text.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9']+$/g, '');
        if (!clean) return;
        const letters = (t) => t.replace(/[^A-Za-z0-9]/g, '').length;
        const whole = letters(clean) >= letters(shown.en) * 0.8;
        pauseForPopup();
        if (!whole && clean.split(' ').length <= 6 && !/[.?!]\s/.test(clean)) {
          ui.showWord(clean, shown.raw ? '' : shown.en, rect, { url: watchUrl(shown.s) });
        } else if (whole && !shown.raw && shown.zh) {
          ui.showSentence(shown.en, boxEl.getBoundingClientRect(), { translation: shown.zh });
        } else ui.showSentence(text, rect);
        return;
      }
      // 点在词上由 onWordClick 处理（click 紧跟着就到）；其他情况没有弹窗就接着播
      if (!e.target?.closest?.('.gy-w') && !ui?.isOpen?.() && pausedByUs) {
        video()?.play();
        pausedByUs = false;
      }
    }, 10);
  }

  function onWordClick(e) {
    const span = e.target.closest('.gy-w');
    const ui = window.__glossUI;
    if (!span || !shown || !ui || getSelection()?.toString()) return;
    const word = span.textContent.replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, '');
    if (!word) return;
    pauseForPopup();
    ui.showWord(word, shown.raw ? '' : shown.en, span.getBoundingClientRect(), { url: watchUrl(shown.s) });
  }

  function onSentenceClick() {
    const ui = window.__glossUI;
    if (!shown || shown.raw || !shown.zh || !ui) return;
    pauseForPopup();
    ui.showSentence(shown.en, boxEl.getBoundingClientRect(), { translation: shown.zh });
  }

  window.__glossYtState = () => V; // 只给测试页看处理进度

  // ================= 快捷键：A 上一句、S 重复这句、D 下一句 =================
  function navUnits() {
    const list = [...V.sents];
    // 自动字幕还没断好句的地方，按原始字幕行跳
    if (V.kind === 'asr') for (const r of V.raw) if (!V.covered[wordIndexAt(r.s)]) list.push(r);
    return list.sort((a, b) => a.s - b.s);
  }

  function onKey(e) {
    if (!V || !visible || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    const key = e.key?.toLowerCase();
    if (key !== 'a' && key !== 's' && key !== 'd') return;
    // 在搜索框、评论框里打字时不拦
    const el = e.composedPath?.()[0] || e.target;
    if (el?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el?.tagName || '')) return;
    if (adShowing()) return;
    const v = video();
    const list = navUnits();
    if (!v || !list.length) return;
    e.preventDefault();
    e.stopPropagation();
    const t = nowMs();
    let i = -1;
    for (let k = 0; k < list.length && list[k].s <= t + 80; k++) i = k;
    const j = key === 's' ? Math.max(i, 0) : key === 'a' ? Math.max(i - 1, 0) : Math.min(i + 1, list.length - 1);
    window.__glossUI?.hide();
    v.currentTime = list[j].s / 1000;
    v.play?.();
    shownKey = '';
    render();
  }
  window.addEventListener('keydown', onKey, true);

  // ================= 启动和切换视频 =================
  function enabledHere() {
    if (!settings?.ytEnabled) return false;
    const host = location.hostname.replace(/^www\./, '');
    return !String(settings.excludedSites || '')
      .split('\n')
      .map((x) => x.trim().replace(/^www\./, ''))
      .some((d) => d && (host === d || host.endsWith(`.${d}`)));
  }

  // 这些设置变了，当前视频要按新设置重新处理
  const RELOAD_KEYS = ['ytFixAsr', 'ytWhisper', 'whisperUrl', 'ytAi', 'ytApiBase', 'ytModel', 'ytAiReady'];
  const cfgOf = (s) => RELOAD_KEYS.map((k) => String(s?.[k])).join('|');

  let lastId = null;
  function check() {
    if (!alive() || !settings) return;
    const id = enabledHere() ? videoIdNow() : null;
    if (id !== lastId) {
      lastId = id;
      V = null;
      shownKey = '';
      if (id) load(id);
      else unmount();
    }
    if (id) {
      mount();
      render();
      if (V && !V.busy) pump();
      if (V) whisperPump();
    }
  }

  async function init() {
    const res = await send('getSettings');
    settings = res?.ok ? res.data : null;
    if (!settings) return;
    document.addEventListener('yt-navigate-finish', () => setTimeout(check, 300));
    setInterval(() => {
      if (!document.hidden) render();
    }, 150);
    setInterval(check, 1000);
    chrome.storage.onChanged.addListener(async (changes) => {
      if (!changes.settings || !alive()) return;
      const r = await send('getSettings');
      if (!r?.ok) return;
      settings = r.data;
      // 和当前视频加载时用的设置比：G 菜单里改开关时 settings 已经先改了，拿它当“之前”会发现不了变化
      if (V && V.cfg !== cfgOf(settings) && lastId) lastId = null; // 下一次检查时按新设置重新加载
      check();
      renderMenu();
    });
    check();
  }

  init();
})();
