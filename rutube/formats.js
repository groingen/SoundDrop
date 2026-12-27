import { call, ready } from '../bridge.js';
await ready;

export const RUTUBE_MAX_BYTES = call('limits').rutube;
export const rutubeURL = raw => call('rutube', raw);
export const rutubeMediaURL = (raw, base) => call('trusted', 'rutube', String(raw), base);
export const checkRutubeManifest = text => call('checkVideo', text);
export const rutubeVariants = (text, base, duration = 0) => call('variants', text, base, duration);
