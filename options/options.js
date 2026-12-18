import { getSettings, saveSettings, DEFAULT_SETTINGS, rankVoices } from '../lib/settings.js';

const $ = (id) => document.getElementById(id);
const send = (type, data = {}) => chrome.runtime.sendMessage({ type, ...data });
const fields = Object.keys(DEFAULT_SETTINGS);

function read() {
  const out = {};
  for (const k of fields) {
    const el = $(k);
    if (!el) continue;
    if (el.type === 'checkbox') out[k] = el.checked;
    else if (el.type === 'number' || el.type === 'range') out[k] = Number(el.value);
    else out[k] = el.value.trim();
  }
  return out;
}

async function loadVoices(selected) {
  const res = await send('getVoices');
  const voices = rankVoices(res?.data || []);
  for (const v of voices) {
    const o = document.createElement('option');
    o.value = v.voiceName;
    o.textContent = `${v.voiceName}${v.remote ? '（在线，文字会发给 Google）' : ''}`;
    $('voiceName').append(o);
  }
  $('voiceName').value = selected;
}

// Kokoro 美音音色：af_ 开头是女声，am_ 开头是男声
const VOICE_NOTES = { af_heart: '推荐', af_bella: '', af_nicole: '轻声', am_michael: '', am_fenrir: '', am_puck: '' };
function voiceLabel(v) {
  const name = v.slice(3).replace(/^./, (c) => c.toUpperCase());
  const note = VOICE_NOTES[v] ? `，${VOICE_NOTES[v]}` : '';
  return `${name}（${v.startsWith('af_') ? '女声' : '男声'}${note}）`;
}

async function loadKokoroVoices(selected) {
  const status = $('kokoroStatus');
  status.className = 'hint';
  status.textContent = '检查中…';
  const res = await send('kokoroHealth');
  const ok = res?.data?.ok;
  const voices = ok ? res.data.voices : [selected];
  $('kokoroVoice').replaceChildren(
    ...voices.map((v) => {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = voiceLabel(v);
      return o;
    })
  );
  $('kokoroVoice').value = selected;
  status.className = `status ${ok ? 'ok' : 'err'}`;
  status.textContent = ok ? 'Kokoro 运行中' : 'Kokoro 没有运行，暂用系统语音';
}

// 高亮颜色：几个预设色块 + 自定义取色器
const HL_COLORS = [['#fbbf24', '琥珀'], ['#fde047', '柠檬'], ['#4ade80', '薄荷'], ['#38bdf8', '天蓝'], ['#f472b6', '樱粉'], ['#a78bfa', '薰衣草']];
function buildSwatches() {
  const picker = $('highlightColor');
  for (const [c, name] of HL_COLORS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'swatch';
    b.title = name;
    b.setAttribute('aria-label', name);
    b.dataset.color = c;
    b.style.setProperty('--c', c);
    b.onclick = () => {
      picker.value = c;
      picker.dispatchEvent(new Event('change'));
    };
    picker.parentElement.before(b);
  }
}
function showColor() {
  const v = $('highlightColor').value.toLowerCase();
  document.documentElement.style.setProperty('--ell-hl', v);
  let preset = false;
  for (const b of document.querySelectorAll('.swatch')) {
    b.classList.toggle('on', b.dataset.color === v);
    preset ||= b.dataset.color === v;
  }
  $('highlightColor').parentElement.classList.toggle('on', !preset);
}
buildSwatches();
$('highlightColor').addEventListener('input', showColor);
$('highlightColor').addEventListener('change', showColor);
document.documentElement.classList.add('ell-gloss-on');

function showEngine() {
  for (const el of document.querySelectorAll('[data-engine]')) el.hidden = el.dataset.engine !== $('ttsEngine').value;
}
$('ttsEngine').addEventListener('change', showEngine);

// 表单上次和存储同步时的值：保存时只提交和它不一样的项。
// 不然设置页开着时，在播放器菜单或工具栏小窗里改过的开关，会被这里整张表单的旧值盖回去
let shown = {};
function fill(s, keys = fields) {
  for (const k of keys) {
    const el = $(k);
    if (!el) continue;
    shown[k] = s[k];
    if (el === document.activeElement) continue; // 正在输入的框不打断
    if (el.type === 'checkbox') el.checked = s[k];
    else el.value = s[k];
  }
}
let saving = Promise.resolve(); // 最近一次写入；试听前要等它写完，不然会用旧音色读
async function savePatch() {
  const now = read();
  const patch = {};
  for (const k of Object.keys(now)) if (now[k] !== shown[k]) patch[k] = now[k];
  if (!Object.keys(patch).length) return saving.then(() => false);
  Object.assign(shown, patch);
  saving = saveSettings(patch);
  await saving;
  return true;
}
// 别的地方（播放器菜单、工具栏小窗、另一个设置页）改了设置：把变了的项同步到表单上
chrome.storage.onChanged.addListener((changes) => {
  if (!changes.settings?.newValue) return;
  const s = { ...DEFAULT_SETTINGS, ...changes.settings.newValue };
  const changed = fields.filter((k) => s[k] !== shown[k]);
  if (!changed.length) return;
  fill(s, changed);
  syncPreset();
  syncYtPreset();
  showYtAi();
  showColor();
  showEngine();
});

