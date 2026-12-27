function encode(buffer, signal, progress) {
  return new Promise((resolve, reject) => {
    const worker = new Worker('encoder.js');
    const stop = () => {
      worker.terminate();
      reject(signal.reason);
    };
    signal.addEventListener('abort', stop, { once: true });
    const cleanup = () => {
      signal.removeEventListener('abort', stop);
      worker.terminate();
    };
    worker.onmessage = (e) => {
      if (e.data.error) {
        cleanup();
        reject(new Error(e.data.error));
      } else if (e.data.done) {
        cleanup();
        resolve(new Blob(e.data.chunks, { type: 'audio/mpeg' }));
      } else progress(e.data.percent);
    };
    worker.onerror = () => {
      cleanup();
      reject(new Error('Не удалось запустить преобразование MP3. Попробуй формат M4A.'));
    };
    const left = buffer.getChannelData(0).slice();
    const right = buffer.numberOfChannels > 1 ? buffer.getChannelData(1).slice() : null;
    worker.postMessage(
      { left, right, sampleRate: buffer.sampleRate },
      right ? [left.buffer, right.buffer] : [left.buffer],
    );
  });
}

export async function convertToMP3(blob, signal, progress) {
  const decoder = new OfflineAudioContext(2, 1, 44100);
  let decoded;
  try {
    decoded = await decoder.decodeAudioData(await blob.arrayBuffer());
  } catch {
    throw new Error('Chrome не смог прочитать аудио. Попробуй скачать в M4A.');
  }
  signal.throwIfAborted();
  if (decoded.sampleRate !== 44100) {
    const ctx = new OfflineAudioContext(
      Math.min(2, decoded.numberOfChannels),
      Math.ceil(decoded.duration * 44100),
      44100,
    );
    const source = ctx.createBufferSource();
    source.buffer = decoded;
    source.connect(ctx.destination);
    source.start();
    decoded = await ctx.startRendering();
  }
  signal.throwIfAborted();
  return encode(decoded, signal, progress);
}
