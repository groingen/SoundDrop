import { ready } from './bridge.js';
import { normalizeLink } from './soundcloud/links.js';
import { errorMessage } from './soundcloud/http.js';
import { closeVideoTab, requestVideoRange, requestPlayer } from './browser/youtube.js';
import { cancelDownload, saveDownload, showDownload } from './browser/downloads.js';
let creatingDocument;

async function ensureOffscreenDocument() {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [chrome.runtime.getURL('offscreen.html')],
  });
  if (contexts.length) return;
  if (!creatingDocument)
    creatingDocument = chrome.offscreen
      .createDocument({
        url: 'offscreen.html',
        reasons: ['BLOBS', 'WORKERS'],
        justification:
          'Assemble SoundCloud audio, encode MP3 locally, and keep playlist downloads running.',
      })
      .finally(() => (creatingDocument = null));
  await creatingDocument;
}

async function update(state) {
  await chrome.storage.local.set({ job: { ...state, updated: Date.now() } });
}

async function syncJob() {
  const { job } = await chrome.storage.local.get('job');
  if (job && !['done', 'error', 'cancelled'].includes(job.phase)) {
    const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
    if (!contexts.length)
      await update({
        ...job,
        phase: 'error',
        message: 'Предыдущая загрузка прервалась. Нажми «Скачать», чтобы начать снова.',
      });
  }
  return { ok: true };
}

async function startJob(message) {
  const url = normalizeLink(message.url);
  await ensureOffscreenDocument();
  const result = await chrome.runtime.sendMessage({
    target: 'offscreen',
    type: 'START',
    url,
    format: message.format === 'm4a' ? 'm4a' : 'mp3',
    saveAs: !!message.saveAs,
  });
  if (!result?.ok) throw new Error(result?.error || 'Не удалось запустить загрузку.');
  return result;
}

async function cancelJob() {
  // The offscreen controller cancels its exact current download, if any.
  await chrome.runtime.sendMessage({ target: 'offscreen', type: 'CANCEL' }).catch(() => {});
  return { ok: true };
}

async function storeState(message) {
  await update(message.state);
  return { ok: true };
}

async function handle(message) {
  // В MV3 обработчик должен быть зарегистрирован до загрузки Wasm.
  await ready;
  switch (message.type) {
    case 'YOUTUBE_MEDIA_CLOSE':
      return closeVideoTab(message);
    case 'YOUTUBE_MEDIA_PROXY':
      return requestVideoRange(message);
    case 'YOUTUBE_PLAYER_PROXY':
      return requestPlayer(message);
    case 'SYNC':
      return syncJob(message);
    case 'START':
      return startJob(message);
    case 'CANCEL':
      return cancelJob(message);
    case 'CANCEL_DOWNLOAD':
      return cancelDownload(message);
    case 'STATE':
      return storeState(message);
    case 'SAVE':
      return saveDownload(message);
    case 'SHOW':
      return showDownload(message);
    default:
      throw new Error('Неизвестная команда.');
  }
}
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || message.target === 'offscreen') return;
  handle(message).then(reply, (e) => reply({ ok: false, error: errorMessage(e) }));
  return true;
});
chrome.runtime.onStartup.addListener(async () => {
  const { job } = await chrome.storage.local.get('job');
  if (job && !['done', 'error', 'cancelled'].includes(job.phase))
    await update({
      ...job,
      phase: 'error',
      message: 'Chrome был закрыт. Нажми «Скачать», чтобы начать заново.',
    });
});