async function init() {
  const s = await getSettings();
  fill(s);
  $('rateLabel').textContent = `${s.speechRate} 倍`;
  syncPreset();
  syncYtPreset();
  showYtAi();
  showWhisper();
  showFileAccess();
  showColor();
  showEngine();
  await Promise.all([loadVoices(s.voiceName), loadKokoroVoices(s.kokoroVoice)]);
}

$('speechRate').oninput = () => ($('rateLabel').textContent = `${$('speechRate').value} 倍`);

// 接口地址和模型正好对上某个服务商时，下拉框显示它，否则显示“自定义”
function presetSync(preset, base, model) {
  const sync = () => {
    const v = `${$(base).value.trim()}|${$(model).value.trim()}`;
    $(preset).value = [...$(preset).options].some((o) => o.value === v) ? v : '';
  };
  $(base).addEventListener('input', sync);
  $(model).addEventListener('input', sync);
  $(preset).onchange = () => {
    if (!$(preset).value) return;
    const [b, m] = $(preset).value.split('|');
    $(base).value = b;
    $(model).value = m;
    save();
  };
  return sync;
}
const syncPreset = presetSync('preset', 'apiBase', 'model');
const syncYtPreset = presetSync('ytPreset', 'ytApiBase', 'ytModel');
const showYtAi = () => ($('ytCustom').hidden = $('ytAi').value !== 'custom');
// 本地 PDF 要用户在扩展详情页手动打开“允许访问文件网址”，插件自己开不了，这里提示一下有没有开
async function showFileAccess() {
  const el = $('fileAccessStatus');
  const ok = await chrome.extension.isAllowedFileSchemeAccess();
  el.className = ok ? 'status ok' : 'status err';
  el.textContent = ok ? ' 本地文件：已允许' : ' 本地文件：还没允许';
}

async function showWhisper() {
  const el = $('whisperStatus');
  const res = await send('whisperHealth');
  el.className = res?.data ? 'status ok' : 'status err';
  el.textContent = res?.data ? ' 运行中' : ' 没在运行：在 Gloss 项目文件夹里运行 sh install.sh';
}
$('ytAi').addEventListener('change', showYtAi);

// 改动自动保存：开关、下拉框改了立刻存，输入框停止输入 0.5 秒后存
let toastTimer;
async function save() {
  if (!(await savePatch())) return;
  $('toast').classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('show'), 1200);
}
let typingTimer;
for (const k of fields) {
  const el = $(k);
  if (!el) continue;
  el.addEventListener('change', save);
  if (el.tagName === 'TEXTAREA' || ['text', 'password', 'number'].includes(el.type)) {
    el.addEventListener('input', () => {
      clearTimeout(typingTimer);
      typingTimer = setTimeout(save, 500);
    });
  }
}

function testButton(btn, out, yt) {
  $(btn).onclick = async () => {
    await savePatch();
    const r = $(out);
    r.className = 'hint';
    r.textContent = '测试中…';
    $(btn).disabled = true;
    const res = await send('testApi', { yt });
    $(btn).disabled = false;
    if (res?.ok) {
      r.className = 'status ok';
      r.textContent = `连接正常 · ${res.data.ms} 毫秒`;
    } else {
      r.className = 'status err';
      r.textContent = res?.error || '连接失败';
    }
  };
}
testButton('testApi', 'testResult', false);
testButton('ytTestApi', 'ytTestResult', true);

async function preview() {
  await savePatch(); // 先存好新设置再读，后台按存好的音色发音
  send('speak', { text: 'Hello! This is how I sound.' });
}
$('testVoice').onclick = preview;
// 换音色时直接用新音色读一句，不用再点“试听”
$('kokoroVoice').addEventListener('change', preview);
$('voiceName').addEventListener('change', preview);

$('openReview').onclick = () => send('openPage', { page: 'review' });

init();
