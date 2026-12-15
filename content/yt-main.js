// 运行在 YouTube 网页自己的环境里（manifest 里 world: MAIN），只负责取字幕。
// 没登录时，YouTube 要求字幕请求带上播放器生成的验证令牌（pot），插件自己拼的地址只会拿到空内容。
// 所以按顺序试三条路：
//   1. 借用播放器请求字幕时用过的地址，把语言和类型换成要的那条英文字幕；
//   2. 直接请求字幕的原始地址（登录状态下有时不需要令牌）；
//   3. 直接用播放器收到的字幕内容（只要它请求的正好是英文）。
// 地址还没有时，让播放器打开一次字幕；原来是关着的，拿到后关回去。
(() => {
  if (window.__glossYtMain) return;
  window.__glossYtMain = true;

  const seen = new Map(); // videoId -> 最近一次字幕请求地址（带令牌的优先）
  const bodies = new Map(); // videoId -> [{ url, text }] 播放器收到的字幕内容
  let seenCount = 0;

  const parse = (url) => {
    try {
      const u = new URL(url, location.href);
      // 只认 YouTube 自己的字幕地址：之后会带着登录信息去请求它
      return u.origin === location.origin && u.pathname.endsWith('/api/timedtext') && u.searchParams.get('v') ? u : null;
    } catch {
      return null;
    }
  };
  const note = (url) => {
    const u = parse(url);
    if (!u) return;
    seenCount++;
    const v = u.searchParams.get('v');
    const old = seen.get(v);
    if (!old || u.searchParams.has('pot') || !new URL(old).searchParams.has('pot')) {
      seen.delete(v);
      seen.set(v, u.href);
      while (seen.size > 10) seen.delete(seen.keys().next().value); // 只留最近 10 个视频
    }
  };
  const keepBody = (url, text) => {
    const u = parse(url);
    if (!u || !text) return;
    const v = u.searchParams.get('v');
    const list = [...(bodies.get(v) || []).slice(-2), { url: u.href, text }];
    bodies.delete(v);
    bodies.set(v, list);
    while (bodies.size > 5) bodies.delete(bodies.keys().next().value); // 只留最近 5 个视频，每个最多 3 份
  };

  const origFetch = window.fetch;
  window.fetch = function (input) {
    const url = typeof input === 'string' ? input : input?.url || String(input);
    note(url);
    const p = origFetch.apply(this, arguments);
    if (parse(url)) p.then((res) => res.clone().text().then((t) => keepBody(url, t))).catch(() => {});
    return p;
  };
  const origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (_method, url) {
    const s = String(url);
    note(s);
    if (parse(s)) {
      this.addEventListener('load', () => {
        try {
          const r = this.responseType === '' || this.responseType === 'text' ? this.responseText
            : this.responseType === 'json' ? JSON.stringify(this.response)
            : this.responseType === 'arraybuffer' ? new TextDecoder().decode(this.response) : '';
          keepBody(s, r);
        } catch {}
      });
    }
    return origOpen.apply(this, arguments);
  };
  const scanTimings = () => {
    try {
      for (const e of performance.getEntriesByType('resource')) if (e.name.includes('/api/timedtext')) note(e.name);
    } catch {}
  };
  try {
    new PerformanceObserver((list) => list.getEntries().forEach((e) => note(e.name))).observe({ type: 'resource', buffered: true });
  } catch {}

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const player = () => document.getElementById('movie_player');
  const ccButton = () => document.querySelector('#movie_player .ytp-subtitles-button');
  const ccOn = () => ccButton()?.getAttribute('aria-pressed') === 'true';

  async function waitFor(videoId, ms) {
    for (let t = 0; ; t += 150) {
      scanTimings();
      if (seen.has(videoId) || t >= ms) return seen.has(videoId);
      await sleep(150);
    }
  }

  const isJson3 = (t) => {
    try {
      return Array.isArray(JSON.parse(t).events);
    } catch {
      return false;
    }
  };
  async function tryFetch(url) {
    try {
      const t = await (await origFetch(url, { credentials: 'include' })).text();
      return isJson3(t) ? t : '';
    } catch {
      return '';
    }
  }
  // 把一个字幕地址改成指定那条字幕、json3 格式
  function retarget(url, track) {
    const u = new URL(url, location.href);
    const base = new URL(track.baseUrl, location.href);
    for (const k of ['lang', 'kind', 'name']) {
      if (base.searchParams.has(k)) u.searchParams.set(k, base.searchParams.get(k));
      else u.searchParams.delete(k);
    }
    if (track.kind === 'asr') u.searchParams.set('kind', 'asr');
    u.searchParams.delete('tlang');
    u.searchParams.set('fmt', 'json3');
    return u.href;
  }

  async function getCaptions(videoId) {
    const p = player();
    const pr = p?.getPlayerResponse?.();
    if (!pr || pr.videoDetails?.videoId !== videoId) return { error: 'notready' };
    const tracks = pr.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
    const en = tracks.filter((t) => /^en(\b|-)/i.test(t.languageCode));
    // 作者上传的英文字幕优先，没有再用自动生成的
    const track = en.find((t) => t.kind !== 'asr') || en.find((t) => t.kind === 'asr');
    const info = { title: pr.videoDetails.title || '', lengthSec: Number(pr.videoDetails.lengthSeconds) || 0 };
    if (!track) return { error: 'nocaptions', ...info };
    const ok = (json) => ({ kind: track.kind === 'asr' ? 'asr' : 'manual', lang: track.languageCode, json, ...info });
    const tried = [];

    // 已经有播放器用过的地址：直接借用
    if (await waitFor(videoId, 0)) {
      const json = await tryFetch(retarget(seen.get(videoId), track));
      if (json) return ok(json);
      tried.push('借用地址');
    }
    // 原始地址（不需要令牌时能直接拿到）
    const direct = await tryFetch(retarget(track.baseUrl, track));
    if (direct) return ok(direct);
    tried.push('原始地址');

    // 让播放器打开一次字幕
    const adNow = p.classList.contains('ad-showing') || p.classList.contains('ad-interrupting');
    if (adNow) return { error: 'notready' }; // 广告放完再试
    const wasOn = ccOn();
    const before = seen.get(videoId);
    // 等字幕请求要好几秒：这期间切了视频或开始放广告，就停下，别去点新视频的字幕按钮
    const gone = () => player()?.getVideoData?.()?.video_id !== videoId || p.classList.contains('ad-showing') || p.classList.contains('ad-interrupting');
    try {
      p.loadModule?.('captions');
      p.setOption?.('captions', 'track', { languageCode: track.languageCode });
    } catch {}
    const changed = async (ms) => {
      for (let t = 0; t < ms; t += 150) {
        scanTimings();
        if (seen.get(videoId) && (seen.get(videoId) !== before || bodies.has(videoId))) return true;
        await sleep(150);
      }
      return false;
    };
    if (!(await changed(5000)) && !ccOn() && !gone()) {
      ccButton()?.click();
      await changed(5000);
    }
    await sleep(300); // 等播放器的那次请求收完，好用它的内容
    if (gone()) return { error: 'notready' }; // 字幕那边会在广告后重试；切了视频的话它已经不要这个结果了
    let json = '';
    if (seen.has(videoId)) {
      json = await tryFetch(retarget(seen.get(videoId), track));
      if (!json) tried.push('打开字幕后借用地址');
    }
    // 最后：用播放器自己收到的内容（它请求的是同一条英文字幕时）
    if (!json) {
      const want = track.kind === 'asr' ? 'asr' : '';
      const hit = [...(bodies.get(videoId) || [])].reverse().find(({ url, text }) => {
        const u = new URL(url);
        return /^en/i.test(u.searchParams.get('lang') || '') && !u.searchParams.get('tlang') && (u.searchParams.get('kind') || '') === want && isJson3(text);
      });
      if (hit) json = hit.text;
      else tried.push('播放器收到的内容');
    }
    // 字幕原本是关着的：关回去，不改变你在 YouTube 的字幕偏好
    if (!wasOn && ccOn()) ccButton()?.click();
    if (json) return ok(json);
    const diag = `看到字幕请求 ${seenCount} 次，本视频 ${seen.has(videoId) ? (new URL(seen.get(videoId)).searchParams.has('pot') ? '有带令牌的地址' : '有地址但不带令牌') : '没有地址'}，截到内容 ${(bodies.get(videoId) || []).length} 份；试过：${tried.join('、')}`;
    return { error: seen.has(videoId) ? 'empty' : 'blocked', diag, ...info };
  }

  // ================= 截取声音：给本机 Whisper 听写用 =================
  // 播放器会把接下来几十秒的声音先放进缓冲区（MediaSource）。这里留一份 webm/opus 数据，
  // 按 Cluster（约 10 秒一块）切开并记下时间，插件按时间段取出来解码、交给 Whisper。
  const audioBufs = []; // { sb, vid, inits, clusters: [{ t, init, bytes }], pending, initOpen, scale }
  const concat = (a, b) => {
    const c = new Uint8Array(a.length + b.length);
    c.set(a, 0);
    c.set(b, a.length);
    return c;
  };
  const toU8 = (d) => (d instanceof ArrayBuffer ? new Uint8Array(d.slice(0)) : new Uint8Array(d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength)));

  // EBML 元素头：ID（带标记位）+ 长度；数据不够返回 null
  function readHead(b, p) {
    if (p >= b.length) return null;
    const idLen = Math.clz32(b[p]) - 23;
    if (idLen < 1 || idLen > 4 || p + idLen >= b.length) return idLen < 1 || idLen > 4 ? { bad: true } : null;
    let id = 0;
    for (let i = 0; i < idLen; i++) id = id * 256 + b[p + i];
    const q = p + idLen;
    const szLen = Math.clz32(b[q]) - 23;
    if (szLen < 1 || szLen > 8) return { bad: true };
    if (q + szLen > b.length) return null;
    let size = b[q] & (0xff >> szLen);
    let allOnes = size === 0xff >> szLen;
    for (let i = 1; i < szLen; i++) {
      size = size * 256 + b[q + i];
      if (b[q + i] !== 0xff) allOnes = false;
    }
    return { id, len: idLen + szLen, size, unknown: allOnes };
  }
  const readUint = (b, p, n) => {
    let v = 0;
    for (let i = 0; i < n; i++) v = v * 256 + b[p + i];
    return v;
  };
  const CLUSTER = 0x1f43b675;
  function findCluster(b, from) {
    for (let i = from; i + 3 < b.length; i++) if (b[i] === 0x1f && b[i + 1] === 0x43 && b[i + 2] === 0xb6 && b[i + 3] === 0x75) return i;
    return -1;
  }
  // Cluster 里的 Timecode（ID E7），单位是 TimecodeScale
  function clusterTime(b, body, end) {
    for (let p = body, n = 0; p < end && n < 4; n++) {
      const el = readHead(b, p);
      if (!el || el.bad) return null;
      if (el.id === 0xe7) return readUint(b, p + el.len, el.size);
      p += el.len + el.size;
    }
    return null;
  }
  const SKIP_IDS = new Set([0x114d9b74, 0x1549a966, 0x1654ae6b, 0x1c53bb6b, 0x1254c367, 0x1043a770, 0xec, 0xbf, 0x1941a469]);

  function feed(ab, u8) {
    const b = ab.pending.length ? concat(ab.pending, u8) : u8;
    let p = 0;
    let initStart = ab.initOpen ? 0 : -1;
    for (;;) {
      const el = readHead(b, p);
      if (!el) break;
      if (el.bad) {
        const q = findCluster(b, p + 1); // 数据接不上（比如拖动进度条后）：找下一个 Cluster 重新对齐
        if (q < 0) {
          p = Math.max(p, b.length - 3);
          break;
        }
        p = q;
        continue;
      }
      const body = p + el.len;
      if (el.id === 0x1a45dfa3) {
        // EBML 头：新的初始化数据开始（换了音质也会重新来一份）
        initStart = p;
        if (body + el.size > b.length) break;
        p = body + el.size;
      } else if (el.id === 0x18538067) {
        p = body; // Segment：进到里面
      } else if (el.id === CLUSTER) {
        if (initStart >= 0) {
          ab.inits.push(b.slice(initStart, p));
          initStart = -1;
        }
        const end = el.unknown ? findCluster(b, body) : body + el.size;
        if (end < 0 || end > b.length) break; // 这块还没收全
        const tc = clusterTime(b, body, end);
        if (tc != null && ab.inits.length) {
          const t = (tc * ab.scale) / 1e6;
          const c = { t, init: ab.inits.length - 1, bytes: b.slice(p, end) };
          const i = ab.clusters.findIndex((x) => Math.abs(x.t - t) < 1);
          if (i >= 0) ab.clusters[i] = c;
          else ab.clusters.push(c);
          if (ab.clusters.length > 600) ab.clusters.splice(0, ab.clusters.length - 600);
        }
        p = end;
      } else if (SKIP_IDS.has(el.id)) {
        if (body + el.size > b.length) break;
        if (el.id === 0x1549a966) {
          // Info 里的 TimecodeScale（纳秒），默认 1 毫秒
          for (let q = body; q < body + el.size; ) {
            const c = readHead(b, q);
            if (!c || c.bad) break;
            if (c.id === 0x2ad7b1) ab.scale = readUint(b, q + c.len, c.size);
            q += c.len + c.size;
          }
        }
        p = body + el.size;
      } else {
        const q = findCluster(b, p + 1);
        if (q < 0) {
          p = Math.max(p, b.length - 3);
          break;
        }
        p = q;
      }
    }
    ab.initOpen = initStart >= 0;
    ab.pending = b.slice(initStart >= 0 ? initStart : p);
    if (ab.pending.length > 8e6) {
      ab.pending = new Uint8Array(0);
      ab.initOpen = false;
    }
  }

  const adShowing = () => !!document.querySelector('#movie_player.ad-showing, #movie_player.ad-interrupting');
  const origAdd = MediaSource.prototype.addSourceBuffer;
  MediaSource.prototype.addSourceBuffer = function (mime) {
    const sb = origAdd.apply(this, arguments);
    if (/^audio\/webm/i.test(String(mime))) {
      audioBufs.push({ sb, vid: '', inits: [], clusters: [], pending: new Uint8Array(0), initOpen: false, scale: 1e6 });
      if (audioBufs.length > 3) audioBufs.shift();
    }
    return sb;
  };
  const origAppend = SourceBuffer.prototype.appendBuffer;
  SourceBuffer.prototype.appendBuffer = function (data) {
    const ab = audioBufs.find((a) => a.sb === this);
    // 放广告时追加的是广告的声音，不截（否则可能顶掉正片开头的音频）
    if (ab && !adShowing()) {
      try {
        const vid = player()?.getVideoData?.()?.video_id;
        // 同一个缓冲区换成了另一个视频：之前截的都不要了
        if (vid && ab.vid && vid !== ab.vid) Object.assign(ab, { inits: [], clusters: [], pending: new Uint8Array(0), initOpen: false });
        if (vid) ab.vid = vid;
        if (!unwanted.has(ab.vid)) {
          feed(ab, toU8(data));
          prune(ab);
        }
      } catch {}
    }
    return origAppend.apply(this, arguments);
  };
  const origAbort = SourceBuffer.prototype.abort;
  SourceBuffer.prototype.abort = function () {
    const ab = audioBufs.find((a) => a.sb === this);
    // 拖动进度条时播放器会 abort。已经收全、只是还没等到第一块音频的初始化数据要留着，后面的音频块都靠它解码
    if (ab && !ab.initOpen) ab.pending = new Uint8Array(0);
    return origAbort.apply(this, arguments);
  };

  // 不需要听写的视频（有作者上传的字幕、关了 Whisper）：字幕脚本告诉这里，就不再截它的声音
  const unwanted = new Set();
  // 只留播放位置往前 60 秒以后的音频：Whisper 从播放位置附近往后听写，更早的用不上；再加上总数上限
  function prune(ab) {
    const now = (player()?.querySelector('video')?.currentTime || 0) * 1000;
    ab.clusters = ab.clusters.filter((c) => c.t >= now - 60000);
    if (ab.clusters.length > 120) ab.clusters.splice(0, ab.clusters.length - 120);
  }
  const audioOf = (videoId) => [...audioBufs].reverse().find((a) => a.vid === videoId && a.clusters.length);
  function sortedClusters(ab) {
    const cs = [...ab.clusters].sort((x, y) => x.t - y.t);
    const durs = cs.slice(1).map((c, i) => c.t - cs[i].t).filter((d) => d > 0 && d < 20000).sort((x, y) => x - y);
    const typical = durs.length ? durs[durs.length >> 1] : 10000;
    // 下一块紧接着（差不多一块的时长内）才算连续；最后一块的长度先按常见长度估计
    return cs.map((c, i) => ({ ...c, end: cs[i + 1] && cs[i + 1].t - c.t <= typical * 1.5 + 500 ? cs[i + 1].t : c.t + typical }));
  }
  // 有声音的时间段（毫秒），连续的合并
  function audioRanges(videoId) {
    const ab = audioOf(videoId);
    if (!ab) return [];
    const out = [];
    for (const c of sortedClusters(ab)) {
      const last = out[out.length - 1];
      if (last && c.t <= last[1] + 500) last[1] = Math.max(last[1], c.end);
      else out.push([c.t, c.end]);
    }
    return out;
  }
  // 取出覆盖 [from, to) 的连续几块，前面接上初始化数据，能直接解码
  function audioBytes(videoId, from, to) {
    const ab = audioOf(videoId);
    if (!ab) return null;
    const cs = sortedClusters(ab);
    let i = cs.findIndex((c) => c.t <= from && from < c.end);
    if (i < 0) return null;
    const run = [cs[i]];
    while (run[run.length - 1].end < to && cs[i + 1] && cs[i + 1].t <= run[run.length - 1].end + 500 && cs[i + 1].init === cs[i].init) run.push(cs[++i]);
    const init = ab.inits[run[0].init];
    const total = init.length + run.reduce((n, c) => n + c.bytes.length, 0);
    const out = new Uint8Array(total);
    out.set(init, 0);
    let o = init.length;
    for (const c of run) {
      out.set(c.bytes, o);
      o += c.bytes.length;
    }
    return { startMs: run[0].t, buffer: out.buffer };
  }

  window.addEventListener('message', (e) => {
    if (e.source !== window) return;
    const d = e.data;
    if (d?.type === 'gloss-yt-audio-off') {
      // 这个视频不用听写：清掉已经截的，之后也不截
      unwanted.add(d.videoId);
      if (unwanted.size > 50) unwanted.delete(unwanted.values().next().value);
      for (const ab of audioBufs) if (ab.vid === d.videoId) ab.clusters = [];
    } else if (d?.type === 'gloss-yt-audio-info') {
      const ranges = audioRanges(d.videoId);
      window.postMessage({ type: 'gloss-yt-audio', id: d.id, ok: ranges.length > 0, ranges }, location.origin);
    } else if (d?.type === 'gloss-yt-audio-get') {
      const r = audioBytes(d.videoId, d.from, d.to);
      if (r) window.postMessage({ type: 'gloss-yt-audio', id: d.id, ok: true, startMs: r.startMs, buffer: r.buffer }, location.origin, [r.buffer]);
      else window.postMessage({ type: 'gloss-yt-audio', id: d.id, ok: false }, location.origin);
    }
  });

  window.addEventListener('message', async (e) => {
    if (e.source !== window || e.data?.type !== 'gloss-yt-get') return;
    let r;
    try {
      r = await getCaptions(e.data.videoId);
    } catch (err) {
      r = { error: String(err?.message || err) };
    }
    window.postMessage({ type: 'gloss-yt-captions', id: e.data.id, videoId: e.data.videoId, ...r }, location.origin);
  });
})();
