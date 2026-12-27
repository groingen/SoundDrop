import { call } from './bridge.js';

export const tagMP3 = (blob, tags) => call('tagMP3', blob, tags);
export const tagM4A = (blob, tags, signal) => call('tagM4A', blob, tags, signal);
