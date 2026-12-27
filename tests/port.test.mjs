import test from 'node:test';
import assert from 'node:assert/strict';
import { safeName, parsePlaylist, downloadPath } from '../extension/api/core.js';
import { runJob } from '../extension/api/queue.js';
import { qualityOptions } from '../extension/api/youtube-core.js';

test('граница в 96 байт не обрезает часть эмодзи', () => {
  const title = 'я'.repeat(47);
  assert.equal(safeName(title + '🎧'), title);
  assert.equal(downloadPath('е\u0308', 'CON', 'mp3', 'Список', 2, 100), 'Список/003. ё — _CON.mp3');
});

test('ошибка в одном плейлисте не останавливает модуль', () => {
  const read = line => parsePlaylist('#EXTM3U\n' + line + '\na.mp3\n#EXT-X-ENDLIST', 'https://a.sndcdn.com/');
  assert.throws(() => read('#EXT-X-BYTERANGE:0@1'), /диапазон/);
  assert.throws(() => read('#EXT-X-SESSION-KEY:METHOD=AES-128'), /защищён/);
  assert.equal(read('#EXT-X-BYTERANGE:5@7').parts[0].range, 'bytes=7-11');
});

test('доступный по размеру формат имеет приоритет над кодеком', () => {
  const video = { height: 720, has_video: true, has_audio: true, url: 'https://a.googlevideo.com/v' };
  const mp4 = { ...video, content_length: 3000000001, mime_type: 'video/mp4; codecs="avc1"' };
  const small = { ...video, content_length: 3000000000, mime_type: 'video/webm' };
  assert.equal(qualityOptions([mp4, small])[0].video, small);
});

test('после пропуска и ошибки тегов сохраняется исходный файл под номером 03', async () => {
  const original = new Blob(['fixture']);
  const track = { title: 'Пример', user: { username: 'Автор' } };
  const paths = [];
  let last;
  await runJob({ format: 'm4a' }, new AbortController().signal, {
    notify(state) { last = state; },
    openCollection: async () => ({ playlist: { title: 'Список' }, tracks: [track, null, track] }),
    writableFolder: async () => ({ name: 'Папка' }),
    async readTrack(entry) {
      if (!entry) throw new Error('Нет записи');
      return { track, readAudio: async () => ({ blob: original, ext: 'm4a' }) };
    },
    async tagM4A() { throw new Error('Нет места для тегов'); },
    async writeTrack(folder, path, blob) {
      assert.equal(original, blob);
      paths.push(path);
    },
  });
  assert.equal(last.phase, 'done');
  assert.equal(last.untagged, 2);
  assert.equal(last.failed[0].index, 2);
  assert.deepEqual(paths, ['Список/01. Автор — Пример.m4a', 'Список/03. Автор — Пример.m4a']);
});
