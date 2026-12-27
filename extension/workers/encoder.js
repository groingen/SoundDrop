importScripts('../../vendor/lame.min.js');

self.onmessage = async ({ data }) => {
  try {
    const { call, ready } = await import('../runtime/bridge.js');
    await ready;
    const chunks = call('encode', data, lamejs.Mp3Encoder, percent => postMessage({ percent }));
    postMessage({ done: true, chunks }, chunks.map(chunk => chunk.buffer));
  } catch (error) {
    postMessage({ error: 'Ошибка преобразования MP3: ' + error.message });
  }
};
