export * from './rutube/formats.js';
import { rutubeURL, rutubeMediaURL, rutubeVariants } from './rutube/formats.js';
export async function rutubeFetch(input, init, signal) {
  const request = new Request(input, init);
  rutubeMediaURL(request.url);
  const response = await fetch(request, {
    credentials: 'omit',
    signal: AbortSignal.any([
      request.signal,
      AbortSignal.timeout(90_000),
      ...(signal ? [signal] : []),
    ]),
  });
  rutubeMediaURL(response.url || request.url);
  if (!response.ok) {
    const error = new Error(`Сервер Rutube ответил кодом ${response.status}.`);
    error.status = response.status;
    throw error;
  }
  return response;
}

export async function inspectRutube(url, signal) {
  const id = rutubeURL(url).split('/').at(-2);
  const response = await rutubeFetch(
    `https://rutube.ru/api/play/options/${id}/?format=json`,
    undefined,
    signal,
  );
  const info = await response.json();
  const balancer = info.video_balancer;
  const playlistURL = balancer?.m3u8 || balancer?.default;
  if (!playlistURL) throw new Error('Rutube не отдал список качеств для этого видео.');
  const playlist = await rutubeFetch(rutubeMediaURL(playlistURL), undefined, signal);
  const variants = rutubeVariants(
    await playlist.text(),
    playlist.url || playlistURL,
    Number(info.duration) || 0,
  );
  if (!variants.length) throw new Error('Не нашлось доступных качеств Rutube.');
  return {
    thumbnail: info.thumbnail_url,
    title: typeof info.title === 'string' ? info.title : 'Видео Rutube',
    variants,
  };
}
