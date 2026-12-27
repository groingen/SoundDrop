import { call, ready } from '../bridge.js';
import { errorMessage } from '../soundcloud/http.js';
import { createProgress } from './progress.js';

export async function runJob(job, signal, services) {
  await ready;
  const progress = createProgress(job, services.notify);
  return call('runJob', job, signal, { ...services, errorMessage }, progress);
}
