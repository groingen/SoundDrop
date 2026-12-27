import {
  RUTUBE_MAX_BYTES,
  checkRutubeManifest,
  rutubeFetch,
  rutubeMediaURL,
} from './rutube-core.js';

export class RutubeSizeError extends Error {
  constructor() {
    super('Файл превышает 2 ГБ. Выбери качество ниже.');
  }
}

export function diskTarget(writer, signal) {
  let written = 0;
  let failure;
  const stream = new WritableStream({
    async write(chunk) {
      try {
        signal.throwIfAborted();
        if (written + chunk.byteLength > RUTUBE_MAX_BYTES) throw new RutubeSizeError();
        await writer.write(chunk);
        written += chunk.byteLength;
      } catch (error) {
        failure = error;
        throw error;
      }
    },
  });
  return { stream, bytes: () => written, failure: () => failure };
}

async function createInput(source, media, signal) {
  const response = await rutubeFetch(source.url, undefined, signal);
  const text = await response.text();
  checkRutubeManifest(text);
  const mediaURL = response.url || source.url;
  const topURL = source.master
    ? new URL('/__sounddrop__/selected.m3u8', source.url).href
    : mediaURL;
  let first = true;
  const input = new media.Input({
    formats: media.HLS_FORMATS,
    source: new media.UrlSource(topURL, {
      maxCacheSize: 8 * 1024 * 1024,
      parallelism: 1,
      getRetryDelay: (attempt, error) => {
        const status = error?.status;
        return signal.aborted || attempt >= 2 || (status && status < 500 && status !== 429)
          ? null
          : 0.5 * (attempt + 1);
      },
      async fetchFn(input, init) {
        const request = new Request(input, init);
        const url = rutubeMediaURL(request.url);
        if (url === topURL && first) {
          first = false;
          return new Response(source.master || text, {
            headers: { 'content-type': 'application/vnd.apple.mpegurl' },
          });
        }
        const r = await rutubeFetch(request, undefined, signal);
        const isManifest =
          new URL(url).pathname.endsWith('.m3u8') ||
          /mpegurl/i.test(r.headers.get('content-type') || '');
        if (isManifest) checkRutubeManifest(await r.clone().text());
        return r;
      },
    }),
  });
  return input;
}

export async function saveRutubeVideo(variant, title, writer, signal, progress) {
  const media = await import('./vendor/mediabunny/mediabunny.min.mjs');
  let lastError;
  for (const source of variant.sources) {
    const target = diskTarget(writer, signal);
    let input;
    let conversion;
    const cancel = () => {
      input?.dispose();
      conversion?.cancel().catch(() => {});
    };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      signal.throwIfAborted();
      input = await createInput(source, media, signal);
      const [video, audio] = await Promise.all([
        input.getPrimaryVideoTrack(),
        input.getPrimaryAudioTrack(),
      ]);
      if (!video || !audio)
        throw new Error('Rutube не предоставил видео и звук для выбранного качества.');
      const [videoCodec, audioCodec] = await Promise.all([video.getCodec(), audio.getCodec()]);
      const mp4 = new media.Mp4OutputFormat({ fastStart: 'fragmented' });
      if (
        !mp4.getSupportedVideoCodecs().includes(videoCodec) ||
        !mp4.getSupportedAudioCodecs().includes(audioCodec)
      ) {
        throw new Error(
          'Это качество Rutube использует кодеки, которые нельзя сохранить в MP4. Попробуй другое качество.',
        );
      }
      const output = new media.Output({
        format: mp4,
        target: new media.AppendOnlyStreamTarget(target.stream),
      });
      conversion = await media.Conversion.init({
        input,
        output,
        tracks: 'primary',
        tags: { title },
        showWarnings: false,
      });
      if (
        !conversion.isValid ||
        conversion.discardedTracks.some((track) => track.track === video || track.track === audio)
      ) {
        throw new Error('Не удалось собрать видео со звуком.');
      }
      conversion.onProgress = (percent) => progress(percent, target.bytes());
      signal.throwIfAborted();
      await conversion.execute();
      signal.throwIfAborted();
      if (!target.bytes()) throw new Error('Rutube не передал данные видео.');
      return target.bytes();
    } catch (error) {
      const cause = target.failure() || error;
      if (signal.aborted || target.bytes() || cause instanceof RutubeSizeError) throw cause;
      lastError = cause;
    } finally {
      signal.removeEventListener('abort', cancel);
      input?.dispose();
    }
  }
  throw lastError || new Error('Не удалось открыть видеопоток Rutube.');
}
