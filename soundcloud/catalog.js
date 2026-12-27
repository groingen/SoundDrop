import { call } from '../bridge.js';
import { trustedURL, normalizeLink } from './links.js';
import { request } from './http.js';

export async function discoverClient(signal) {
  const html = (await request('https://soundcloud.com/', { signal })).text();
  const direct = html.match(/client_id\s*[:=]\s*["']([\da-zA-Z]{32})["']/);
  if (direct) return direct[1];
  const scripts = [...html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/gi)]
    .flatMap((m) => {
      try {
        return [trustedURL(m[1], 'https://soundcloud.com/')];
      } catch {
        return [];
      }
    })
    .reverse();
  for (const src of scripts.slice(0, 16)) {
    try {
      const js = (await request(src, { signal, retries: 0 })).text();
      const match = js.match(/client_id\s*:\s*["']([\da-zA-Z]{32})["']/);
      if (match) return match[1];
    } catch (e) {
      if (signal.aborted) throw e;
    }
  }
  throw new Error('SoundCloud изменил сайт. Не удалось получить ключ подключения.');
}

export async function resolveCollection(link, client, signal) {
  if (new URL(link).hostname !== 'soundcloud.com') {
    const expanded = await request(link, { signal });
    link = normalizeLink(expanded.url);
  }
  const url = new URL('https://api-v2.soundcloud.com/resolve');
  url.searchParams.set('url', link);
  url.searchParams.set('client_id', client);
  const entity = (await request(url.href, { signal })).json();
  if (entity.kind === 'track') return { playlist: null, tracks: [entity] };
  if (entity.kind !== 'playlist') throw new Error('Эта ссылка не ведёт на трек или плейлист.');
  if (!Array.isArray(entity.tracks) || !entity.tracks.length)
    throw new Error('Плейлист пуст или в нём нет доступных треков.');
  // Never report a partial list as the complete playlist.
  if (Number(entity.track_count) > entity.tracks.length)
    throw new Error('SoundCloud вернул неполный список треков. Попробуй ещё раз.');
  return { playlist: entity, tracks: entity.tracks };
}

export const selectTrack = track => call('selectTrack', track);

export async function loadPlaylistTrack(entry, client, signal, secret) {
  if (entry?.kind === 'track' && entry.media) return selectTrack(entry);
  if (!/^\d+$/.test(String(entry?.id || ''))) throw new Error('Трек удалён или недоступен.');
  const url = new URL(`https://api-v2.soundcloud.com/tracks/${entry.id}`);
  url.searchParams.set('client_id', client);
  if (entry.secret_token || secret)
    url.searchParams.set('secret_token', entry.secret_token || secret);
  return selectTrack((await request(url.href, { signal })).json());
}

export async function resolveTrack(link, client, signal) {
  const collection = await resolveCollection(link, client, signal);
  if (collection.playlist) throw new Error('Эта ссылка не ведёт на отдельный трек.');
  return selectTrack(collection.tracks[0]);
}

