import { streamVideo } from './youtube-disk.js';
import { combineStreams } from './browser/mux.js';
import { Innertube } from './vendor/youtube/browser.js';
import {
  watchFormats,
  qualityMenu,
  youtubeId,
  trustedYoutubeURL,
  resolveQualities,
  MAX_MEDIA_BYTES,
  MEMORY_THRESHOLD,
} from './youtube-core.js';
let choices = [],
  info,
  client,
  currentVideoId;
const send = (type, data = {}) => postMessage({ type, ...data });
const pending = new Map();
let sequence = 0;

function viaYoutubePage(request, videoId) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    send('proxy', { id, videoId, ...request });
  });
}

async function ytFetch(input, init) {
  trustedYoutubeURL(typeof input === 'string' || input instanceof URL ? String(input) : input.url);
  const request = new Request(input, init);
  const fallback = request.url.includes('/youtubei/v1/player')
    ? await request.clone().text()
    : null;
  let r = await fetch(request, { credentials: 'omit', signal: AbortSignal.timeout(45000) });
  if (r.status === 403 && new URL(request.url).pathname === '/youtubei/v1/player') {
    const body = fallback;
    const videoId = JSON.parse(body).videoId;
    if (!/^[A-Za-z0-9_-]{11}$/.test(videoId || ''))
      throw new Error('YouTube вернул неверные данные видео.');
    const answer = await viaYoutubePage(
      { body, headers: Object.fromEntries(request.headers) },
      videoId,
    );
    r = new Response(answer.body, {
      status: answer.status,
      headers: { 'content-type': 'application/json' },
    });
  }
  trustedYoutubeURL(r.url || request.url);
  return r;
}

async function analyze(url, response) {
  const id = (currentVideoId = youtubeId(url));
  send('status', { message: 'Получаю доступные качества YouTube…', percent: 0 });
  client = await Innertube.create({
    retrieve_player: false,
    generate_session_locally: false,
    lang: 'en',
    location: 'US',
    fetch: ytFetch,
  });
  info = await client.getBasicInfo(id, { client: 'VISIONOS' });
  if (info.basic_info?.is_live || info.basic_info?.is_upcoming)
    throw new Error('Прямые эфиры пока не поддерживаются.');
  const status = info.playability_status;
  if (
    status?.status === 'LOGIN_REQUIRED' ||
    /confirm you.re not a bot/i.test(status?.reason || '')
  ) {
    if (response) return analyzeWatch({ url, response });
    return send('verify', {
      message:
        'YouTube просит подтвердить вход. Открой ролик, пройди проверку и вернись сюда. Оставь вкладку ролика открытой.',
    });
  }
  if (status?.status !== 'OK') throw new Error(status?.reason || 'Видео недоступно.');
  choices = await resolveQualities([
    ...watchFormats(response, id),
    ...(info.streaming_data?.formats || []),
    ...(info.streaming_data?.adaptive_formats || []),
  ]);
  publishChoices(response, info.streaming_data?.adaptive_formats);
}

async function analyzeWatch({ url, response }) {
  currentVideoId = youtubeId(url);
  if (!response)
    return send('verify', {
      message: 'Открой этот ролик на YouTube, дождись появления плеера и повтори проверку.',
    });
  choices = await resolveQualities(watchFormats(response, currentVideoId));
  info = { basic_info: { title: response.videoDetails?.title } };
  publishChoices(response);
}

function publishChoices(response, adaptive = []) {
  const heights = [
    ...(response?.playerHeights || []),
    ...adaptive.map((f) => Number(f.quality_label?.match(/^(\d+)p/)?.[1] || f.height)),
  ];
  const menu = qualityMenu(choices, heights, response?.canPlayHD);
  if (!menu.some((row) => !row.playerOnly))
    throw new Error('YouTube не предоставил прямые потоки со звуком для этого ролика.');
  send('qualities', {
    videoId: currentVideoId,
    title: info.basic_info?.title || 'YouTube',
    choices: menu,
  });
}

async function readRange(format, start, end) {
  const url = trustedYoutubeURL(format.url, true);
  const size = Number(format.content_length);
  let data;
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await fetch(url, {
      headers: { Range: `bytes=${start}-${end}` },
      credentials: 'omit',
      signal: AbortSignal.timeout(60000),
    });
    trustedYoutubeURL(r.url, true);
    if (r.status === 403) {
      const chunks = [];
      for (let offset = start; offset <= end; offset += 1048576) {
        const last = Math.min(end, offset + 1048575);
        const answer = await viaYoutubePage(
          { mediaURL: url, range: `bytes=${offset}-${last}` },
          currentVideoId,
        );
        if (answer.status !== 206)
          throw new Error(
            'YouTube отклонил фрагмент видео (код ' +
              answer.status +
              '). Попробуй другое качество.',
          );
        const binary = atob(answer.data),
          part = new Uint8Array(binary.length);
        for (let j = 0; j < binary.length; j++) part[j] = binary.charCodeAt(j);
        if (part.length !== last - offset + 1)
          throw new Error('Фрагмент видео получен не полностью.');
        chunks.push(part);
      }
      data = new Uint8Array(end - start + 1);
      let cursor = 0;
      for (const part of chunks) {
        data.set(part, cursor);
        cursor += part.length;
      }
      break;
    }
    if ([401, 410].includes(r.status))
      throw new Error('Ссылка на видео устарела. Нажми «Проверить ссылку» заново.');
    if (!r.ok) {
      if (attempt < 2 && r.status >= 500) continue;
      throw new Error(`YouTube вернул ошибку ${r.status}.`);
    }
    const range = r.headers.get('content-range');
    if (r.status !== 206 || (range && range !== `bytes ${start}-${end}/${size}`))
      throw new Error('Сервер вернул неполный или неожиданный фрагмент видео.');
    data = new Uint8Array(await r.arrayBuffer());
    if (data.length !== end - start + 1)
      throw new Error('Загрузка фрагмента прервалась. Попробуй ещё раз.');
    break;
  }
  return data;
}

