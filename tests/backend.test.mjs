import test from 'node:test';
import assert from 'node:assert/strict';
import { call, ready } from '../extension/runtime/bridge.js';
import { fetchAudio, request } from '../extension/api/core.js';
import { writeTrack } from '../extension/api/files.js';
import { tagMP3 } from '../extension/api/files.js';
await ready;

const signal = () => new AbortController().signal;
const media = { url: 'https://api-v2.soundcloud.com/media', preset: 'mp3_128k', format: { protocol: 'hls' } };

test('порядок фрагментов сохраняется при разной скорости сети', async t => {
  let active = 0, peak = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    const path = new URL(url).pathname;
    if (path === '/media') return Response.json({ url: 'https://a.sndcdn.com/list' });
    if (path === '/list') return new Response('#EXTM3U\n1\n2\n3\n4\n#EXT-X-ENDLIST');
    active++;
    peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, path === '/1' ? 45 : 1));
    active--;
    return new Response(path.slice(1));
  });
  const result = await fetchAudio(media, 'test', null, signal(), () => {});
  assert.equal(await result.blob.text(), '1234');
  assert.equal(peak, 3);
});

test('сервер не должен подменять диапазон полным файлом', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    const path = new URL(url).pathname;
    if (path === '/media') return Response.json({url: 'https://a.sndcdn.com/list'});
    if (path === '/list') return new Response('#EXTM3U\n#EXT-X-BYTERANGE:1@0\na\n#EXT-X-ENDLIST');
    return new Response('123');
  });
  await assert.rejects(fetchAudio(media, 'test', null, signal(), () => {}), /диапазон/);
});

test('отмена во время задержки останавливает повторный запрос', async t => {
  const controller = new AbortController();
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    setTimeout(() => controller.abort(), 20);
    return new Response(null, {status: 503});
  });
  await assert.rejects(request('https://a.sndcdn.com/list', {signal: controller.signal}), {name:'AbortError'});
  assert.equal(fetch.mock.callCount(), 1);
});

test('ошибка 404 возвращается сразу вместе со статусом', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, {status:404}));
  await assert.rejects(request('https://a.sndcdn.com/list'), {status:404});
  assert.equal(fetch.mock.callCount(), 1);
});

test('неудачная запись удаляет только новый файл', async () => {
  const removed = [];
  const folder = {
    async getFileHandle(name, options) {
      if (name === 'test.mp3') return {};
      if (!options?.create) throw new DOMException('missing','NotFoundError');
      return { createWritable: async () => ({
        async write() { throw new Error('disk full'); },
        async abort() {},
      }) };
    },
    async removeEntry(name) { removed.push(name); },
  };
  await assert.rejects(writeTrack(folder, 'test.mp3', new Blob(['a']), signal()), /disk full/);
  assert.deepEqual(removed, ['test (1).mp3']);
});

test('повторная запись ID3 заменяет старый заголовок', async () => {
  const first = await tagMP3(new Blob(['payload']), {title:'старый'});
  const second = await tagMP3(first, {title:'новый'});
  const bytes = Buffer.from(await second.arrayBuffer());
  assert.equal(bytes.indexOf('ID3', 3), -1);
  assert.ok(bytes.includes(Buffer.from('новый','utf16le')));
  assert.equal(bytes.subarray(-7).toString(), 'payload');
});

test('после первых записанных байтов Rutube не меняет зеркало', async t => {
  const fetch = t.mock.method(globalThis,'fetch',async () => new Response('#EXTM3U\n#EXT-X-ENDLIST'));
  const sources = ['a','b'].map(key => ({url:'https://bl.rutube.ru/'+key}));
  const adapter = {
    diskTarget: () => ({ bytes: () => 1, failure: () => null }),
    async convert() { throw new Error('network'); },
  };
  await assert.rejects(call('saveRutube',{sources},'test',{},signal(),()=>{},adapter), /network/);
  assert.equal(fetch.mock.callCount(), 1);
});

