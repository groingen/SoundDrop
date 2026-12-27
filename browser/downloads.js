import { validDownloadPath } from '../shared/paths.js';

export async function cancelDownload(message) {
  await chrome.downloads.cancel(message.id).catch(() => {});
  return { ok: true };
}

export async function saveDownload(message) {
  if (!message.url?.startsWith(`blob:chrome-extension://${chrome.runtime.id}/`))
    throw new Error('Неверный адрес файла.');
  if (!validDownloadPath(message.filename)) throw new Error('Неверное имя файла.');
  const filename = 'SoundDrop/' + message.filename;
  const filenameKey = 'filename:' + message.url;
  await chrome.storage.session.set({ [filenameKey]: filename });
  let id;
  try {
    id = await chrome.downloads.download({
      url: message.url,
      filename,
      saveAs: !!message.saveAs,
      conflictAction: 'uniquify',
    });
  } catch (error) {
    await chrome.storage.session.remove(filenameKey);
    throw error;
  }
  await chrome.storage.session.set({ ['blob:' + id]: message.url });
  // The event may have fired before storage registration for a fast Blob.
  const items = await chrome.downloads.search({ id });
  if (items[0] && items[0].state !== 'in_progress')
    await finish(id, items[0].state, items[0].error);
  return { ok: true, id };
}

export async function showDownload() {
  const { job } = await chrome.storage.local.get('job');
  if (Number.isInteger(job?.lastDownloadId)) await chrome.downloads.show(job.lastDownloadId);
  else if (Number.isInteger(job?.downloadId)) await chrome.downloads.show(job.downloadId);
  return { ok: true };
}

const finishing = new Set();

async function finish(id, state, error) {
  if (finishing.has(id)) return;
  finishing.add(id);
  try {
    const key = 'blob:' + id,
      stored = await chrome.storage.session.get(key);
    if (!stored[key]) return;
    await chrome.runtime
      .sendMessage({ target: 'offscreen', type: 'SAVED', url: stored[key], id, state, error })
      .catch(() => {});
    await chrome.storage.session.remove([key, 'filename:' + stored[key]]);
  } finally {
    finishing.delete(id);
  }
}
// Suggest the metadata name explicitly if Chrome asks extensions to name this Blob.
chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  if (
    item.byExtensionId !== chrome.runtime.id ||
    !item.url.startsWith(`blob:chrome-extension://${chrome.runtime.id}/`)
  ) {
    suggest();
    return;
  }
  const key = 'filename:' + item.url;
  chrome.storage.session.get(key).then(
    (result) => {
      if (result[key]) suggest({ filename: result[key], conflictAction: 'uniquify' });
      else suggest();
    },
    () => suggest(),
  );
  return true;
});
chrome.downloads.onChanged.addListener((delta) => {
  if (['complete', 'interrupted'].includes(delta.state?.current))
    finish(delta.id, delta.state.current, delta.error?.current).catch(console.error);
});
