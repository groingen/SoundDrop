import { showPreview } from './preview.js';
import { normalizeLink } from '../extension/api/core.js';
const element = (id) => document.getElementById(id);
const send = (message) => chrome.runtime.sendMessage(message);
const isRunning = (job) => job && !['done', 'error', 'cancelled'].includes(job.phase);

function error(message) {
  element('error').textContent = message;
  element('error').hidden = !message;
}

function renderPlaylist(job) {
  element('collection').hidden = !job.isPlaylist;
  element('collection').textContent = job.isPlaylist
    ? `${job.playlistTitle || 'Плейлист'} · ${job.current || 0} / ${job.total || 0} · сохранено ${job.saved || 0}`
    : '';
  const failed = job.failed || [];
  element('failures').hidden = !failed.length;
  element('failures-label').textContent = `Пропущено треков: ${failed.length}`;
  element('failures-list').replaceChildren(
    ...failed.map((item) => {
      const itemRow = document.createElement('li');
      itemRow.textContent = `${item.index}. ${item.title}: ${item.message}`;
      return itemRow;
    }),
  );
}

function render(job) {
  showPreview(job?.artwork);
  element('download').disabled = !!isRunning(job);
  if (!job) {
    element('job').hidden = true;
    return;
  }
  element('job').hidden = false;
  element('job').dataset.phase = job.phase;
  element('title').textContent = job.title || 'Трек SoundCloud';
  element('artist').textContent = job.artist || '';
  element('message').textContent =
    job.localFolder && !isRunning(job) && job.saved
      ? `${job.message} Папка: ${job.folder}.`
      : job.message || '';
  const percent = Math.max(0, Math.min(100, job.percent || 0));
  element('percent').textContent = isRunning(job) ? percent + '%' : job.actualFormat || '';
  element('fill').style.width = percent + '%';
  element('bar').setAttribute('aria-valuenow', String(percent));
  element('job-label').textContent =
    {
      done: 'СОХРАНЕНО',
      error: 'НЕ ПОЛУЧИЛОСЬ',
      cancelled: 'ОТМЕНЕНО',
      encoding: 'ПРЕОБРАЗОВАНИЕ',
      saving: 'СОХРАНЕНИЕ',
    }[job.phase] || 'ЗАГРУЗКА';
  element('cancel').hidden = !isRunning(job);
  element('show').hidden =
    isRunning(job) || !Number.isInteger(job.lastDownloadId ?? job.downloadId);
  element('show').textContent = job.isPlaylist ? 'Открыть папку ↗' : 'Показать файл ↗';
  renderPlaylist(job);
}
element('form').addEventListener('submit', async (event) => {
  event.preventDefault();
  error('');
  try {
    const url = normalizeLink(element('url').value);
    const format = document.querySelector('input[name=format]:checked').value;
    showPreview(job?.artwork);
    element('download').disabled = true;
    await chrome.storage.local.set({
      preferences: { url, format, saveAs: element('saveAs').checked },
    });
    const result = await send({ type: 'START', url, format, saveAs: element('saveAs').checked });
    if (!result?.ok) throw new Error(result?.error || 'Не удалось запустить загрузку.');
  } catch (e) {
    error(e.message);
    const { job } = await chrome.storage.local.get('job');
    render(job);
  }
});
element('current').addEventListener('click', async () => {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    element('url').value = normalizeLink(tab?.url);
    error('');
  } catch {
    error('Открой вкладку с треком или плейлистом SoundCloud или вставь ссылку вручную.');
  }
});
element('choose-folder').addEventListener('click', () =>
  chrome.tabs.create({ url: chrome.runtime.getURL('frontend/folder.html') }),
);
element('cancel').addEventListener('click', () =>
  send({ type: 'CANCEL' }).catch((e) => error(e.message)),
);
element('show').addEventListener('click', () =>
  send({ type: 'SHOW' }).catch((e) => error(e.message)),
);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.job) render(changes.job.newValue);
});
await send({ type: 'SYNC' }).catch(() => {});
const { preferences, job } = await chrome.storage.local.get(['preferences', 'job']);
if (preferences) {
  element('url').value = preferences.url || '';
  const radio = document.querySelector(
    `input[name=format][value="${preferences.format === 'm4a' ? 'm4a' : 'mp3'}"]`,
  );
  radio.checked = true;
  element('saveAs').checked = !!preferences.saveAs;
}

render(job);
