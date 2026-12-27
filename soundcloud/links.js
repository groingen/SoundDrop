import { call } from '../bridge.js';

export const trustedURL = (raw, base) => call('trusted', 'audio', String(raw), base);
export const normalizeLink = raw => call('link', raw);
