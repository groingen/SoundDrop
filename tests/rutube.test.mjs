import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RUTUBE_MAX_BYTES,
  rutubeURL,
  rutubeVariants,
  checkRutubeManifest,
} from '../extension/api/rutube.js';
import { diskTarget, RutubeSizeError } from '../extension/browser/rutube-media.js';

const id = 'c65b465ad0c98c89f3b25cb03dcc87c6';
const base = 'https://bl.rutube.ru/route/master.m3u8';

test('Rutube links normalize to the official video URL', () => {
  assert.equal(
    rutubeURL(`rutube.ru/play/embed/${id}?from=share`),
    `https://rutube.ru/video/${id}/`,
  );
  assert.throws(() => rutubeURL(`https://rutube.ru.example.org/video/${id}/`));
  assert.throws(() => rutubeURL(`https://rutube.ru/video/private/${id}/`));
});

test('HLS keeps exact resolutions, equivalent CDN mirrors and the selected audio group', () => {
  const master = `#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="rus",NAME="Оригинал",DEFAULT=YES,URI="voice.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=854x480
480.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=2560x1440,FRAME-RATE=59.94,AUDIO="rus"
https://river-1.rtbcdn.ru/1440.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=2560x1440,FRAME-RATE=59.94,AUDIO="rus"
https://river-1.rutube.ru/1440.m3u8
`;
  const [high, low] = rutubeVariants(master, base, 60);
  assert.deepEqual([high.label, low.label], ['1440p · 60 fps', '480p']);
  assert.equal(high.estimate, 37_500_000);
  assert.equal(high.sources.length, 2);
  assert.match(high.sources[0].master, /https:\/\/bl\.rutube\.ru\/route\/voice\.m3u8/);
  assert.equal(low.sources[0].url, 'https://bl.rutube.ru/route/480.m3u8');
});

test('reject live and encrypted streams before writing a file', () => {
  assert.throws(() => checkRutubeManifest('#EXTM3U\n#EXTINF:4,\na.ts'), /прямой эфир/);
  assert.throws(
    () => checkRutubeManifest('#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI="key"'),
    /защищён/,
  );
});

test('stream writer accepts exactly 2 GB and rejects the first byte over the limit', async () => {
  const writes = [];
  const target = diskTarget(
    {
      async write(chunk) {
        writes.push(chunk.byteLength);
      },
    },
    new AbortController().signal,
  );
  const writer = target.stream.getWriter();
  await writer.write({ byteLength: RUTUBE_MAX_BYTES - 1 });
  await writer.write({ byteLength: 1 });
  await assert.rejects(writer.write({ byteLength: 1 }), RutubeSizeError);
  assert.deepEqual(writes, [RUTUBE_MAX_BYTES - 1, 1]);
  assert.equal(target.bytes(), RUTUBE_MAX_BYTES);
});

test('cancelled Rutube writes stop before reaching the file', async () => {
  const controller = new AbortController();
  const target = diskTarget(
    {
      async write() {
        assert.fail('written after cancellation');
      },
    },
    controller.signal,
  );
  controller.abort();
  await assert.rejects(target.stream.getWriter().write(new Uint8Array(1)), { name: 'AbortError' });
  assert.equal(target.bytes(), 0);
});