async function media(format, base, span) {
  const size = Number(format.content_length);
  if (!Number.isSafeInteger(size) || size <= 0)
    throw new Error('YouTube не сообщил размер потока. Этот формат пока не поддерживается.');
  if (size > MAX_MEDIA_BYTES)
    throw new Error('Видео слишком большое. Выбери качество ниже (лимит 3 ГБ).');
  const bytes = new Uint8Array(size),
    chunkSize = 4 * 1024 * 1024;
  for (let start = 0; start < size; start += chunkSize) {
    const end = Math.min(size - 1, start + chunkSize - 1);
    const data = await readRange(format, start, end);
    bytes.set(data, start);
    send('status', {
      message: 'Скачиваю видео и звук…',
      percent: Math.round(base + ((end + 1) / size) * span),
    });
  }
  return bytes;
}

async function checkCompleteStream(format) {
  const size = Number(format.content_length),
    url = trustedYoutubeURL(format.url, true);
  for (const start of [...new Set([0, Math.floor(size / 2), Math.max(0, size - 1024)])]) {
    const end = Math.min(size - 1, start + 1023);
    const r = await fetch(url, {
      headers: { Range: `bytes=${start}-${end}` },
      credentials: 'omit',
      signal: AbortSignal.timeout(30000),
    });
    trustedYoutubeURL(r.url, true);
    if (r.status === 403) {
      const answer = await viaYoutubePage(
        { mediaURL: url, range: `bytes=${start}-${end}` },
        currentVideoId,
      );
      if (answer.status !== 206 || !answer.data || atob(answer.data).length !== end - start + 1)
        throw new Error(
          'YouTube не разрешает скачать этот поток целиком. Попробуй другое качество; повтор той же ссылки не устранит ограничение.',
        );
    } else if (r.status !== 206 || (await r.arrayBuffer()).byteLength !== end - start + 1)
      throw new Error('Не удалось проверить полный видеопоток. Попробуй позже.');
  }
}

async function download(key) {
  const choice = choices.find((x) => x.key === key);
  if (!choice) throw new Error('Сначала проверь ссылку и выбери качество.');
  const total = Number(choice.video.content_length) + Number(choice.audio?.content_length || 0);
  if (!Number.isFinite(total) || total > MAX_MEDIA_BYTES)
    throw new Error('Для сборки в браузере выбери видео размером до 3 ГБ.');
  send('status', { message: 'Проверяю начало, середину и конец видео и звука…', percent: 0 });
  await checkCompleteStream(choice.video);
  if (choice.audio) await checkCompleteStream(choice.audio);
  if (total > MEMORY_THRESHOLD) {
    let written = 0;
    await streamVideo(choice, readRange, async (chunk) => {
      // Ждём подтверждения записи, чтобы очередь сообщений не росла вместе с файлом.
      await new Promise((resolve, reject) => {
        const id = ++sequence;
        pending.set(id, { resolve, reject });
        send('write', { chunk, id });
      });
      written += chunk.byteLength;
      send('status', {
        message: 'Сохраняю видео на диск…',
        percent: Math.min(99, Math.floor((written * 100) / total)),
      });
    });
    send('saved');
    return;
  }
  const video = await media(choice.video, 0, choice.audio ? 70 : 95);
  let out = video,
    ext = choice.ext;
  if (choice.audio) {
    const audio = await media(choice.audio, 70, 20);
    send('status', { message: 'Объединяю видео со звуком в браузере…', percent: 92 });
    out = await combineStreams(video, audio);
    ext = 'mp4';
  }
  const blob = new Blob([out], { type: ext === 'mp4' ? 'video/mp4' : 'video/webm' });
  send('file', { blob, title: info.basic_info?.title || 'YouTube', height: choice.height, ext });
}
let busy = false;
onmessage = async ({ data }) => {
  if (data.type === 'proxy-result') {
    const job = pending.get(data.id);
    if (job) {
      pending.delete(data.id);
      data.error ? job.reject(new Error(data.error)) : job.resolve(data);
    }
    return;
  }
  if (busy) return;
  busy = true;
  try {
    if (data.type === 'analyze') await analyze(data.url, data.response);
    else if (data.type === 'watch') await analyzeWatch(data);
    else if (data.type === 'download') await download(data.key);
  } catch (e) {
    console.error('SoundDrop YouTube:', e);
    send('error', { message: e.message || 'Не удалось получить видео.' });
  } finally {
    busy = false;
  }
};
