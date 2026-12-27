import { call, ready } from '../runtime/bridge.js';
await ready;

const blockSize = call('limits').block;
// readRange использует включительную правую границу HTTP. У Mediabunny она исключительная.
function openInput(media, format, readRange) {
  const source = new media.StreamSource({
    getSize: () => Number(format.content_length),
    maxCacheSize: 8 * 1024 * 1024,
    prefetchProfile: 'network',
    read(start, end) {
      return new ReadableStream({
        async pull(controller) {
          const next = Math.min(start + blockSize, end);
          controller.enqueue(await readRange(format, start, next - 1));
          start = next;
          if (start === end) controller.close();
        },
      });
    },
  });
  return new media.Input({ formats: media.ALL_FORMATS, source });
}

export const streamVideo = (choice, read, write) =>
  call('streamVideo', choice, read, write, mux);

async function mux(choice, readRange, write) {
  const media = await import('../../vendor/mediabunny/mediabunny.min.mjs');
  const picture = openInput(media, choice.video, readRange);
  const sound = openInput(media, choice.audio, readRange);
  return call('mux', media, picture, sound, choice, write);
}
