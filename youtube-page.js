import { setupQuality } from './quality.js';
import { showPreview } from './preview.js';
import { MEMORY_THRESHOLD, youtubeURL, youtubeId } from './youtube-core.js';
import { safeName } from './core.js';
const showOptions = setupQuality();
const element = (id) => document.getElementById(id);
let fileWriter, playerDownload;

let worker = null,
  choices = [],
  blobURL = null,
  downloadId = null,
  busy = false,
  hasFormats = false,
  requestVersion = 0;

function setBusy(value) {
  busy = value;
  element('inspect').disabled = value;
  element('yt-url').disabled = value;
  element('quality').disabled = value;
  element('yt-download').disabled = value || !hasFormats;
  element('yt-cancel').hidden = !value;
}

function showError(message) {
  element('yt-error').textContent = message;
  element('yt-error').hidden = !message;
}

function stopWorker() {
  playerDownload?.abort();
  playerDownload = null;
  fileWriter?.abort().catch(() => {});
  fileWriter = null;
  worker?.terminate();
  worker = null;
  const url = element('yt-url').value;
  try {
    const videoId = new URL(url).searchParams.get('v');
    if (videoId)
      chrome.runtime.sendMessage({ type: 'YOUTUBE_MEDIA_CLOSE', videoId }).catch(() => {});
  } catch {}
}

function updateSize() {
  const c = choices.find((x) => x.key === element('quality').value);
  element('size').textContent = c?.fromPlayer
    ? 'MP4 · Откроется временная вкладка YouTube'
    : c?.bytes
      ? `${(c.bytes / 1_000_000).toFixed(1)} МБ · ${c.ext.toUpperCase()}`
      : 'Размер станет известен при загрузке';
}

async function finishDownload(id, state, reason) {
  if (downloadId !== id) return;
  setBusy(false);
  element('yt-show').hidden = state !== 'complete';
  element('yt-status').textContent =
    state === 'complete' ? 'Готово. Видео со звуком сохранено.' : 'Сохранение прервано.';
  if (reason) showError(reason);
  if (blobURL) {
    URL.revokeObjectURL(blobURL);
    blobURL = null;
  }
  stopWorker();
  hasFormats = false;
  element('yt-download').disabled = true;
}
chrome.downloads.onChanged.addListener((d) => {
  if (['complete', 'interrupted'].includes(d.state?.current))
    finishDownload(d.id, d.state.current, d.error?.current);
});

async function relayRequest(message, sender) {
  const { id, videoId, body, headers } = message;
  try {
    const response = await chrome.runtime.sendMessage(
      message.mediaURL
        ? { type: 'YOUTUBE_MEDIA_PROXY', videoId, url: message.mediaURL, range: message.range }
        : { type: 'YOUTUBE_PLAYER_PROXY', videoId, body, headers },
    );
    if (worker !== sender || !busy) return;
    sender.postMessage({
      type: 'proxy-result',
      id,
      ...(response?.ok
        ? { status: response.status, body: response.body, data: response.data }
        : { error: response?.error || 'YouTube не ответил.' }),
    });
  } catch (e) {
    if (worker !== sender) return;
    sender.postMessage({ type: 'proxy-result', id, error: e.message });
  }
  return;
}

function renderChoices(message) {
  showPreview('https://i.ytimg.com/vi/' + message.videoId + '/hqdefault.jpg');

  choices = message.choices.map((row) =>
    row.fromPlayer ? { ...row, videoId: message.videoId } : row,
  );
  element('yt-title').textContent = message.title;
  hasFormats = showOptions(choices);
  element('formats').hidden = false;
  updateSize();
  setBusy(false);
  element('yt-status').textContent = hasFormats
    ? 'Выбери качество для скачивания.'
    : 'Все доступные варианты превышают лимит 3 ГБ.';
}

async function saveVideo(message) {
  const ticket = requestVersion;
  try {
    blobURL = URL.createObjectURL(message.blob);
    element('yt-status').textContent = 'Сохраняю видео…';
    element('yt-bar').value = 100;
    const newId = await chrome.downloads.download({
      url: blobURL,
      filename: `SoundDrop/YouTube/${safeName(message.title, 'YouTube')} — ${message.height}p.${message.ext}`,
      saveAs: false,
      conflictAction: 'uniquify',
    });
    if (ticket !== requestVersion) {
      await chrome.downloads.cancel(newId).catch(() => {});
      return;
    }
    downloadId = newId;
    const [item] = await chrome.downloads.search({ id: downloadId });
    if (item && item.state !== 'in_progress')
      await finishDownload(downloadId, item.state, item.error);
  } catch (e) {
    if (ticket !== requestVersion) return;
    if (blobURL) URL.revokeObjectURL(blobURL);
    blobURL = null;
    setBusy(false);
    showError(e.message);
    stopWorker();
    hasFormats = false;
    element('yt-download').disabled = true;
  }
}