test('видеопоток с неверным Content-Range отклоняется', async t => {
  t.mock.method(globalThis,'fetch',async () => new Response('x',{
    status:206, headers:{'content-range':'bytes 1-1/2'},
  }));
  const track = {url:'https://a.googlevideo.com/v', content_length:2};
  await assert.rejects(call('range',track,0,0), /диапазон/);
});

test('воркер проверяет видео, получает четыре байта и возвращает Blob', async t => {
  const events = [];
  const id = '12345678901';
  const video = {
    url:'https://a.googlevideo.com/v', contentLength:'4', mimeType:'video/mp4',
    height:360, audioQuality:'medium',
  };
  const response = {
    videoDetails:{ videoId:id, title:'Test' }, playabilityStatus:{status:'OK'},
    streamingData:{formats:[video]},
  };
  const adapter = { send: event => events.push(event) };
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    const [start,end] = options.headers.Range.slice(6).split('-').map(Number);
    return new Response('test'.slice(start,end+1),{status:206,headers:{'content-range':'bytes '+start+'-'+end+'/4'}});
  });
  await call('youtube',{type:'watch',url:'https://youtu.be/'+id,response},adapter);
  assert.equal(events.at(-1).choices[0].height,360);
  await call('youtube',{type:'download',key:'0'},adapter);
  assert.equal(await events.at(-1).blob.text(),'test');
});

test('отмена записи M4A завершает воркер', async t => {
  const controller = new AbortController();
  let stopped = 0;
  const previous = globalThis.Worker;
  globalThis.Worker = class {
    postMessage() { queueMicrotask(() => controller.abort()); }
    terminate() { stopped++; }
  };
  t.after(() => { globalThis.Worker = previous; });
  await assert.rejects(call('tagM4A', new Blob(['test']), {}, controller.signal), { name: 'AbortError' });
  assert.equal(stopped, 1);
});

test('выделенный кодировщик получает оба канала и отдаёт Blob', async t => {
  const progress = [];
  const previous = [globalThis.Worker, globalThis.OfflineAudioContext];
  globalThis.OfflineAudioContext = class {
    async decodeAudioData() {
      return { sampleRate: 44100, numberOfChannels: 2, getChannelData: () => new Float32Array(20) };
    }
  };
  globalThis.Worker = class {
    postMessage({left,right}, transfer) {
      assert.equal(left.length,20);
      assert.equal(right.length,20);
      assert.equal(transfer.length,2);
      queueMicrotask(() => {
        this.onmessage({data:{percent:42}});
        this.onmessage({data:{done:true,chunks:[new Uint8Array([1,2,3])]}});
      });
    }
    terminate() {}
  };
  t.after(() => { [globalThis.Worker, globalThis.OfflineAudioContext] = previous; });
  const result = await call('convertMP3',new Blob(['test']),signal(), n => progress.push(n));
  assert.equal(result.size,3);
  assert.equal(result.type,'audio/mpeg');
  assert.deepEqual(progress,[42]);
});

test('отмена сохранения видео после диалога Chrome отменяет правильную загрузку', async t => {
  const previous = globalThis.chrome;
  const cancelled = [];
  globalThis.chrome = {
    runtime: { id: 'test' },
    downloads: {
      async download(options) {
        assert.equal(options.filename, 'SoundDrop/YouTube/Пример — 720p.mp4');
        return 0;
      },
      async cancel(id) { cancelled.push(id); },
    },
  };
  t.after(() => { globalThis.chrome = previous; });
  const result = await call('saveVideo', {title:'Пример', height:720, ext:'mp4'},
    'blob:chrome-extension://test/local', () => false);
  assert.equal(result, null);
  assert.deepEqual(cancelled, [0]);
});

test('незавершённый файл Rutube откатывается при ошибке записи', async () => {
  let aborted = 0;
  const handle = { async createWritable() { return { async abort() { aborted++; } }; } };
  await assert.rejects(call('videoFile', handle, {sources:[]}, 'video', signal(), () => {}, {}), /Rutube/);
  assert.equal(aborted, 1);
});
