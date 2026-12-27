import { call } from '../bridge.js';

export const fetchAudio = (media, client, token, signal, progress) =>
  call('fetchAudio', media, client, token, signal, progress);
