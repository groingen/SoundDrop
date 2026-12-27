import { call, ready } from '../bridge.js';
await ready;
export const overallPercent = (index, total, percent) => call('percent', index, total, percent);
