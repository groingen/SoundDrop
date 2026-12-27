import test from 'node:test';
import assert from 'node:assert/strict';
import { streamVideo } from '../extension/browser/youtube-disk.js';

test('3 GB in consecutive bounded ranges, including the final partial range', async () => {
  const block = new Uint8Array(4 * 1024 * 1024);
  let written = 0;
  await streamVideo(
    { video: { content_length: '3000000000' } },
    async (_, start, end) => {
      assert.equal(start, written);
      assert.ok(end - start < block.length);
      return block.subarray(0, end - start + 1);
    },
    async (part) => {
      written += part.byteLength;
    },
  );
  assert.equal(written, 3_000_000_000);
});

test('audio counts toward the 3 GB limit before any reads', async () => {
  await assert.rejects(
    streamVideo(
      { video: { content_length: 2_999_999_999 }, audio: { content_length: 2 } },
      assert.fail,
      assert.fail,
    ),
    /3 ГБ/,
  );
});

test('a failed write stops reads', async () => {
  let reads = 0;
  await assert.rejects(
    streamVideo(
      { video: { content_length: 500_000_000 } },
      async () => {
        reads++;
      },
      async () => {
        throw new Error('disk full');
      },
    ),
    /disk full/,
  );
  assert.equal(reads, 1);
});
