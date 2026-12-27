import { trustedURL } from './links.js';
import { request } from './http.js';
import { parsePlaylist } from './playlist.js';
const MAX_AUDIO_BYTES = 220 * 1024 * 1024;

export async function fetchAudio(media, client, authorization, signal, progress) {
  const address = new URL(trustedURL(media.url));
  address.searchParams.set('client_id', client);
  if (authorization) address.searchParams.set('track_authorization', authorization);
  const stream = (await request(address.href, { signal })).json();
  let streamURL = trustedURL(stream.url);
  const mp3 = media.preset.startsWith('mp3');
  if (media.format.protocol === 'progressive') {
    const response = await request(streamURL, { signal });
    if (response.bytes.length > MAX_AUDIO_BYTES)
      throw new Error('Трек больше 220 МБ. Для этой версии он слишком большой.');
    progress(100);
    return {
      blob: new Blob([response.bytes], { type: mp3 ? 'audio/mpeg' : 'audio/mp4' }),
      ext: mp3 ? 'mp3' : 'm4a',
    };
  }
  const chunks = await readSegments(streamURL, mp3, signal, progress);
  return {
    blob: new Blob(chunks, { type: mp3 ? 'audio/mpeg' : 'audio/mp4' }),
    ext: mp3 ? 'mp3' : 'm4a',
  };
}

async function readSegments(streamURL, mp3, signal, progress) {
  let playlist;
  for (let depth = 0; depth < 4; depth++) {
    playlist = parsePlaylist((await request(streamURL, { signal })).text(), streamURL);
    if (!playlist.variants.length) break;
    streamURL = playlist.variants[0].url;
  }
  if (playlist.variants.length) throw new Error('Слишком много вложенных списков аудио.');
  if (!mp3 && !playlist.fragmented)
    throw new Error('Этот старый AAC-поток пока не поддерживается.');
  const chunks = new Array(playlist.parts.length);
  let cursor = 0,
    complete = 0,
    bytes = 0;
  // Each parallel request has its own bounded retry and timeout.
  const group = new AbortController();
  const cancelGroup = () => group.abort(signal.reason);
  signal.addEventListener('abort', cancelGroup, { once: true });
  const workers = Array.from({ length: 3 }, async () => {
    while (cursor < playlist.parts.length) {
      group.signal.throwIfAborted();
      const index = cursor++,
        part = playlist.parts[index];
      const response = await request(part.url, {
        signal: group.signal,
        headers: part.range ? { Range: part.range } : undefined,
      });
      if (part.range && (response.status !== 206 || response.bytes.length !== part.length))
        throw new Error('Сервер вернул неверный диапазон аудио.');
      bytes += response.bytes.length;
      if (bytes > MAX_AUDIO_BYTES)
        throw new Error('Трек больше 220 МБ. Для этой версии он слишком большой.');
      chunks[index] = response.bytes;
      progress(Math.round((++complete / chunks.length) * 100));
    }
  });
  try {
    await Promise.all(workers);
  } catch (e) {
    group.abort(e);
    await Promise.allSettled(workers);
    throw e;
  } finally {
    signal.removeEventListener('abort', cancelGroup);
  }
  return chunks;
}
