import { resolveCollection, loadPlaylistTrack, discoverClient } from './catalog.js';
import { fetchAudio } from './audio.js';
let clientCache = null;

async function withClient(signal, task) {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!clientCache) clientCache = await discoverClient(signal);
    try {
      return await task();
    } catch (e) {
      if (attempt === 0 && [401, 403].includes(e.status)) {
        clientCache = null;
        continue;
      }
      throw e;
    }
  }
}

export function openCollection(url, signal) {
  return withClient(signal, () => resolveCollection(url, clientCache, signal));
}

export async function readTrack(entry, secret, signal) {
  const { track, media } = await withClient(signal, () =>
    loadPlaylistTrack(entry, clientCache, signal, secret),
  );
  async function readAudio(progress) {
    for (const variant of media) {
      try {
        return await fetchAudio(variant, clientCache, track.track_authorization, signal, progress);
      } catch (error) {
        if (signal.aborted || variant === media.at(-1)) throw error;
      }
    }
  }
  return { track, readAudio };
}
