import { call } from '../bridge.js';

export const discoverClient = signal => call('discoverClient', signal);
export const resolveCollection = (link, client, signal) => call('collection', link, client, signal);
export const resolveTrack = (link, client, signal) => call('resolveTrack', link, client, signal);
export const selectTrack = track => call('selectTrack', track);
export const loadPlaylistTrack = (track, client, signal, secret) =>
  call('track', track, client, signal, secret);
