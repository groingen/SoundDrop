import { call } from '../runtime/bridge.js';

export const trustedURL = (raw, base) => call('trusted', 'audio', String(raw), base);
export const normalizeLink = raw => call('link', raw);

export const errorMessage = error => call('errorMessage', error);
export async function request(url, options = {}) {
  const response = await call('request', url, options);
  const text = () => new TextDecoder().decode(response.bytes);
  return { ...response, text, json: () => JSON.parse(text()) };
}

export const discoverClient = signal => call('discoverClient', signal);
export const resolveCollection = (link, client, signal) => call('collection', link, client, signal);
export const resolveTrack = (link, client, signal) => call('resolveTrack', link, client, signal);
export const selectTrack = track => call('selectTrack', track);
export const loadPlaylistTrack = (track, client, signal, secret) =>
  call('track', track, client, signal, secret);

export const parsePlaylist = (text, base) => call('playlist', text, base);

export const fetchAudio = (media, client, token, signal, progress) =>
  call('fetchAudio', media, client, token, signal, progress);

export const openCollection = (url, signal) => call('openCollection', url, signal);
export async function readTrack(entry, secret, signal) {
  const source = await call('readTrack', entry, secret, signal);
  return { track: source.track, readAudio: progress => call('readAudio', source, signal, progress) };
}
