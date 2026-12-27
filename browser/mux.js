export async function combineStreams(video, audio) {
  const { default: createFFmpegCore } = await import('../vendor/ffmpeg/ffmpeg-core.js');
  const wasm = await (
    await fetch(new URL('../vendor/ffmpeg/ffmpeg-core.wasm', import.meta.url))
  ).arrayBuffer();
  const ff = await createFFmpegCore({ wasmBinary: new Uint8Array(wasm) });
  ff.FS.writeFile('video', video);
  ff.FS.writeFile('audio', audio);
  const result = ff.exec(
    '-i',
    'video',
    '-i',
    'audio',
    '-map',
    '0:v:0',
    '-map',
    '1:a:0',
    '-c',
    'copy',
    '-movflags',
    '+faststart',
    'out.mp4',
  );
  if (result !== 0) throw new Error('Не удалось объединить этот формат. Выбери другое качество.');
  const resultBytes = ff.FS.readFile('out.mp4');
  for (const name of ['video', 'audio', 'out.mp4']) ff.FS.unlink(name);
  return resultBytes;
}
