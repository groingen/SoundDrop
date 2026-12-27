import { call, ready } from './runtime/bridge.js';
import * as scripts from './browser/youtube.js';

// Manifest V3 требует синхронной регистрации событий при запуске воркера.
const dispatch = message => ready.then(() => call('background', message, scripts));
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || message.target === 'offscreen') return;
  dispatch(message).then(reply, e => reply({ok: false, error: e.message}));
  return true;
});
chrome.runtime.onStartup.addListener(() => dispatch({type: 'STARTUP'}));
chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  ready.then(() => call('suggest', item)).then(suggest, () => suggest());
  return true;
});
chrome.downloads.onChanged.addListener(delta => {
  ready.then(() => call('finished', delta)).catch(console.error);
});
