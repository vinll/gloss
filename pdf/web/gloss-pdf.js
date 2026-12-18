// Gloss 的 PDF 阅读页：Chrome 自带的 PDF 阅读器不让插件碰里面的文字，所以用 PDF.js（Mozilla，Apache-2.0）打开 PDF，
// 文字层是普通网页文字，content.js 的划词查词、划句翻译就都能用。
// 地址：pdf/web/viewer.html?src=原 PDF 地址（网址或本地 file:// 文件）。用 src 而不是 PDF.js 自己的 file 参数：
// PDF.js 只肯打开和阅读页同源的 file，这里由我们自己去取。
// 本地文件要在 chrome://extensions 里给 Gloss 打开“允许访问文件网址”，否则读不到。

window.__glossPdf = true; // content.js 看到它就不做生词高亮：PDF 的文字层是透明的、按字宽拉伸过，插进高亮会错位

const src = new URLSearchParams(location.search).get('src') || '';

document.addEventListener(
  'webviewerloaded',
  () => {
    const O = window.PDFViewerApplicationOptions;
    O.set('defaultUrl', ''); // 不打开 PDF.js 自带的示例文件
    O.set('disablePreferences', true);
    O.set('enableScripting', false); // 不执行 PDF 里的脚本（也就用不着 pdf.sandbox.mjs）
    O.set('isEvalSupported', false);
  },
  { once: true }
);

const fileName = (u) => {
  try {
    return decodeURIComponent(new URL(u).pathname.split('/').pop() || '') || 'document.pdf';
  } catch {
    return 'document.pdf';
  }
};

// 本地文件：插件页面只能用 XMLHttpRequest 读 file://（fetch 不支持），而且要先打开“允许访问文件网址”
function readLocal(url) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('GET', url);
    x.responseType = 'arraybuffer';
    x.onload = () => (x.response?.byteLength ? resolve(new Uint8Array(x.response)) : reject(new Error('empty')));
    x.onerror = () => reject(new Error('blocked'));
    x.send();
  });
}

function notice(html) {
  const el = document.createElement('div');
  el.className = 'gloss-pdf-notice';
  el.innerHTML = html; // 只放下面写死的文字
  document.body.append(el);
}

async function openPdf() {
  const app = window.PDFViewerApplication;
  await app.initializedPromise;
  addChromeButton();
  if (!src) return;
  document.title = fileName(src);
  if (src.startsWith('file:')) {
    let data;
    try {
      data = await readLocal(src);
    } catch {
      notice(
        '<b>读不到这个本地 PDF</b><br>请打开 <code>chrome://extensions</code>，在 Gloss 的“详情”里打开 <b>允许访问文件网址</b>，然后刷新这一页。' +
          '<br>也可以点右上角的“Chrome 阅读器”用 Chrome 自带的阅读器打开（那里不能划词查词）。'
      );
      return;
    }
    await app.open({ data, filename: fileName(src), url: src, originalUrl: src });
  } else {
    await app.open({ url: src, originalUrl: src, withCredentials: true });
  }
  document.title = app._title || fileName(src);
}

// 工具栏加一个按钮：回到 Chrome 自带的阅读器（这一次不再自动换成 Gloss）
function addChromeButton() {
  const bar = document.getElementById('toolbarViewerRight');
  if (!bar || !src || document.getElementById('glossChromeViewer')) return;
  const b = document.createElement('button');
  b.id = 'glossChromeViewer';
  b.className = 'toolbarButton gloss-chrome-btn';
  b.type = 'button';
  b.title = '用 Chrome 自带的 PDF 阅读器打开（不能划词查词）';
  b.textContent = 'Chrome 阅读器';
  b.onclick = async () => {
    await chrome.runtime.sendMessage({ type: 'pdfBypass', url: src });
    // 插件页面直接跳到 file:// 会被 Chrome 拦下，用 tabs 接口换地址
    const tab = await chrome.tabs?.getCurrent?.().catch(() => null);
    if (tab?.id != null) chrome.tabs.update(tab.id, { url: src });
    else location.replace(src);
  };
  bar.prepend(b);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', openPdf, { once: true });
else openPdf();
