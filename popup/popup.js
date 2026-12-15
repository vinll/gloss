import { getSettings, saveSettings, aiReady } from '../lib/settings.js';
import { isDue } from '../lib/srs.js';

const $ = (id) => document.getElementById(id);
const open = (path) => {
  chrome.tabs.create({ url: chrome.runtime.getURL(path) });
  window.close();
};

(async () => {
  const s = await getSettings();
  const { vocab = {} } = await chrome.storage.local.get('vocab');
  const all = Object.values(vocab);
  $('due').textContent = all.filter((v) => isDue(v)).length;
  $('total').textContent = all.length;
  $('highlight').checked = s.highlightEnabled;
  $('trigger').checked = s.triggerMode !== 'off';
  $('tip').hidden = aiReady(s);
})();

$('review').onclick = () => open('review/review.html');
$('list').onclick = () => open('review/review.html#list');
$('options').onclick = () => {
  chrome.runtime.openOptionsPage();
  window.close();
};
$('highlight').onchange = (e) => saveSettings({ highlightEnabled: e.target.checked });
$('trigger').onchange = (e) => saveSettings({ triggerMode: e.target.checked ? 'auto' : 'off' });
