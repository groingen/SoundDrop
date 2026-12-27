import { call } from '../runtime/bridge.js';
import { streamVideo } from './youtube-disk.js';

// Runs only in the temporary tab created for this download.
function startPlayer(id, quality, limit) {
  if (new URLSearchParams(location.search).get('v') !== id) return false;
  const player = document.getElementById('movie_player');
  if (
    !player?.getAvailableQualityLevels?.().includes(quality) ||
    player.getVideoData()?.video_id !== id ||
    player.classList.contains('ad-showing')
  )
    return false;
  const state = (window.soundDropMedia = { video: [], audio: [], size: 0 });
  const add = MediaSource.prototype.addSourceBuffer;
  MediaSource.prototype.addSourceBuffer = function (type) {
    const source = add.call(this, type);
    const kind = type.split('/')[0];
    if (kind !== 'video' && kind !== 'audio') return source;
    const append = source.appendBuffer;
    source.appendBuffer = function (data) {
      const result = append.call(this, data);
      if (state.error) return result;
      if (
        player.classList.contains('ad-showing') ||
        player.getVideoData()?.video_id !== id ||
        player.querySelector('video')?.mediaKeys
      ) {
        state.error = 'Плеер переключился на рекламу или защищённое видео.';
        return result;
      }
      const bytes = new Uint8Array(data.buffer || data, data.byteOffset || 0, data.byteLength);
      const init =
        (bytes[0] === 26 && bytes[1] === 69 && bytes[2] === 223 && bytes[3] === 163) ||
        (bytes[4] === 102 && bytes[5] === 116 && bytes[6] === 121 && bytes[7] === 112);
      if (init && state[kind + 'Init']) return result;
      if (init) state[kind + 'Init'] = true;
      state.size += bytes.length;
      if (state.size > limit) state.error = 'Лимит YouTube — 3 ГБ.';
      else state[kind].push(new Blob([bytes]));
      return result;
    };
    return source;
  };
  player.setPlaybackQualityRange(quality, quality);
  player.loadVideoById({ videoId: id, startSeconds: 0.01, suggestedQuality: quality });
  player.setPlaybackQualityRange(quality, quality);

  player.playVideo();
  return true;
}

async function nextBlock(id, quality) {
  const p = document.getElementById('movie_player'),
    v = p?.querySelector('video');
  const state = window.soundDropMedia;
  if (!state || !v || p.getVideoData()?.video_id !== id)
    return { error: 'Вкладка YouTube изменилась.' };
  if (state.error) return { error: state.error };
  p.setPlaybackQualityRange(quality, quality);
  if (!state.started && v.buffered.length) {
    if (v.buffered.start(0) > 0.2)
      return { error: 'Плеер пропустил начало ролика (' + v.buffered.start(0) + ' с).' };
    state.started = true;
  }
  if (!state.started) return { end: 0 };
  let end = 0;
  for (let i = 0; i < v.buffered.length; i++) {
    if (v.buffered.start(i) > v.currentTime + 0.2) break;
    end = v.buffered.end(i);
  }
  const done = !!end && end >= v.duration - 0.1;
  if (done) v.pause();
  else if (end - v.currentTime > 9 && !v.seeking) v.currentTime = end - 3;
  const result = { end, duration: v.duration, done };
  for (const kind of ['video', 'audio']) {
    const parts = state[kind].splice(0);
    if (!parts.length) continue;
    const blob = new Blob(parts);
    const size = 6 * 1024 * 1024;
    if (blob.size > size) {
      state[kind].unshift(blob.slice(size));
      result.done = false;
    }
    const reader = new FileReader();
    result[kind] = await new Promise((resolve, reject) => {
      reader.onload = () => resolve(reader.result.split(',')[1]);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob.slice(0, size));
    });
  }
  return result;
}

// Только эти две функции исполняются в контексте веб-страницы.
export const downloadPlayer = (id, height, signal, progress) =>
  call('player', id, height, signal, progress, {
    startPlayer,
    nextBlock,
    stream: (choice, write) => streamVideo(choice, read, write),
  });

async function read(track, start, end) {
  return new Uint8Array(await track.blob.slice(start, end + 1).arrayBuffer());
}
