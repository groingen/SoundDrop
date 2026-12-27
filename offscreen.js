import { save, confirmSave } from './browser/save.js';
import { convertToMP3 } from './browser/encode.js';
import { writableFolder, writeTrack } from './folder-storage.js';
import { tagMP3, tagM4A } from './audio-metadata.js';
import { openCollection, readTrack } from './soundcloud/source.js';

const services = {
  openCollection,
  readTrack,
  writableFolder,
  writeTrack,
  convertToMP3,
  tagMP3,
  tagM4A,
  save,
  notify: (state) => chrome.runtime.sendMessage({ type: 'STATE', state }),
};
let active = null;
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || message.target !== 'offscreen') return;
  if (message.type === 'START') {
    if (active) {
      reply({ ok: false, error: 'Дождись текущей загрузки или отмени её.' });
      return;
    }
    active = new AbortController();
    reply({ ok: true });
    // Сначала регистрируем обработчик. Первая команда может прийти
    // раньше, чем браузер успеет скомпилировать WebAssembly.
    const { signal } = active;
    import('./queue/job.js')
      .then(({ runJob }) => runJob(message, signal, services))
      .catch(error => services.notify({
        phase: 'error', message: error.message, saved: 0, failed: [], percent: 0,
      }))
      .finally(() => {
        active = null;
      });
  } else if (message.type === 'CANCEL') {
    active?.abort(new DOMException('Загрузка отменена.', 'AbortError'));
    reply({ ok: true });
  } else if (message.type === 'SAVED') {
    confirmSave(message);
    reply({ ok: true });
  }
});
