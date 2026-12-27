import { setupQuality } from './quality.js';
import { showPreview } from './preview.js';
import { safeName } from './core.js';
import { folderSetting } from './folder-storage.js';
import { inspectRutube, rutubeURL } from './rutube-core.js';
import { saveRutubeVideo } from './rutube-media.js';

const showOptions = setupQuality();
const element = (id) => document.getElementById(id);
const url = element('rt-url');
const quality = element('quality');
const bar = element('rt-bar');
const status = element('rt-status');
let current,
  active,
  startIn = 'downloads';

function setError(message = '') {
  element('rt-error').textContent = message;
  element('rt-error').hidden = !message;
}

function setBusy(value, canCancel = value) {
  for (const id of ['inspect', 'rt-url', 'quality', 'rt-download']) element(id).disabled = value;
  element('rt-cancel').hidden = !canCancel;
}

function sizeText(bytes) {
  return (
    new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 }).format(bytes / 1_000_000) + ' МБ'
  );
}

function updateSize() {
  const variant = current.variants[Number(quality.value)];
  element('size').textContent = variant.estimate
    ? `Около ${sizeText(variant.estimate)} · MP4`
    : 'MP4 · размер станет известен при загрузке';
}

async function inspectVideo(event) {
  event.preventDefault();
  if (active) return;
  const controller = (active = new AbortController());
  setError();
  current = null;
  element('formats').hidden = true;
  element('progress').hidden = false;
  bar.hidden = true;
  setBusy(true);
  status.textContent = 'Получаю качества Rutube…';
  try {
    const link = rutubeURL(url.value);
    current = await inspectRutube(link, controller.signal);
    controller.signal.throwIfAborted();
    showPreview(current.thumbnail);
    element('rt-title').textContent = current.title;
    showOptions(current.variants.map((variant, key) => ({ key, label: variant.label })));
    updateSize();
    element('formats').hidden = false;
    status.textContent = 'Выбери качество и место для сохранения.';
    chrome.storage.local.set({ rutubeLastURL: link }).catch(() => {});
  } catch (error) {
    status.textContent = controller.signal.aborted ? 'Проверка отменена.' : '';
    if (!controller.signal.aborted) setError(error.message);
  } finally {
    active = null;
    setBusy(false);
  }
}

element('rt-form').onsubmit = inspectVideo;
element('rt-download').onclick = saveVideo;
quality.onchange = updateSize;

async function saveVideo() {
  if (active || !current) return;
  const variant = current.variants[Number(quality.value)];
  const name =
    safeName(current.title, 'Видео Rutube') +
    (variant.height ? ` — ${variant.label}` : '') +
    '.mp4';
  const controller = (active = new AbortController());
  setError();
  setBusy(true, false);
  bar.hidden = true;
  let writer;
  try {
    const handle = await showSaveFilePicker({
      suggestedName: name,
      startIn,
      id: 'sounddrop-rutube',
      types: [{ description: 'Видео MP4', accept: { 'video/mp4': ['.mp4'] } }],
      excludeAcceptAllOption: true,
    });
    writer = await handle.createWritable();
    setBusy(true);
    status.textContent = 'Подключаюсь к видеопотоку…';
    bar.hidden = false;
    bar.removeAttribute('value');
    const bytes = await saveRutubeVideo(
      variant,
      current.title,
      writer,
      controller.signal,
      (fraction, written) => {
        const percent = Math.max(0, Math.min(99, Math.floor(fraction * 100)));
        if (Number.isFinite(percent)) bar.value = percent;
        status.textContent = `Сохраняю видео · ${sizeText(written)}`;
      },
    );
    controller.signal.throwIfAborted();
    setBusy(true, false);
    await writer.close();
    writer = null;
    bar.value = 100;
    status.textContent = `Сохранено «${handle.name}» · ${sizeText(bytes)}`;
  } catch (error) {
    if (writer) await writer.abort().catch(() => {});
    bar.hidden = true;
    status.textContent =
      controller.signal.aborted || error.name === 'AbortError' ? 'Сохранение отменено.' : '';
    if (!controller.signal.aborted && error.name !== 'AbortError') setError(error.message);
  } finally {
    active = null;
    setBusy(false);
  }
}
element('rt-cancel').onclick = () => active?.abort();
window.addEventListener('beforeunload', (event) => {
  if (active) {
    event.preventDefault();
    event.returnValue = '';
  }
});
folderSetting()
  .then((folder) => {
    if (folder) startIn = folder;
  })
  .catch(() => {});
const saved = await chrome.storage.local.get('rutubeLastURL');
const initial = new URLSearchParams(location.search).get('url');
url.value = initial || saved.rutubeLastURL || '';
if (initial) element('rt-form').requestSubmit();
