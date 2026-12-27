import { call } from '../runtime/bridge.js';
import '../api/rutube.js';

export class RutubeSizeError extends Error {
  constructor() {
    super('Файл превышает 2 ГБ. Выбери качество ниже.');
  }
}

export function diskTarget(writer, signal) {
  const state = { bytes: 0 };
  const stream = new WritableStream({
    async write(chunk) {
      try {
        await call('writePart', writer, signal, state, chunk, RutubeSizeError);
      } catch (error) {
        state.failure = error;
        throw error;
      }
    },
  });
  return { stream, bytes: () => state.bytes, failure: () => state.failure };
}

export const saveRutubeVideo = (variant, title, writer, signal, progress) =>
  call('saveRutube', variant, title, writer, signal, progress, { diskTarget, convert });

// Адаптер Mediabunny. Выбор источника и запросы выполняет Go.
async function convert(state, title, target, signal, progress) {
  const media = await import('../../vendor/mediabunny/mediabunny.min.mjs');
  signal.throwIfAborted();
  const input = new media.Input({
    formats: media.HLS_FORMATS,
    source: new media.UrlSource(state.top, {
      maxCacheSize: 8 * 1024 * 1024,
      parallelism: 1,
      getRetryDelay: (attempt, error) => call('retryDelay', attempt, error, signal),
      fetchFn: (input, init) => call('rutubePart', input, init, signal, state),
    }),
  });
  return call('convertRutube', media, input, title, target, signal, progress);
}

export const saveRutubeFile = (variant, title, handle, signal, progress) =>
  call('videoFile', handle, variant, title, signal, progress, { diskTarget, convert });
