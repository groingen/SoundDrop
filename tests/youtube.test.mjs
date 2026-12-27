import test from 'node:test';
import assert from 'node:assert/strict';
import { youtubeId, youtubeURL, trustedYoutubeURL, qualityOptions } from '../extension/api/youtube-core.js';
const video = (height, itag, mime = 'video/mp4; codecs="avc1"') => ({
  height,
  itag,
  quality_label: `${height}p`,
  url: 'https://rr1.googlevideo.com/video',
  content_length: 1000,
  has_video: true,
  has_audio: false,
  mime_type: mime,
  bitrate: 1000,
  fps: 30,
});
const audio = {
  itag: 140,
  url: 'https://rr1.googlevideo.com/audio',
  content_length: 500,
  has_audio: true,
  has_video: false,
  mime_type: 'audio/mp4',
  bitrate: 128000,
};
test('YouTube video, Shorts and short links normalize without playlist or tracking', () => {
  for (const s of [
    'https://youtu.be/jNQXAC9IVRw?si=123',
    'https://www.youtube.com/watch?v=jNQXAC9IVRw&list=PL123',
    'https://m.youtube.com/shorts/jNQXAC9IVRw',
  ])
    assert.equal(youtubeURL(s), 'https://www.youtube.com/watch?v=jNQXAC9IVRw');
});
test('reject fake domains and non-video URLs', () => {
  for (const s of [
    'https://youtube.com.evil.test/watch?v=jNQXAC9IVRw',
    'https://youtube.com/playlist?list=123',
    'https://user@youtube.com/watch?v=jNQXAC9IVRw',
    'https://youtube.com:999/watch?v=jNQXAC9IVRw',
  ])
    assert.throws(() => youtubeId(s));
  for (const s of [
    'https://googlevideo.com.evil.test/a',
    'http://rr1.googlevideo.com/a',
    'https://www.youtube.com/a',
  ])
    assert.throws(() => trustedYoutubeURL(s, true));
});
test('only actual qualities appear, sorted descending with sound paired', () => {
  const result = qualityOptions([video(720, 136), video(360, 134), audio]);
  assert.deepEqual(
    result.map((x) => x.height),
    [720, 360],
  );
  assert.equal(result[0].audio.itag, 140);
  assert.equal(result[0].bytes, 1500);
});
test('1440p is kept without inventing AVC; compatible AVC preferred at 1080p', () => {
  const result = qualityOptions([
    video(1440, 400, 'video/mp4; codecs="av01"'),
    video(1080, 399, 'video/mp4; codecs="av01"'),
    video(1080, 137),
    audio,
  ]);
  assert.deepEqual(
    result.map((x) => x.video.itag),
    [400, 137],
  );
});
test('unknown-length progressive format cannot hide working adaptive format', () => {
  const result = qualityOptions([
    { ...video(360, 18), has_audio: true, content_length: undefined },
    video(360, 134),
    audio,
  ]);
  assert.equal(result[0].video.itag, 134);
});
test('silent, encrypted and cipher-only streams are not offered as downloadable', () => {
  assert.equal(qualityOptions([video(720, 136)]).length, 0);
  assert.equal(
    qualityOptions([{ ...video(720, 136), url: null, signature_cipher: 'cipher' }, audio]).length,
    0,
  );
  assert.equal(
    qualityOptions([{ ...video(720, 136), drm_families: ['WIDEVINE'] }, audio]).length,
    0,
  );
});

test('recover adaptive HD and audio sizes from clen and HEAD', async (t) => {
  const { resolveQualities } = await import('../extension/api/youtube-core.js');
  const low = { ...video(360, 18), has_audio: true };
  const hd = {
    ...video(1080, 137),
    url: 'https://rr1.googlevideo.com/v?clen=9000',
    content_length: null,
  };
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(opts.method, 'HEAD');
    return new Response(null, { headers: { 'content-length': '100' } });
  });
  const result = await resolveQualities([low, hd, { ...audio, content_length: undefined }]);
  assert.deepEqual(
    result.map((c) => c.height),
    [1080, 360],
  );
  assert.equal(result[0].bytes, 9100);
});
test('use the audio track from 360p when there is no separate sound', () => {
  const low = { ...video(360, 18), has_audio: true };
  const [hd] = qualityOptions([low, video(1080, 137)]);
  assert.equal(hd.height, 1080);
  assert.equal(hd.audio, low);
  assert.equal(hd.bytes, 2000);
});
test('player-only levels never masquerade as downloads', async () => {
  const { qualityMenu } = await import('../extension/api/youtube-core.js');
  const rows = qualityMenu(qualityOptions([video(360, 18), audio]), [1080, 720, 360, 720, 0]);
  assert.deepEqual(
    rows.map((r) => r.height),
    [1080, 720, 360],
  );
  assert.deepEqual(
    rows.filter((r) => !r.playerOnly).map((r) => r.key),
    ['0'],
  );
});

test('1080p with no HEAD support uses the full Content-Range size', async (t) => {
  const { resolveQualities } = await import('../extension/api/youtube-core.js');
  const hd = { ...video(1080, 137), content_length: null };
  t.mock.method(globalThis, 'fetch', async (_, opts) => {
    if (opts.method === 'HEAD') return new Response(null, { status: 405 });
    assert.equal(opts.headers.Range, 'bytes=0-0');
    return new Response(null, { status: 206, headers: { 'Content-Range': 'bytes 0-0/123456' } });
  });
  const [choice] = await resolveQualities([hd, audio]);
  assert.equal(choice.height, 1080);
  assert.equal(choice.bytes, 123956);
  assert.equal(choice.audio.itag, 140);
});

test('verified 1080p playback works with only 360p direct or no direct files', async () => {
  const { qualityMenu } = await import('../extension/api/youtube-core.js');
  const low = qualityOptions([{ ...video(360, 18), has_audio: true }]);
  for (const direct of [low, []]) {
    const [hd, other] = qualityMenu(direct, [1080, 720], true);
    assert.equal(hd.fromPlayer, true);
    assert.equal(hd.ext, 'mp4');
    assert.equal(other.playerOnly, true);
  }
  const [direct] = qualityMenu(qualityOptions([video(1080, 137), audio]), [1080], true);
  assert.equal(direct.key, '0');
  assert.equal(direct.fromPlayer, undefined);
});
