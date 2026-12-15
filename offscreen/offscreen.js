// 播放本机 Kokoro 语音。长文本按句切开：第一句一合成好就开始播，后面的边播边合成。
let current = null; // { ctrl, audio }

function stop() {
  if (!current) return;
  current.ctrl.abort();
  current.audio?.pause();
  current = null;
}

function chunks(text) {
  const parts = text.match(/[^.!?;:]+[.!?;:]+["'”’)\]]*\s*|[^.!?;:]+$/g) || [text];
  const out = [];
  for (const p of parts) {
    const last = out[out.length - 1];
    // 太短的片段并到前一句，避免读起来一顿一顿
    if (last && (last.length < 40 || p.trim().length < 12) && last.length + p.length < 220) out[out.length - 1] = last + p;
    else out.push(p);
  }
  return out.map((s) => s.trim()).filter(Boolean);
}

async function fetchAudio(url, body, signal) {
  const res = await fetch(`${url.replace(/\/+$/, '')}/v1/audio/speech`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) throw new Error(`Kokoro 返回 ${res.status}`);
  return URL.createObjectURL(await res.blob());
}

function playUrl(src, job) {
  return new Promise((resolve, reject) => {
    const audio = new Audio(src);
    job.audio = audio;
    audio.onended = () => resolve();
    audio.onerror = () => reject(new Error('音频播放失败'));
    job.ctrl.signal.addEventListener('abort', () => resolve(), { once: true });
    audio.play().catch(reject);
  });
}

async function play({ text, url, voice, speed }) {
  stop();
  const job = { ctrl: new AbortController(), audio: null };
  current = job;
  const parts = chunks(text);
  const get = (i) => fetchAudio(url, { input: parts[i], voice, speed }, job.ctrl.signal);
  let next = get(0);
  // 提前合成好的下一段：中途停止时回收它的音频，被中止的请求也不要留成未处理的报错
  const dropNext = () => next?.then((u) => URL.revokeObjectURL(u), () => {});
  for (let i = 0; i < parts.length; i++) {
    const src = await next; // 第一段失败会抛出，让后台改用系统语音
    next = i + 1 < parts.length ? get(i + 1) : null;
    if (job.ctrl.signal.aborted) {
      URL.revokeObjectURL(src);
      return dropNext();
    }
    try {
      await playUrl(src, job);
    } finally {
      URL.revokeObjectURL(src);
    }
    if (job.ctrl.signal.aborted) return dropNext();
  }
  if (current === job) current = null;
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target !== 'offscreen') return false;
  if (msg.type === 'stop') {
    stop();
    sendResponse({ ok: true });
    return false;
  }
  if (msg.type === 'play') {
    // 第一段开始播放（或失败）就回复，不等整段读完
    let replied = false;
    const reply = (r) => !replied && ((replied = true), sendResponse(r));
    const job = play(msg);
    const started = setInterval(() => current?.audio && !current.audio.paused && reply({ ok: true }), 30);
    job
      .then(() => reply({ ok: true }), (e) => reply({ ok: false, error: e.name === 'AbortError' ? 'aborted' : e.message }))
      .finally(() => clearInterval(started));
    return true;
  }
  return false;
});
