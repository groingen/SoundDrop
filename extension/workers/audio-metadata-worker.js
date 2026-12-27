import { loadFFmpeg } from '../browser/mux.js';
import { call } from '../runtime/bridge.js';

self.onmessage = async ({ data: { blob, tags } }) => {
  try {
    const ff = await loadFFmpeg();
    const bytes = call('ffmpeg', ff, 'tag', new Uint8Array(await blob.arrayBuffer()), tags);
    postMessage({ blob: new Blob([bytes], { type: 'audio/mp4' }) });
  } catch (error) {
    postMessage({ error: error.message });
  }
};
