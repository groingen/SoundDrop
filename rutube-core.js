import { call } from './bridge.js';
export * from './rutube/formats.js';

export const rutubeFetch = (input, init, signal) => call('rutubeFetch', input, init, signal);
export const inspectRutube = (url, signal) => call('inspectRutube', url, signal);
