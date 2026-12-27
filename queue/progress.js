import { call, ready } from '../bridge.js';
await ready;
export const overallPercent = (index, total, percent) => call('percent', index, total, percent);

// Сообщения о прогрессе могут поступать быстрее, чем Chrome сохраняет их.
// Отправляем снимки по порядку, чтобы старый процент не затёр новый статус.

export function createProgress(job, notify) {
  let state = {
    phase: 'resolving',
    percent: 0,
    url: job.url,
    format: job.format,
    saved: 0,
    failed: [],
    message: 'Подключаюсь к SoundCloud…',
  };
  let pending = Promise.resolve();
  let previousTime = 0;
  function publish(patch) {
    state = { ...state, ...patch };
    const snapshot = state;
    pending = pending.then(() => notify(snapshot));
    return pending;
  }
  function report(phase, start, span, message) {
    return (percent) => {
      const now = Date.now();
      if (now - previousTime < 250 && percent < 100) return;
      previousTime = now;
      const portion = start + (span * percent) / 100;
      publish({ phase, percent: overallPercent(state.current - 1, state.total, portion), message });
    };
  }
  return { publish, report, current: () => state, flush: () => pending };
}
