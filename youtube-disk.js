import { MAX_MEDIA_BYTES } from './youtube-core.js';

const blockSize = 4 * 1024 * 1024;

// readRange использует включительную правую границу HTTP. У Mediabunny она исключительная.
function openInput(media, format, readRange) {
  const source = new media.StreamSource({
    getSize: () => Number(format.content_length),
    maxCacheSize: 8 * 1024 * 1024,
    prefetchProfile: 'network',
    read(start, end) {
      return new ReadableStream({
        async pull(controller) {
          const next = Math.min(start + blockSize, end);
          controller.enqueue(await readRange(format, start, next - 1));
          start = next;
          if (start === end) controller.close();
        },
      });
    },
  });
  return new media.Input({ formats: media.ALL_FORMATS, source });
}

async function copyPackets(media, track, output, duration, name) {
  let end = 0;
  const packets = new media.EncodedPacketSink(track);
  let metadata = { decoderConfig: await track.getDecoderConfig() };
  for await (const packet of packets.packets()) {
    if (duration && packet.timestamp > end + 0.5)
      throw Error(name + ' — пропуск с ' + end.toFixed(2) + ' до ' + packet.timestamp.toFixed(2));
    end = Math.max(end, packet.timestamp + packet.duration);
    await output.add(packet, metadata);
    metadata = undefined;
  }
  if (duration && Math.abs(end - duration) > 1)
    throw Error(name + ' — получено ' + end.toFixed(2) + ' из ' + duration.toFixed(2) + ' с.');
  output.close();
}

export async function streamVideo({ video, audio, height, duration }, readRange, write) {
  const size = Number(video.content_length);
  if (size + Number(audio?.content_length || 0) > MAX_MEDIA_BYTES)
    throw new Error('Лимит YouTube — 3 ГБ.');
  if (!audio) {
    for (let start = 0; start < size; start += blockSize)
      await write(await readRange(video, start, Math.min(start + blockSize, size) - 1));
    return;
  }

  // Две дорожки собираем без перекодирования. Фрагменты MP4 можно сразу писать на диск.
  const media = await import('./vendor/mediabunny/mediabunny.min.mjs');
  const picture = openInput(media, video, readRange);
  const sound = openInput(media, audio, readRange);
  try {
    const v = await picture.getPrimaryVideoTrack();
    const a = await sound.getPrimaryAudioTrack();
    if (!v || !a) throw new Error('В потоке отсутствует видео или звук.');
    if (height && (await v.getDisplayHeight()) !== height) throw Error('Плеер изменил разрешение.');
    const output = new media.Output({
      format: new media.Mp4OutputFormat({ fastStart: 'fragmented' }),
      target: new media.AppendOnlyStreamTarget(new WritableStream({ write }), {
        chunked: true,
        chunkSize: 1024 * 1024,
      }),
    });
    const videoPackets = new media.EncodedVideoPacketSource(await v.getCodec());
    const audioPackets = new media.EncodedAudioPacketSource(await a.getCodec());
    output.addVideoTrack(videoPackets);
    output.addAudioTrack(audioPackets);
    await output.start();
    await Promise.all([
      copyPackets(media, v, videoPackets, duration, 'Видео'),
      copyPackets(media, a, audioPackets, duration, 'Звук'),
    ]);
    await output.finalize();
  } finally {
    picture.dispose();
    sound.dispose();
  }
}
