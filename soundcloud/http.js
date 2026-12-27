import { trustedURL } from './links.js';
export class HttpError extends Error {
  constructor(status) {
    const message = {
      401: 'SoundCloud не разрешил доступ к этому треку.',
      403: 'Трек недоступен: ограничение доступа или региона.',
      404: 'Трек не найден. Проверь ссылку.',
      429: 'Слишком много запросов к SoundCloud. Попробуй через несколько минут.',
    }[status];
    super(message || `SoundCloud вернул ошибку ${status}.`);
    this.status = status;
  }
}

export async function request(url, { signal, headers, retries = 2 } = {}) {
  trustedURL(url);
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(30000);
    const controller = new AbortController();
    const stop = () =>
      controller.abort(
        signal?.aborted ? signal.reason : new DOMException('Timeout', 'TimeoutError'),
      );
    signal?.addEventListener('abort', stop, { once: true });
    timeout.addEventListener('abort', stop, { once: true });
    try {
      const response = await fetch(url, {
        signal: controller.signal,
        headers,
        credentials: 'omit',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
      });
      trustedURL(response.url || url);
      if (!response.ok) throw new HttpError(response.status);
      // Consume the body within the timeout, rather than timing only headers.
      const bytes = new Uint8Array(await response.arrayBuffer());
      return {
        bytes,
        text: () => new TextDecoder().decode(bytes),
        json: () => JSON.parse(new TextDecoder().decode(bytes)),
        status: response.status,
        url: response.url || url,
        headers: response.headers,
      };
    } catch (e) {
      if (signal?.aborted) throw signal.reason;
      if (attempt >= retries || (e.status && e.status !== 429 && e.status < 500)) throw e;
      await new Promise((resolve, reject) => {
        const abort = () => {
          clearTimeout(timer);
          reject(signal.reason);
        };
        const timer = setTimeout(
          () => {
            signal?.removeEventListener('abort', abort);
            resolve();
          },
          700 * (attempt + 1),
        );
        signal?.addEventListener('abort', abort, { once: true });
      });
    } finally {
      signal?.removeEventListener('abort', stop);
      timeout.removeEventListener('abort', stop);
    }
  }
}

export function errorMessage(e) {
  if (e?.name === 'AbortError') return 'Загрузка отменена.';
  if (e?.name === 'TimeoutError') return 'SoundCloud долго не отвечает. Попробуй ещё раз.';
  if (e instanceof TypeError)
    return 'Не удалось подключиться к SoundCloud. Проверь интернет и доступность сайта.';
  return e?.message || 'Не удалось скачать трек.';
}