function createWorker() {
  stopWorker();
  worker = new Worker('youtube-worker.js', { type: 'module' });
  worker.onerror = () => {
    setBusy(false);
    showError(
      'Обработка прервалась. Возможно, браузеру не хватило памяти. Попробуй качество ниже.',
    );
    stopWorker();
    hasFormats = false;
    element('yt-download').disabled = true;
  };
  worker.onmessage = async ({ data: message }) => {
    if (message.type === 'write' || message.type === 'saved') {
      const sender = worker;
      try {
        if (message.type === 'write') {
          await fileWriter.write(message.chunk);
          sender.postMessage({ type: 'proxy-result', id: message.id });
          return;
        }
        element('yt-cancel').hidden = true;
        await fileWriter.close();
        if (worker !== sender) return;
        fileWriter = null;
        element('yt-status').textContent = 'Видео сохранено.';
        element('yt-bar').value = 100;
        setBusy(false);
      } catch (error) {
        if (worker !== sender) return;
        stopWorker();
        hasFormats = false;
        setBusy(false);
        showError(error.message);
      }
      return;
    }
    if (message.type === 'proxy') return relayRequest(message, worker);
    if (message.type === 'status') {
      element('yt-status').textContent = message.message;
      element('yt-bar').value = message.percent;
    }
    if (message.type === 'qualities') return renderChoices(message);
    if (message.type === 'verify') {
      hasFormats = false;
      stopWorker();
      setBusy(false);
      element('progress').hidden = true;
      verify.hidden = false;
      showError(message.message);
      return;
    }
    if (message.type === 'error') {
      hasFormats = false;
      setBusy(false);
      showError(message.message);
      element('yt-status').textContent = 'Проверь ссылку заново для повторной попытки.';
      stopWorker();
    }
    if (message.type === 'file') return saveVideo(message);
  };
}
element('yt-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (busy) return;
  showError('');
  try {
    const url = youtubeURL(element('yt-url').value);
    await chrome.storage.local.set({ youtubeLastURL: url });
    hasFormats = false;
    element('formats').hidden = true;
    element('yt-show').hidden = true;
    downloadId = null;
    createWorker();
    setBusy(true);
    element('progress').hidden = false;
    element('yt-status').textContent = 'Подключаюсь к YouTube…';
    element('yt-bar').value = 0;
    verify.hidden = true;
    const sender = worker;
    if (verificationTab != null) {
      const response = await readWatchTab(verificationTab, youtubeId(url)).catch(() => null);
      if (sender !== worker) return;
      sender.postMessage({ type: 'watch', url, response });
    } else {
      const id = youtubeId(url);
      const tabs = await chrome.tabs
        ?.query?.({ url: 'https://www.youtube.com/watch?*', currentWindow: true })
        .catch(() => []);
      const tab = tabs?.find((t) => t.url && new URL(t.url).searchParams.get('v') === id);
      const response = tab ? await readWatchTab(tab.id, id).catch(() => null) : null;
      if (sender === worker) sender.postMessage({ type: 'analyze', url, response });
    }
  } catch (e) {
    setBusy(false);
    showError(e.message);
  }
});
element('quality').addEventListener('change', updateSize);
element('yt-download').addEventListener('click', async () => {
  if (!worker || busy || !hasFormats) return;
  showError('');
  setBusy(true);
  const selected = choices.find((c) => c.key === element('quality').value);
  if (selected.fromPlayer) {
    const controller = (playerDownload = new AbortController());
    const progress = (text, percent) => {
      element('yt-status').textContent = text;
      element('yt-bar').value = percent;
    };
    progress('Открываю временную вкладку YouTube…', 0);
    try {
      const { downloadPlayer } = await import('./youtube-player.js');
      const blob = await downloadPlayer(
        selected.videoId,
        selected.height,
        controller.signal,
        progress,
      );
      controller.signal.throwIfAborted();
      await saveVideo({ ...selected, title: element('yt-title').textContent, blob });
    } catch (error) {
      if (controller.signal.aborted) return;
      showError(error.message);
      element('yt-status').textContent = 'Не удалось сохранить ' + selected.height + 'p.';
      setBusy(false);
    }
    return;
  }
  if (selected.bytes > MEMORY_THRESHOLD) {
    element('yt-cancel').hidden = true;
    try {
      if (!window.showSaveFilePicker)
        throw new Error('Для больших файлов открой расширение в Chrome с поддержкой выбора файла.');
      const name = safeName(element('yt-title').textContent, 'YouTube');
      const handle = await window.showSaveFilePicker({
        suggestedName: name + ' — ' + selected.label.split(' ')[0] + '.' + selected.ext,
      });
      fileWriter = await handle.createWritable();
    } catch (error) {
      setBusy(false);
      if (error.name !== 'AbortError') showError(error.message);
      return;
    }
    element('yt-cancel').hidden = false;
  }
  element('yt-show').hidden = true;
  downloadId = null;
  worker.postMessage({ type: 'download', key: selected.key });
});
element('yt-cancel').addEventListener('click', async () => {
  requestVersion++;
  stopWorker();
  hasFormats = false;
  if (downloadId !== null) await chrome.downloads.cancel(downloadId).catch(() => {});
  if (blobURL) URL.revokeObjectURL(blobURL);
  blobURL = null;
  setBusy(false);
  element('yt-status').textContent = 'Отменено. Для нового запуска проверь ссылку заново.';
});
element('yt-show').addEventListener('click', () => {
  if (downloadId !== null) chrome.downloads.show(downloadId);
});
window.addEventListener('beforeunload', (e) => {
  if (busy) {
    e.preventDefault();
    e.returnValue = '';
  }
});
let verificationTab;
const verify = element('yt-verify');
element('yt-url').addEventListener('input', () => {
  verificationTab = null;
  verify.hidden = true;
  element('inspect').textContent = 'Проверить ссылку';
});
verify.onclick = async () => {
  try {
    const url = youtubeURL(element('yt-url').value);
    const tab = await chrome.tabs.create({ url });
    verificationTab = tab.id;
    element('inspect').textContent = 'Проверить открытую вкладку';
  } catch (e) {
    showError(e.message);
  }
};

