function id3TextFrame(id, text) {
  // ID3v2.3 uses UTF-16 with a byte order mark for non-Latin titles.
  const data = new Uint8Array(13 + text.length * 2);
  data.set(new TextEncoder().encode(id));
  const view = new DataView(data.buffer);
  view.setUint32(4, data.length - 10);
  data.set([1, 255, 254], 10);
  for (let i = 0; i < text.length; i++) view.setUint16(13 + i * 2, text.charCodeAt(i), true);
  return data;
}

export async function tagMP3(blob, { title, artist, album, track }) {
  const frames = [
    ['TIT2', title],
    ['TPE1', artist],
    ['TALB', album],
    ['TRCK', track],
  ]
    .filter(([, value]) => value)
    .map(([id, value]) => id3TextFrame(id, String(value).replace(/\0/g, ' ').slice(0, 4096)));
  const header = Uint8Array.of(73, 68, 51, 3, 0, 0, 0, 0, 0, 0);
  const size = frames.reduce((sum, frame) => sum + frame.length, 0);
  for (let i = 0; i < 4; i++) header[9 - i] = (size >> (7 * i)) & 127;

  const existing = new Uint8Array(await blob.slice(0, 10).arrayBuffer());
  let offset = 0;
  if (
    existing.length === 10 &&
    existing[0] === 73 &&
    existing[1] === 68 &&
    existing[2] === 51 &&
    [2, 3, 4].includes(existing[3]) &&
    existing.slice(6).every((byte) => byte < 128)
  ) {
    const oldSize = existing.slice(6).reduce((sum, byte) => sum * 128 + byte, 0);
    const end = 10 + oldSize + (existing[3] === 4 && existing[5] & 16 ? 10 : 0);
    if (end < blob.size) offset = end;
  }
  return new Blob([header, ...frames, blob.slice(offset)], { type: 'audio/mpeg' });
}

export function tagM4A(blob, tags, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const worker = new Worker('audio-metadata-worker.js', { type: 'module' });
    const cleanup = () => {
      worker.terminate();
      signal.removeEventListener('abort', cancel);
    };
    const cancel = () => {
      cleanup();
      reject(signal.reason);
    };
    signal.addEventListener('abort', cancel, { once: true });
    worker.onmessage = ({ data }) => {
      cleanup();
      if (data.blob) resolve(data.blob);
      else reject(new Error(data.error));
    };
    worker.onerror = () => {
      cleanup();
      reject(new Error('Не удалось записать теги M4A.'));
    };
    worker.postMessage({ blob, tags });
  });
}
