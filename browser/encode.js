import { call } from '../bridge.js';

export const convertToMP3 = (blob, signal, progress) =>
  call('convertMP3', blob, signal, progress);
