import { call, ready } from './bridge.js';
await ready;

export const MAX_MEDIA_BYTES = 3_000_000_000;
export const MEMORY_THRESHOLD = 450 * 1024 * 1024;
export const youtubeId = raw => call('youtubeId', raw);
export const youtubeURL = raw => 'https://www.youtube.com/watch?v=' + youtubeId(raw);
export const trustedYoutubeURL = (raw, mediaOnly = false) =>
  call('trusted', mediaOnly ? 'video' : 'youtube', String(raw), undefined);
export const qualityOptions = formats => call('qualities', formats);
export const qualityMenu = (choices, heights, canPlayHD = false) =>
  call('menu', choices, Array.from(heights), canPlayHD);

// При повторной проверке берём только открытые дорожки, доступные в плеере.
export function watchFormats(response, id) {
  const details = response?.videoDetails;
  if (
    response?.playabilityStatus?.status !== 'OK' ||
    details?.videoId !== id ||
    details.isLive ||
    details.isUpcoming ||
    details.isPrivate
  )
    return [];
  const streams = response.streamingData;
  const formats = [];
  for (const f of [...(streams?.formats || []), ...(streams?.adaptiveFormats || [])]) {
    if (!f.url || f.drmFamilies?.length || f.drmTrackType || f.type === 'FORMAT_STREAM_TYPE_OTF')
      continue;
    try {
      trustedYoutubeURL(f.url, true);
    } catch {
      continue;
    }
    formats.push({
      url: f.url,
      content_length: f.contentLength,
      mime_type: f.mimeType,
      height: f.height,
      quality_label: f.qualityLabel,
      bitrate: f.bitrate,
      fps: f.fps,
      has_video: f.mimeType?.startsWith('video/'),
      has_audio: f.mimeType?.startsWith('audio/') || !!f.audioQuality || !!f.audioChannels,
      is_drc: f.isDrc,
      is_original: f.audioTrack?.audioIsDefault,
    });
  }
  return formats;
}

// У некоторых прямых потоков длина есть только в URL или в заголовках HTTP.
export async function resolveQualities(formats) {
  const available = [];
  const missing = [];
  for (const f of formats) {
    if (!f.url || f.drm_families?.length || f.drm_track_type || f.is_type_otf) continue;
    let url;
    try {
      url = trustedYoutubeURL(f.url, true);
    } catch {
      continue;
    }
    const length = Number(f.content_length) || Number(new URL(url).searchParams.get('clen'));
    if (length > 0) available.push({ ...f, content_length: length });
    else missing.push(f);
  }
  async function checkLengths() {
    while (missing.length) {
      const format = missing.pop();
      try {
        const response = await fetch(format.url, {
          method: 'HEAD',
          credentials: 'omit',
          redirect: 'error',
          signal: AbortSignal.timeout(4000),
        });
        let size = Number(response.headers.get('content-length'));
        if (response.status === 405 || (response.status === 200 && !size)) {
          const probe = await fetch(format.url, {
            headers: { Range: 'bytes=0-0' },
            credentials: 'omit',
            redirect: 'error',
            signal: AbortSignal.timeout(4000),
          });
          await probe.body?.cancel();
          if (probe.status !== 206) continue;
          size = Number(probe.headers.get('content-range')?.match(/^bytes 0-0\/(\d+)$/i)?.[1]);
        } else if (response.status !== 200) continue;
        if (Number.isSafeInteger(size) && size > 0)
          available.push({ ...format, content_length: size });
      } catch {
        // Если размер не подтверждён, не обещаем загрузку в пределах 3 ГБ.
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, missing.length) }, checkLengths));
  return qualityOptions(available);
}

