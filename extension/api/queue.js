import { call, ready } from '../runtime/bridge.js';
await ready;

export async function runJob(job, signal, services) {
  await ready;
  return call('runJob', job, signal, services);
}

export const overallPercent = (index, total, percent) => call('percent', index, total, percent);
