import { call, ready } from '../runtime/bridge.js';
await ready;

const limits = call('limits');
export const MAX_MEDIA_BYTES = limits.video;
export const MEMORY_THRESHOLD = limits.memory;
export const youtubeId = raw => call('youtubeId', raw);
export const youtubeURL = raw => 'https://www.youtube.com/watch?v=' + youtubeId(raw);
export const trustedYoutubeURL = (raw, mediaOnly = false) =>
  call('trusted', mediaOnly ? 'video' : 'youtube', String(raw), undefined);
export const qualityOptions = formats => call('qualities', formats);
export const qualityMenu = (choices, heights, canPlayHD = false) =>
  call('menu', choices, Array.from(heights), canPlayHD);

export const watchFormats = (response, id) => call('watchFormats', response, id);
export const resolveQualities = formats => call('resolveQualities', formats);
