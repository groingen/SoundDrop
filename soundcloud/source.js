import { call } from '../bridge.js';

export const openCollection = (url, signal) => call('openCollection', url, signal);
export async function readTrack(entry, secret, signal) {
  const source = await call('readTrack', entry, secret, signal);
  return { track: source.track, readAudio: progress => call('readAudio', source, signal, progress) };
}
