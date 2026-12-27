import { call, ready } from '../runtime/bridge.js';

export async function folderSetting(handle) {
  await ready;
  return call('folderSetting', handle);
}
export const writableFolder = () => call('folder', folderSetting);
export const writeTrack = (...args) => call('writeTrack', ...args);

export const save = (...args) => call('save', ...args);

export const convertToMP3 = (blob, signal, progress) =>
  call('convertMP3', blob, signal, progress);

export const tagMP3 = (blob, tags) => call('tagMP3', blob, tags);
export const tagM4A = (blob, tags, signal) => call('tagM4A', blob, tags, signal);