async function readWatchTab(tabId, id) {
  const [page] = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: (expected) => {
      if (
        location.origin !== 'https://www.youtube.com' ||
        new URLSearchParams(location.search).get('v') !== expected
      )
        return null;
      const player = document.getElementById('movie_player');
      const initial = window.ytInitialPlayerResponse;
      const response = player?.getPlayerResponse?.() || initial;
      if (
        response?.videoDetails?.videoId !== expected ||
        response.playabilityStatus?.status !== 'OK'
      )
        return null;
      const { videoDetails, playabilityStatus, streamingData } = response;
      // При навигации внутри YouTube начальный ответ иногда относится к прошлому ролику.
      const original =
        initial?.videoDetails?.videoId === expected && initial.playabilityStatus?.status === 'OK'
          ? initial.streamingData
          : null;
      function collect(key) {
        const tracks = [...(streamingData?.[key] || []), ...(original?.[key] || [])];
        return tracks.filter(
          (f, i) => f.url && tracks.findIndex((other) => other.url === f.url) === i,
        );
      }
      const levels = {
        tiny: 144,
        small: 240,
        medium: 360,
        large: 480,
        hd720: 720,
        hd1080: 1080,
        hd1440: 1440,
        hd2160: 2160,
        hd2880: 2880,
      };
      const playerHeights = (player?.getAvailableQualityLevels?.() || [])
        .map((level) => levels[level])
        .filter(Boolean);
      for (const f of [
        ...(streamingData?.adaptiveFormats || []),
        ...(original?.adaptiveFormats || []),
      ]) {
        if (f.height) playerHeights.push(Number(f.qualityLabel?.match(/^(\d+)p/)?.[1] || f.height));
      }
      return {
        canPlayHD:
          player?.getAvailableQualityLevels?.().includes('hd1080') &&
          !videoDetails.isLive &&
          !videoDetails.isUpcoming &&
          !videoDetails.isPrivate &&
          streamingData?.adaptiveFormats?.some(
            (f) => f.height === 1080 && !f.drmFamilies?.length && !f.drmTrackType,
          ) &&
          !player.querySelector('video')?.mediaKeys,
        playerHeights,
        videoDetails,
        playabilityStatus: { status: playabilityStatus.status },
        streamingData: {
          formats: collect('formats'),
          adaptiveFormats: collect('adaptiveFormats'),
        },
      };
    },
    args: [id],
  });
  return page?.result;
}

const params = new URLSearchParams(location.search);
const saved = await chrome.storage.local.get('youtubeLastURL');
element('yt-url').value = params.get('url') || saved.youtubeLastURL || '';
if (params.has('url')) element('yt-form').requestSubmit();
