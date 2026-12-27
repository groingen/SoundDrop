import createFFmpeg from './vendor/ffmpeg/ffmpeg-core.js';

globalThis.onmessage = async ({ data: { blob, tags } }) => {
  try {
    const ffmpeg = await createFFmpeg();
    ffmpeg.FS.writeFile('input.m4a', new Uint8Array(await blob.arrayBuffer()));
    const metadata = Object.entries(tags)
      .filter(([, value]) => value)
      .flatMap(([key, value]) => [
        '-metadata',
        `${key}=${String(value).replace(/\0/g, ' ').slice(0, 4096)}`,
      ]);
    const status = ffmpeg.exec(
      '-i',
      'input.m4a',
      '-map',
      '0:a:0',
      '-c',
      'copy',
      '-map_metadata',
      '-1',
      ...metadata,
      '-movflags',
      '+faststart',
      'tagged.m4a',
    );
    if (status !== 0) throw new Error('Не удалось записать теги M4A.');
    const bytes = ffmpeg.FS.readFile('tagged.m4a');
    postMessage({ blob: new Blob([bytes], { type: 'audio/mp4' }) });
  } catch (error) {
    postMessage({ error: error.message });
  }
};
