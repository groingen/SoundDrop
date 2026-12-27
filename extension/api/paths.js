import { call } from '../runtime/bridge.js';

const normalized = s => String(s || '').normalize('NFC');
export const safeName = (s, fallback = 'Playlist') => call('name', normalized(s), fallback);
export const validDownloadPath = path => typeof path === 'string' && call('validPath', path);
export const downloadPath = (artist, title, ext, playlist, index = 0, total = 1) =>
  call('path', normalized(artist), normalized(title), ext, normalized(playlist), index, total);
export const fileName = (artist, title, ext) => downloadPath(artist, title, ext);
