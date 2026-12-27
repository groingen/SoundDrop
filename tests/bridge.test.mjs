import test from 'node:test';
import assert from 'node:assert/strict';
import { ready, call } from '../extension/runtime/bridge.js';

await ready;

test('accept a SoundCloud track URL', () => {
  const url = 'https://soundcloud.com/artist/track';
  assert.equal(call('link', url), url);
});

test('reject lookalike domains', () => {
  assert.throws(() => call('link', 'https://soundcloud.com.example.org/artist/track'), /SoundCloud/);
});

test('resolve relative HLS segments in playlist order', () => {
  const base = 'https://cf-media.sndcdn.com/f/';
  const list = '#EXTM3U\n#EXTINF:1,\nb.mp3\n#EXTINF:1,\na.mp3\n#EXT-X-ENDLIST';
  const { parts } = call('playlist', list, base + 'list.m3u8');
  assert.deepEqual(parts.map(p => p.url), [base + 'b.mp3', base + 'a.mp3']);
});

test('extract video ID from a short link', () => {
  assert.equal(call('youtubeId', 'https://youtu.be/61_XWlnsyY8'), '61_XWlnsyY8');
});
