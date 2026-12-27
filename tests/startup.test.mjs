import test from 'node:test';
import assert from 'node:assert/strict';

test('первое сообщение ждёт запуска Go, обработчики уже зарегистрированы', { timeout: 5000 }, async t => {
  const handlers = [];
  const event = { addListener() {} };
  globalThis.chrome = {
    runtime: {
      id: 'local',
      onStartup: event,
      onMessage: { addListener(fn) { handlers.push(fn); } },
    },
    downloads: { onChanged: event, onDeterminingFilename: event },
    storage: { local: { get: async () => ({}) } },
  };
  t.after(() => delete globalThis.chrome);
  const original = WebAssembly.instantiate;
  let start;
  const waiting = new Promise(resolve => { start = resolve; });
  t.mock.method(WebAssembly, 'instantiate', async (...args) => {
    await waiting;
    return original(...args);
  });
  await import('../extension/background.js');
  await import('../extension/workers/offscreen.js');
  assert.equal(handlers.length, 2);
  assert.equal(globalThis.soundDrop, undefined);
  const response = new Promise(resolve => {
    assert.equal(handlers[0]({type:'SYNC'}, {id:'local'}, resolve), true);
  });
  start();
  assert.deepEqual(await response, {ok:true});
  assert.equal(globalThis.soundDrop.name('а/б', ''), 'а б');
});
