import { call, ready } from '../bridge.js';

export async function runJob(job, signal, services) {
  await ready;
  return call('runJob', job, signal, services);
}
