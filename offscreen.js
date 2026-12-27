import { call, ready } from './bridge.js';
import { save } from './browser/save.js';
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

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || message.target !== 'offscreen') return;
  ready.then(() => call('offscreen', message, services))
    .then(reply, error => reply({ ok: false, error: error.message }));
  return true;
});
