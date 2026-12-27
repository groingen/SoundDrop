import { call, ready } from '../runtime/bridge.js';

export async function loadFFmpeg() {
  await ready;
  const { default: create } = await import('../../vendor/ffmpeg/ffmpeg-core.js');
  const response = await fetch(new URL('../../vendor/ffmpeg/ffmpeg-core.wasm', import.meta.url));
  return create({ wasmBinary: new Uint8Array(await response.arrayBuffer()) });
}

export async function combineStreams(video, audio) {
  return call('ffmpeg', await loadFFmpeg(), 'mux', video, audio);
}
