// lamejs 1.2.1 is bundled locally and left unmodified. See vendor/LICENSE.lamejs.
importScripts('vendor/lame.min.js');
const FRAME_SIZE = 1152;

// Web Audio отдаёт дробные значения от −1 до 1. Кодировщику нужен знаковый PCM16.
function toPCM(channel, start) {
  const count = Math.min(FRAME_SIZE, channel.length - start);
  const samples = new Int16Array(count);
  for (let offset = 0; offset < count; offset++) {
    const sample = Math.max(-1, Math.min(1, channel[start + offset]));
    samples[offset] = Math.round(sample * (sample < 0 ? 32768 : 32767));
  }
  return samples;
}

self.onmessage = ({ data }) => {
  try {
    const { left, right, sampleRate } = data;
    const mp3 = new lamejs.Mp3Encoder(right ? 2 : 1, sampleRate, 192);
    const chunks = [];
    let last = -1;
    for (let i = 0; i < left.length; i += FRAME_SIZE) {
      const leftSamples = toPCM(left, i);
      const rightSamples = right ? toPCM(right, i) : null;
      const bytes = rightSamples
        ? mp3.encodeBuffer(leftSamples, rightSamples)
        : mp3.encodeBuffer(leftSamples);
      if (bytes.length) chunks.push(new Uint8Array(bytes));
      const percent = Math.floor((i / left.length) * 100);
      if (percent !== last) {
        last = percent;
        self.postMessage({ percent });
      }
    }
    const tail = mp3.flush();
    if (tail.length) chunks.push(new Uint8Array(tail));
    self.postMessage(
      { done: true, chunks },
      chunks.map((c) => c.buffer),
    );
  } catch (e) {
    self.postMessage({ error: 'Ошибка преобразования MP3: ' + e.message });
  }
};
