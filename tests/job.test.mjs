import test from 'node:test';
import assert from 'node:assert/strict';
import { runJob } from '../extension/api/queue.js';
import { overallPercent } from '../extension/api/queue.js';

test('половина второго трека из трёх даёт 50% всей очереди', () => {
  assert.equal(overallPercent(1, 3, 50), 50);
  assert.equal(overallPercent(0, 4, 0), 0);
  assert.equal(overallPercent(3, 4, 100), 100);
});

test('преобразование, теги и запись в папку выполняются по порядку без Chrome', async () => {
  const actions = [];
  const states = [];
  const folder = { name: 'Моя музыка' };
  const track = { title: 'Пример', user: { username: 'Автор' } };
  const original = new Blob(['source']);
  const converted = new Blob(['converted']);
  const tagged = new Blob(['tagged']);
  const services = {
    notify: (state) => states.push(state),
    writableFolder: async () => folder,
    openCollection: async () => ({ tracks: [track], playlist: { title: 'Альбом' } }),
    readTrack: async () => ({
      track,
      readAudio: async (report) => {
        report(100);
        return { blob: original, ext: 'm4a' };
      },
    }),
    convertToMP3: async (blob) => {
      assert.equal(blob, original);
      actions.push('convert');
      return converted;
    },
    tagMP3: async (blob, tags) => {
      assert.equal(blob, converted);
      assert.equal(tags.track, '1/1');
      actions.push('tags');
      return tagged;
    },
    writeTrack: async (root, path, blob) => {
      assert.equal(root, folder);
      assert.equal(blob, tagged);
      assert.equal(path, 'Альбом/01. Автор — Пример.mp3');
      actions.push('save');
    },
  };
  await runJob({ format: 'mp3' }, new AbortController().signal, services);
  assert.deepEqual(actions, ['convert', 'tags', 'save']);
  assert.equal(states.at(-1).phase, 'done');
  assert.equal(states.at(-1).saved, 1);
  assert.equal(states[0].saved, 0);
});

test('отмена во время преобразования останавливает очередь до сохранения', async () => {
  const controller = new AbortController();
  const track = { title: 'Test' };
  let reads = 0;
  let saves = 0;
  let last;
  await runJob({ format: 'mp3' }, controller.signal, {
    notify: (state) => {
      last = state;
    },
    openCollection: async () => ({ tracks: [track, track], playlist: { title: 'List' } }),
    writableFolder: async () => null,
    readTrack: async () => {
      reads++;
      return { track, readAudio: async () => ({ blob: new Blob(), ext: 'm4a' }) };
    },
    convertToMP3: async () => {
      controller.abort();
      return new Blob();
    },
    save: async () => {
      saves++;
    },
  });
  assert.equal(last.phase, 'cancelled');
  assert.equal(reads, 1);
  assert.equal(saves, 0);
});
