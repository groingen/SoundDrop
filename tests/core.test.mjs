import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeLink,
  trustedURL,
  fileName,
  parsePlaylist,
  resolveTrack,
  discoverClient,
  resolveCollection,
  loadPlaylistTrack,
  safeName,
  downloadPath,
  validDownloadPath,
} from '../extension/api/core.js';

test('track links are canonicalized and tracking parameters removed', () => {
  assert.equal(
    normalizeLink('  soundcloud.com/artist/song?utm_source=clipboard#x '),
    'https://soundcloud.com/artist/song',
  );
  assert.equal(
    normalizeLink('http://m.soundcloud.com/a/b/s-secret?secret_token=s-test&si=123'),
    'https://soundcloud.com/a/b/s-secret?secret_token=s-test',
  );
  assert.equal(normalizeLink('https://on.soundcloud.com/abcd'), 'https://on.soundcloud.com/abcd');
});
test('URLs cannot escape host permissions or point to profiles', () => {
  for (const url of [
    'https://evil.test/a/b',
    'https://soundcloud.com.evil.test/a/b',
    'https://evil@soundcloud.com/a/b',
    'https://soundcloud.com/a/sets',
    'https://soundcloud.com/a',
    'https://soundcloud.com:444/a/b',
  ])
    assert.throws(() => normalizeLink(url));
  for (const url of [
    'http://cf-media.sndcdn.com/a',
    'https://sndcdn.com.evil.test/a',
    'https://evil.test/a',
    'data:audio/mpeg,abc',
  ])
    assert.throws(() => trustedURL(url));
  assert.equal(
    trustedURL('/a', 'https://playback.media-streaming.soundcloud.cloud/x'),
    'https://playback.media-streaming.soundcloud.cloud/a',
  );
});
test('filenames cannot create paths and remain below common filesystem limits', () => {
  const name = fileName('../a/b', 'x\\y:*?', 'mp3');
  assert.equal(name, 'a b — x y.mp3');
  assert(!name.includes('/'));
  assert(new TextEncoder().encode(fileName('а'.repeat(300), 'б'.repeat(300), 'm4a')).length < 255);
});
test('fragmented MP4 init and media segments keep playback order', () => {
  const p = parsePlaylist(
    '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:10,\na.m4s\n#EXTINF:10,\nb.m4s\n#EXT-X-ENDLIST',
    'https://a.sndcdn.com/path/list.m3u8',
  );
  assert(p.fragmented);
  assert.deepEqual(
    p.parts.map((x) => x.url),
    [
      'https://a.sndcdn.com/path/init.mp4',
      'https://a.sndcdn.com/path/a.m4s',
      'https://a.sndcdn.com/path/b.m4s',
    ],
  );
});
test('HLS master uses highest bandwidth; byte ranges retain offsets', () => {
  const m = parsePlaylist(
    '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=96000\nl.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=160000\nh.m3u8',
    'https://a.sndcdn.com/list',
  );
  assert.equal(m.variants[0].bandwidth, 160000);
  assert.equal(m.parts.length, 0);
  const p = parsePlaylist(
    '#EXTM3U\n#EXT-X-BYTERANGE:10@5\na.mp3\n#EXT-X-BYTERANGE:12\na.mp3\n#EXT-X-ENDLIST',
    'https://a.sndcdn.com/list',
  );
  assert.deepEqual(
    p.parts.map((x) => x.range),
    ['bytes=5-14', 'bytes=15-26'],
  );
});
test('encrypted, live, cross-host and invalid range playlists are rejected', () => {
  for (const text of [
    '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key"\na\n#EXT-X-ENDLIST',
    '#EXTM3U\na',
    '#EXTM3U\nhttps://evil.test/a\n#EXT-X-ENDLIST',
    '#EXTM3U\n#EXT-X-BYTERANGE:10\na\n#EXT-X-ENDLIST',
  ])
    assert.throws(() => parsePlaylist(text, 'https://a.sndcdn.com/list'));
});
test('previews and protected streams never pass full-track selection', async () => {
  const saved = globalThis.fetch;
  try {
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          kind: 'track',
          media: {
            transcodings: [
              {
                url: 'https://api-v2.soundcloud.com/preview',
                preset: 'aac_160k',
                snipped: true,
                format: { protocol: 'hls' },
              },
              {
                url: 'https://api-v2.soundcloud.com/protected',
                preset: 'aac_160k',
                format: { protocol: 'ctr-hls' },
              },
            ],
          },
        }),
      );
    await assert.rejects(
      resolveTrack('https://soundcloud.com/a/b', 'id', new AbortController().signal),
      /Полная открытая/,
    );
  } finally {
    globalThis.fetch = saved;
  }
});

