import { call, ready } from '../runtime/bridge.js';
import { combineStreams } from '../browser/mux.js';
import { Innertube } from '../../vendor/youtube/browser.js';

const pending = new Map();
let sequence = 0;

// Сопоставляем ответы страницы с вызовами воркера. Содержимое команд задаёт Go.
const adapter = {
  send: message => postMessage(message),
  request(message) {
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      pending.set(id, { resolve, reject });
      postMessage({ ...message, id });
    });
  },
  async info(id) {
    const client = await Innertube.create({
      retrieve_player: false,
      generate_session_locally: false,
      lang: 'en',
      location: 'US',
      fetch: (input, init) => call('youtubeFetch', input, init),
    });
    return client.getBasicInfo(id, { client: 'VISIONOS' });
  },
  async stream(choice, write) {
    const { streamVideo } = await import('../browser/youtube-disk.js');
    return streamVideo(choice, (...args) => call('range', ...args), write);
  },
  combine: combineStreams,
};

self.onmessage = async ({ data }) => {
  if (data.type === 'proxy-result') {
    const job = pending.get(data.id);
    pending.delete(data.id);
    if (job) data.error ? job.reject(new Error(data.error)) : job.resolve(data);
    return;
  }
  try {
    await ready;
    await call('youtube', data, adapter);
  } catch (error) {
    postMessage({ type: 'error', message: error.message });
  }
};
