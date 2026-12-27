import test from 'node:test';
import assert from 'node:assert/strict';

// Exercise the real service worker, offscreen queue and core network code together.
// Chrome API / SoundCloud doubles model download completion, failures and cancellation.
test('playlist queue integration', async (t) => {
  const original = {
    chrome: globalThis.chrome,
    fetch: globalThis.fetch,
    create: URL.createObjectURL,
    revoke: URL.revokeObjectURL,
  };
  const listeners = [],
    changes = [],
    naming = [],
    blobs = new Map(),
    files = [],
    local = {},
    session = {};
  const extensionId = 'sounddrop-test',
    pendingTimers = new Set();
  let nextId = 0,
    contexts = false,
    fixture,
    events = [],
    delayedTrack = null;
  const clone = (value) => structuredClone(value);
  const storage = (values) => ({
    get: async (keys) =>
      Object.fromEntries(
        (typeof keys === 'string' ? [keys] : keys || Object.keys(values))
          .filter((k) => k in values)
          .map((k) => [k, clone(values[k])]),
      ),
    set: async (patch) => {
      Object.assign(values, clone(patch));
    },
    remove: async (keys) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) delete values[key];
    },
  });
  const chrome = (globalThis.chrome = {
    storage: { local: storage(local), session: storage(session) },
    offscreen: {
      createDocument: async () => {
        contexts = true;
      },
    },
    runtime: {
      id: extensionId,
      getURL: (path) => `chrome-extension://${extensionId}/${path}`,
      getContexts: async () => (contexts ? [{ contextType: 'OFFSCREEN_DOCUMENT' }] : []),
      onStartup: { addListener() {} },
      onMessage: {
        addListener(fn) {
          listeners.push(fn);
        },
      },
      sendMessage(message) {
        return new Promise((resolve, reject) => {
          let handled = false;
          for (const listener of listeners) {
            const result = listener(message, { id: extensionId }, resolve);
            if (
              result === true ||
              (message.target === 'offscreen' && listener === listeners.at(-1))
            ) {
              handled = true;
              break;
            }
          }
          if (!handled) reject(new Error('No receiver'));
        });
      },
    },
    downloads: {
      onChanged: {
        addListener(fn) {
          changes.push(fn);
        },
      },
      onDeterminingFilename: {
        addListener(fn) {
          naming.push(fn);
        },
      },
      async download(options) {
        const id = nextId++,
          blob = blobs.get(options.url);
        assert(blob, 'Blob must stay alive until download completion');
        const suggestion = await new Promise((resolve) =>
          naming[0]({ url: options.url, byExtensionId: extensionId }, resolve),
        );
        assert.equal(suggestion?.filename, options.filename);
        const item = {
          id,
          state: 'in_progress',
          ...options,
          bytes: new Uint8Array(await blob.arrayBuffer()),
        };
        files.push(item);
        const finish = () => {
          item.state = 'complete';
          events.push(`complete:${id}`);
          changes.forEach((fn) => fn({ id, state: { current: 'complete' } }));
        };
        if (fixture.fast) finish();
        else {
          const timer = setTimeout(() => {
            pendingTimers.delete(timer);
            finish();
          }, 15);
          pendingTimers.add(timer);
        }
        return id;
      },
      async search({ id }) {
        return files.filter((x) => x.id === id);
      },
      async cancel(id) {
        const f = files.find((x) => x.id === id);
        if (f?.state === 'in_progress') {
          f.state = 'interrupted';
          f.error = 'USER_CANCELED';
          changes.forEach((fn) =>
            fn({ id, state: { current: 'interrupted' }, error: { current: 'USER_CANCELED' } }),
          );
        }
      },
      async show(id) {
        assert(files.some((f) => f.id === id));
      },
    },
  });
  URL.createObjectURL = (blob) => {
    const url = `blob:chrome-extension://${extensionId}/${Math.random()}`;
    blobs.set(url, blob);
    return url;
  };
  URL.revokeObjectURL = (url) => {
    blobs.delete(url);
  };
  const track = (id) => ({
    kind: 'track',
    id,
    title: id === 1 ? 'Same title' : 'Track ' + id,
    user: { username: 'Artist' },
    duration: 1000,
    media: {
      transcodings: [
        {
          url: `https://api-v2.soundcloud.com/media/${id}`,
          preset: 'mp3_128k',
          format: { protocol: 'progressive' },
        },
      ],
    },
  });
  globalThis.fetch = async (url, options) => {
    const u = new URL(url);
    if (u.pathname === '/') return new Response('client_id:"1234567890abcdef1234567890abcdef"');
    if (u.pathname === '/resolve')
      return Response.json(
        fixture.single
          ? track(1)
          : {
              kind: 'playlist',
              title: fixture.title || 'Тест / подборка',
              track_count: fixture.entries.length,
              tracks: fixture.entries.map((id) => (id === 1 ? track(id) : { id })),
            },
      );
    if (u.pathname.startsWith('/tracks/')) {
      const id = Number(u.pathname.split('/').at(-1));
      events.push(`hydrate:${id}`);
      if (id === fixture.missing) return new Response('missing', { status: 404 });
      return Response.json(track(id));
    }
    if (u.pathname.startsWith('/media/'))
      return Response.json({
        url: `https://audio.sndcdn.com/audio/${u.pathname.split('/').at(-1)}`,
      });
    if (u.pathname.startsWith('/audio/')) {
      const id = Number(u.pathname.split('/').at(-1));
      events.push(`audio:${id}`);
      if (id === fixture.delay)
        await new Promise((resolve, reject) => {
          delayedTrack = resolve;
          options.signal.addEventListener('abort', () => reject(options.signal.reason), {
            once: true,
          });
        });
      return new Response(new Uint8Array([0x49, 0x44, 0x33, id]));
    }
    throw new Error(`Unexpected request: ${url}`);
  };
  const wait = async (condition) => {
    const deadline = Date.now() + 4000;
    while (!condition()) {
      if (Date.now() > deadline) throw new Error('Timed out: ' + JSON.stringify(local.job));
      await new Promise((r) => setTimeout(r, 2));
    }
    await new Promise((r) => setImmediate(r));
  };
  const terminal = () => ['done', 'error', 'cancelled'].includes(local.job?.phase);
  const start = async (config) => {
    fixture = config;
    events = [];
    files.length = 0;
    delete local.job;
    delayedTrack = null;
    const result = await chrome.runtime.sendMessage({
      type: 'START',
      url: config.single ? 'https://soundcloud.com/a/song' : 'https://soundcloud.com/a/sets/list',
      format: 'mp3',
      saveAs: true,
    });
    assert.equal(result.ok, true, JSON.stringify(result));
  };
  try {
    await import('../extension/background.js');
    await import('../extension/workers/offscreen.js');
    await t.test(
      'all tracks, stubs and duplicate entries save sequentially in one folder',
      async () => {
        await start({ entries: [1, 2, 1] });
        await wait(terminal);
        assert.equal(local.job.phase, 'done');
        assert.equal(local.job.saved, 3);
        assert.deepEqual(local.job.failed, []);
        assert.deepEqual(
          files.map((f) => f.filename),
          [
            'SoundDrop/Тест подборка/01. Artist — Same title.mp3',
            'SoundDrop/Тест подборка/02. Artist — Track 2.mp3',
            'SoundDrop/Тест подборка/03. Artist — Same title.mp3',
          ],
        );
        assert(files.every((f) => f.saveAs === false));
        const metadata = Buffer.from(files[0].bytes);
        assert.equal(metadata.subarray(0, 3).toString(), 'ID3');
        for (const field of ['Same title', 'Artist', 'Тест / подборка', '1/3']) {
          assert(metadata.includes(Buffer.from(field, 'utf16le')), field);
        }
        assert(events.indexOf('complete:0') < events.indexOf('audio:2'));
        assert.equal(blobs.size, 0);
        assert.equal(Object.keys(session).length, 0);
      },
    );
    await t.test(
      'completion before download() returns does not lose files or hang the queue',
      async () => {
        await start({ entries: [1, 2], fast: true });
        await wait(terminal);
        assert.equal(local.job.saved, 2);
        assert.equal(local.job.phase, 'done');
        assert.equal(blobs.size, 0);
      },
    );
    await t.test('a missing track is reported and later tracks are still saved', async () => {
      await start({ entries: [1, 99, 2], missing: 99 });
      await wait(terminal);
      assert.equal(local.job.saved, 2);
      assert.equal(local.job.failed[0].index, 2);
      assert.equal(local.job.phase, 'done');
      assert(files[1].filename.includes('/03. '));
      assert.equal(local.job.lastDownloadId, files[1].id);
    });
    await t.test(
      'all unavailable tracks produce an error without pretending a folder exists',
      async () => {
        await start({ entries: [99, 99], missing: 99 });
        await wait(terminal);
        assert.equal(local.job.phase, 'error');
        assert.equal(local.job.saved, 0);
        assert.equal(local.job.failed.length, 2);
        assert.equal(files.length, 0);
      },
    );
    await t.test(
      'cancel retains completed files and prevents later tracks from starting',
      async () => {
        await start({ entries: [1, 2, 3], delay: 2 });
        await wait(() => !!delayedTrack);
        const result = await chrome.runtime.sendMessage({
          type: 'START',
          url: 'https://soundcloud.com/a/sets/other',
          format: 'mp3',
        });
        assert.equal(result.ok, false);
        await chrome.runtime.sendMessage({ type: 'CANCEL' });
        await wait(terminal);
        assert.equal(local.job.phase, 'cancelled');
        assert.equal(local.job.saved, 1);
        assert.equal(files.length, 1);
        assert(!events.includes('audio:3'));
        assert.equal(blobs.size, 0);
      },
    );
    await t.test(
      'a new job after cancellation works and single tracks retain Save As',
      async () => {
        await start({ single: true });
        await wait(terminal);
        assert.equal(local.job.phase, 'done');
        assert.equal(local.job.saved, 1);
        assert.equal(files[0].saveAs, true);
        assert.equal(files[0].filename, 'SoundDrop/Artist — Same title.mp3');
        assert.equal(local.job.isPlaylist, false);
        assert.equal(blobs.size, 0);
      },
    );
  } finally {
    pendingTimers.forEach(clearTimeout);
    globalThis.chrome = original.chrome;
    globalThis.fetch = original.fetch;
    URL.createObjectURL = original.create;
    URL.revokeObjectURL = original.revoke;
  }
});