test('client discovery skips third-party scripts without requesting them', async () => {
  const saved = globalThis.fetch,
    called = [];
  try {
    globalThis.fetch = async (url) => {
      called.push(url);
      return new Response(
        url === 'https://soundcloud.com/'
          ? '<script src="https://a.sndcdn.com/app.js"></script><script src="https://analytics.example.com/track.js"></script>'
          : 'var config={client_id:"1234567890abcdef1234567890abcdef"};',
      );
    };
    assert.equal(
      await discoverClient(new AbortController().signal),
      '1234567890abcdef1234567890abcdef',
    );
    assert.deepEqual(called, ['https://soundcloud.com/', 'https://a.sndcdn.com/app.js']);
  } finally {
    globalThis.fetch = saved;
  }
});

test('playlist links and short links retain access tokens, discard tracking', () => {
  assert.equal(
    normalizeLink('https://m.soundcloud.com/user/sets/list/s-private?si=123&secret_token=s-abc'),
    'https://soundcloud.com/user/sets/list/s-private?secret_token=s-abc',
  );
  assert.equal(
    normalizeLink('soundcloud.com/user/sets/list?utm_source=share'),
    'https://soundcloud.com/user/sets/list',
  );
});
test('playlist paths keep order and prevent filesystem escapes on Mac and Windows', () => {
  assert.equal(
    downloadPath('Artist', 'Track', 'mp3', 'My playlist', 1, 100),
    'My playlist/002. Artist — Track.mp3',
  );
  assert.equal(downloadPath('Artist', 'Track', 'm4a', null), 'Artist — Track.m4a');
  for (const name of ['../a/b', 'CON', 'NUL.txt', 'x\\y:*?', '...', '🙂'.repeat(100)]) {
    const path = downloadPath('Artist', 'Track', 'm4a', name);
    assert(validDownloadPath(path), path);
    assert(new TextEncoder().encode(path.split('/')[0]).length < 110);
  }
  assert.equal(safeName('...'), 'Playlist');
  for (const path of [
    '../bad.mp3',
    '/bad.mp3',
    'a/../bad.mp3',
    'a/b/c.mp3',
    'a\\b.mp3',
    'a/x:bad.mp3',
    'a/.bad.mp3',
    'a/b.exe',
  ])
    assert(!validDownloadPath(path), path);
});
test('resolve playlists preserves stubs, duplicate entries, and original order', async () => {
  const saved = globalThis.fetch;
  try {
    const entries = [
      { kind: 'track', id: 3 },
      { kind: 'track', id: 1 },
      { kind: 'track', id: 3 },
    ];
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({ kind: 'playlist', title: 'List', track_count: 3, tracks: entries }),
      );
    const result = await resolveCollection(
      'https://soundcloud.com/a/sets/list',
      'id',
      new AbortController().signal,
    );
    assert.equal(result.playlist.title, 'List');
    assert.deepEqual(
      result.tracks.map((t) => t.id),
      [3, 1, 3],
    );
    await assert.rejects(
      resolveTrack('https://soundcloud.com/a/sets/list', 'id', new AbortController().signal),
      /отдельный трек/,
    );
  } finally {
    globalThis.fetch = saved;
  }
});
test('empty and partial playlist responses are explicit errors', async () => {
  const saved = globalThis.fetch;
  try {
    for (const entity of [
      { kind: 'playlist', tracks: [] },
      { kind: 'playlist', track_count: 5, tracks: [{ id: 1 }] },
    ]) {
      globalThis.fetch = async () => new Response(JSON.stringify(entity));
      await assert.rejects(
        resolveCollection('https://soundcloud.com/a/sets/list', 'id', new AbortController().signal),
        /пуст|неполный/,
      );
    }
  } finally {
    globalThis.fetch = saved;
  }
});
test('playlist stubs are hydrated by id with secret token; missing tracks fail individually', async () => {
  const saved = globalThis.fetch,
    called = [];
  try {
    const track = {
      kind: 'track',
      id: 42,
      media: {
        transcodings: [
          {
            url: 'https://api-v2.soundcloud.com/media',
            preset: 'mp3_128k',
            format: { protocol: 'progressive' },
          },
        ],
      },
    };
    globalThis.fetch = async (url) => {
      called.push(new URL(url));
      return new Response(JSON.stringify(track));
    };
    const result = await loadPlaylistTrack(
      { id: 42 },
      'client',
      new AbortController().signal,
      's-test',
    );
    assert.equal(result.track.id, 42);
    assert.equal(called[0].pathname, '/tracks/42');
    assert.equal(called[0].searchParams.get('secret_token'), 's-test');
    assert.equal(called[0].searchParams.get('client_id'), 'client');
    await assert.rejects(loadPlaylistTrack({}, 'client', new AbortController().signal), /удалён/);
    await loadPlaylistTrack(track, 'client', new AbortController().signal);
    assert.equal(called.length, 1);
  } finally {
    globalThis.fetch = saved;
  }
});
