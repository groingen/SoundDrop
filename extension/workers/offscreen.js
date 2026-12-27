import { call, ready } from '../runtime/bridge.js';
import { save, convertToMP3, writableFolder, writeTrack, tagMP3, tagM4A } from '../api/files.js';
import { openCollection, readTrack } from '../api/soundcloud.js';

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

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || message.target !== 'offscreen') return;
  ready.then(() => call('offscreen', message, services))
    .then(reply, error => reply({ ok: false, error: error.message }));
  return true;
});
